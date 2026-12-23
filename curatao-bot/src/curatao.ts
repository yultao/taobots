/**
 * Curatao core: file auto-exported timeline segments out of the
 * Exportao work directory into EXISTING project folders in this
 * bot's work directory.
 *
 * Exportao writes every completed segment into its work directory
 * with `classification: null`. This bot is the intelligence, and it
 * is a Claude Code bot like George's other Claude bots: the
 * deterministic harness here watches that input directory and does
 * all mechanical work (settle, atomic move, frontmatter,
 * no-overwrite, retry/backoff, attempt recording); the only
 * judgment call — which existing folder, with what confidence —
 * goes to Claude Code via the shared claude-bot runtime
 * (createClaudeRunner: the Claude CLI reads ANTHROPIC_BASE_URL,
 * ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, and ANTHROPIC_MODEL;
 * home vs office is only different values). No direct model API
 * calls in this bot, and never agentao. On confidence >= 0.7 the
 * harness moves the file into a project folder under this bot's
 * work directory, recording the classification in frontmatter.
 * Anything else stays in the Exportao work directory with the
 * attempt recorded in frontmatter, keyed by a hash of the segment
 * content, so the same content is never re-classified in a loop —
 * while a late-reply re-export (Exportao rewrites the file with
 * `classification: null` and new content) becomes classifiable again.
 *
 * Claude unavailable (mock mode / CLI missing / provider down), bad
 * JSON, or no project folders yet: the file stays in the Exportao
 * work directory with an error attempt + `retryAfter` (exponential
 * backoff, persisted in frontmatter so restarts do not hammer a
 * dead model).
 *
 * Moves are atomic and never overwrite a different file: the annotated
 * file is written via temp+rename inside the input directory, then
 * hard-linked into the target folder (link fails if the target exists)
 * and unlinked from the input directory. A same-name different-content
 * target leaves the segment in the input directory with a
 * `target-exists` attempt recorded.
 *
 * Filing does not read the Chatao export path.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BotRuntimeIdentity } from '@chatao/protocol';
import type { BotTurn } from '@chatao/sdk';
import {
  createClaudeRunner,
  type ClaudeRunner,
} from '@taobots/claude-bot/src/cli.js';

export const CONFIDENCE_THRESHOLD = 0.7;
export const CURATAO_BY = 'curatao';
export const DEFAULT_WORKDIR_NAME = 'taobot_curatao';
export const EXPORTAO_WORKDIR_NAME = 'taobot_exportao';
export const PENDING_FOLDER = 'pending';

const MAX_SEGMENT_CHARS = 3_000;
const DEFAULT_SETTLE_MS = 2_000;
const DEFAULT_SCAN_MS = 30_000;
const DEFAULT_RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 30 * 60_000;

export interface CurataoOptions {
  /** Exportao work directory. Segment Markdown is read from here. */
  inputDir: string;
  /** Curatao work directory. Filed segments land in project folders here. */
  outputDir: string;
  /**
   * Env for the Claude Code runner (ANTHROPIC_*, CLAUDE_BIN /
   * WORKDIR / MOCK / TIMEOUT_MS, …). Defaults to process.env.
   * A fresh runner is created per attempt so a Claude CLI that
   * appears later is picked up without a restart.
   */
  env?: NodeJS.ProcessEnv;
  /** Injectable runner factory (tests stub the claude invocation). */
  createRunner?: (env: NodeJS.ProcessEnv) => ClaudeRunner;
  /** Standing duty from the server bots row, included in the prompt. */
  getDuty?: () => string;
  /** A file must be untouched this long before it is classified. */
  settleMs?: number;
  /** Periodic rescan interval while running (watch is the fast path). */
  scanMs?: number;
  /** First retry delay after a model failure; doubles per attempt. */
  retryBaseMs?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

export type ScanOutcome =
  | 'filed'
  | 'kept-low-confidence'
  | 'kept-error'
  | 'skipped';

export interface ScanResult {
  file: string;
  outcome: ScanOutcome;
  detail?: string;
}

interface ClassificationAttempt {
  folder?: string;
  confidence?: number;
  model?: string;
  by?: string;
  suggested?: string;
  topic?: string;
  error?: string;
  attempts?: number;
  retryAfter?: string;
  contentHash?: string;
  attemptedAt?: string;
}

interface SegmentFile {
  /** Full file content. */
  content: string;
  /** Content with the classification block normalized to `classification: null`. */
  normalized: string;
  contentHash: string;
  auto: boolean;
  attempt: ClassificationAttempt | null;
  /** Body after frontmatter (title + messages). */
  body: string;
}

/** Split a leading `---` frontmatter block; null when absent. */
function splitFrontmatter(
  content: string,
): { head: string[]; body: string } | null {
  if (!content.startsWith('---\n')) return null;
  const end = content.indexOf('\n---\n', 4);
  if (end < 0) return null;
  return {
    head: content.slice(4, end).split('\n'),
    body: content.slice(end + 5),
  };
}

/**
 * Replace the classification entry in frontmatter head lines with the
 * given lines (or `classification: null` when lines is null). Other
 * frontmatter is preserved verbatim and in order.
 */
function withClassification(head: string[], lines: string[] | null): string[] {
  const out: string[] = [];
  let replaced = false;
  for (let i = 0; i < head.length; i++) {
    const line = head[i]!;
    if (/^classification:/.test(line)) {
      // Skip the old block: the key line plus its indented children.
      while (i + 1 < head.length && /^ {2}\S/.test(head[i + 1]!)) i++;
      out.push(...(lines ?? ['classification: null']));
      replaced = true;
    } else {
      out.push(line);
    }
  }
  if (!replaced) out.push(...(lines ?? ['classification: null']));
  return out;
}

function parseAttempt(head: string[]): ClassificationAttempt | null {
  const start = head.findIndex((l) => /^classification:/.test(l));
  if (start < 0) return null;
  if (/^classification:\s*null\s*$/.test(head[start]!)) return null;
  const attempt: ClassificationAttempt = {};
  for (let i = start + 1; i < head.length; i++) {
    const m = /^ {2}([A-Za-z]+):\s*(.*)$/.exec(head[i]!);
    if (!m) break;
    const key = m[1]!;
    let value = m[2]!.trim();
    if (value.startsWith('"')) {
      try {
        value = JSON.parse(value) as string;
      } catch {
        /* keep raw */
      }
    }
    if (key === 'confidence') attempt.confidence = Number(value);
    else if (key === 'attempts') attempt.attempts = Number(value);
    else if (
      key === 'folder' ||
      key === 'model' ||
      key === 'by' ||
      key === 'suggested' ||
      key === 'topic' ||
      key === 'error' ||
      key === 'retryAfter' ||
      key === 'contentHash' ||
      key === 'attemptedAt'
    ) {
      attempt[key] = value;
    }
  }
  return attempt;
}

function parseSegment(content: string): SegmentFile | null {
  const split = splitFrontmatter(content);
  if (!split) return null;
  const normalizedHead = withClassification(split.head, null);
  const normalized = `---\n${normalizedHead.join('\n')}\n---\n${split.body}`;
  return {
    content,
    normalized,
    contentHash: createHash('sha256').update(normalized).digest('hex').slice(0, 16),
    auto: split.head.some((l) => /^auto:\s*true\s*$/.test(l)),
    attempt: parseAttempt(split.head),
    body: split.body,
  };
}

function renderWithAttempt(seg: SegmentFile, lines: string[]): string {
  const split = splitFrontmatter(seg.content)!;
  return `---\n${withClassification(split.head, lines).join('\n')}\n---\n${split.body}`;
}

/** Parse strict-JSON verdict, tolerating fences, <think> blocks, and a Claude result envelope wrapping the verdict text. */
function parseModelJson(raw: string): Record<string, unknown> | null {
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const start = withoutThink.indexOf('{');
  const end = withoutThink.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(withoutThink.slice(start, end + 1));
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  // Envelope ({"type":"result","result":"{\"folder\":…}"}): unwrap once.
  if (obj['folder'] === undefined && typeof obj['result'] === 'string') {
    return parseModelJson(obj['result']);
  }
  return obj;
}

type ModelVerdict =
  | {
      kind: 'ok';
      folder: string | null;
      confidence: number;
      topic?: string;
      /** e.g. claude-code/qwen3 or claude-code */
      modelLabel: string;
    }
  | { kind: 'error'; error: 'claude-unavailable' | 'bad-response'; modelLabel: string };

/** Frontmatter `model:` value for a runner: runtime plus ANTHROPIC_MODEL when set. */
export function claudeModelLabel(runner: ClaudeRunner): string {
  return runner.model ? `claude-code/${runner.model}` : 'claude-code';
}

function expandPath(raw: string, homeDir: string): string {
  if (raw === '~') return homeDir;
  if (raw.startsWith('~/')) return path.join(homeDir, raw.slice(2));
  return path.resolve(raw);
}

/** Filing output and Claude cwd. Default ~/Taobots/taobot_curatao. */
export function resolveOutputDir(opts?: {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}): string {
  const env = opts?.env ?? process.env;
  const homeDir = opts?.homeDir ?? os.homedir();
  const fromEnv = env.CLAUDE_WORKDIR?.trim();
  if (fromEnv) return expandPath(fromEnv, homeDir);
  return path.join(homeDir, 'Taobots', DEFAULT_WORKDIR_NAME);
}

/** Exportao work directory, sibling of Curatao's workdir. */
export function resolveInputDir(outputDir: string): string {
  return path.join(path.dirname(outputDir), EXPORTAO_WORKDIR_NAME);
}

export class Curatao {
  readonly inputDir: string;
  readonly outputDir: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly createRunner: (env: NodeJS.ProcessEnv) => ClaudeRunner;
  private readonly getDuty: (() => string) | undefined;
  private readonly settleMs: number;
  private readonly scanMs: number;
  private readonly retryBaseMs: number;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;

  private watcher: fs.FSWatcher | undefined;
  private interval: ReturnType<typeof setInterval> | undefined;
  private debounce: ReturnType<typeof setTimeout> | undefined;
  private scanning = false;
  private scanDirty = false;
  private lockPath: string | undefined;

  /** Last filing/error, for the mention status reply. */
  lastAction = 'nothing yet this run';
  filedThisRun = 0;

  constructor(opts: CurataoOptions) {
    this.inputDir = opts.inputDir;
    this.outputDir = opts.outputDir;
    this.env = opts.env ?? process.env;
    this.createRunner = opts.createRunner ?? createClaudeRunner;
    this.getDuty = opts.getDuty;
    this.settleMs = opts.settleMs ?? DEFAULT_SETTLE_MS;
    this.scanMs = opts.scanMs ?? DEFAULT_SCAN_MS;
    this.retryBaseMs = opts.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((msg) => console.log(`[curatao] ${msg}`));
  }

  /** Existing project folders under the Curatao work directory (no dotfiles). */
  listProjectFolders(): string[] {
    try {
      return fs
        .readdirSync(this.outputDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b));
    } catch {
      return [];
    }
  }

  /** Segment files currently waiting in the Exportao work directory. */
  pendingCount(): number {
    try {
      return fs
        .readdirSync(this.inputDir)
        .filter((f) => f.endsWith('.md') && !f.startsWith('.')).length;
    } catch {
      return 0;
    }
  }

  /**
   * Single-instance lock at <outputDir>/.curatao.lock. A live
   * holder makes start() throw; a stale lock (dead pid) is taken over.
   */
  private acquireLock(): void {
    fs.mkdirSync(this.outputDir, { recursive: true });
    const lockPath = path.join(this.outputDir, '.curatao.lock');
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = fs.openSync(lockPath, 'wx');
        fs.writeSync(fd, `${process.pid}\n${new Date(this.now()).toISOString()}\n`);
        fs.closeSync(fd);
        this.lockPath = lockPath;
        return;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        let holderPid = NaN;
        try {
          holderPid = Number(fs.readFileSync(lockPath, 'utf8').split('\n')[0]);
        } catch {
          /* unreadable lock counts as stale */
        }
        let alive = false;
        if (Number.isInteger(holderPid) && holderPid > 0 && holderPid !== process.pid) {
          try {
            process.kill(holderPid, 0);
            alive = true;
          } catch (err) {
            // EPERM: process exists but is not ours to signal.
            alive = (err as NodeJS.ErrnoException).code === 'EPERM';
          }
        }
        if (alive) {
          throw new Error(
            `another curatao-bot (pid ${holderPid}) already watches ${this.inputDir} (${lockPath})`,
          );
        }
        fs.unlinkSync(lockPath); // stale: take over and retry
      }
    }
    throw new Error(`could not acquire curatao lock ${lockPath}`);
  }

  private releaseLock(): void {
    if (!this.lockPath) return;
    try {
      const holder = Number(fs.readFileSync(this.lockPath, 'utf8').split('\n')[0]);
      if (holder === process.pid) fs.unlinkSync(this.lockPath);
    } catch {
      /* already gone */
    }
    this.lockPath = undefined;
  }

  /** Watch the Exportao work directory + periodic rescan. Throws if another instance holds the lock. */
  start(): void {
    if (this.lockPath) return;
    this.acquireLock();
    fs.mkdirSync(this.inputDir, { recursive: true });
    this.watcher = fs.watch(this.inputDir, () => this.scheduleScan());
    this.interval = setInterval(() => this.scheduleScan(), this.scanMs);
    this.interval.unref?.();
    this.scheduleScan();
  }

  stop(): void {
    this.watcher?.close();
    this.watcher = undefined;
    if (this.interval) clearInterval(this.interval);
    if (this.debounce) clearTimeout(this.debounce);
    this.interval = undefined;
    this.debounce = undefined;
    this.releaseLock();
  }

  private scheduleScan(): void {
    if (this.debounce) clearTimeout(this.debounce);
    // Settle debounce: let the server finish writing before we look.
    this.debounce = setTimeout(() => {
      void this.scanOnce().catch((err) =>
        this.log(`scan failed: ${err instanceof Error ? err.message : String(err)}`),
      );
    }, Math.min(this.settleMs, 1_000));
    this.debounce.unref?.();
  }

  /** One pass over the Exportao work directory. Serialized: overlapping calls coalesce. */
  async scanOnce(): Promise<ScanResult[]> {
    if (this.scanning) {
      this.scanDirty = true;
      return [];
    }
    this.scanning = true;
    try {
      const results: ScanResult[] = [];
      let files: string[] = [];
      try {
        files = fs
          .readdirSync(this.inputDir)
          .filter((f) => f.endsWith('.md') && !f.startsWith('.'))
          .sort();
      } catch {
        return results; // no input dir yet
      }
      for (const file of files) {
        results.push(await this.classifyFile(file));
      }
      return results;
    } finally {
      this.scanning = false;
      if (this.scanDirty) {
        this.scanDirty = false;
        this.scheduleScan();
      }
    }
  }

  /**
   * The one judgment call, delegated to Claude Code. The harness
   * prompt is deliberately narrow so a weak home model (qwen3 via
   * Ollama-launched Claude Code) only picks folder + confidence;
   * everything mechanical stays deterministic code here. Mock mode
   * (CLAUDE_MOCK or claude CLI missing) never files: it is an
   * unavailable error with backoff, not a verdict.
   */
  private async askClaude(
    seg: SegmentFile,
    folders: string[],
  ): Promise<ModelVerdict> {
    const runner = this.createRunner(this.env);
    const modelLabel = claudeModelLabel(runner);
    if (runner.mode === 'mock') {
      return { kind: 'error', error: 'claude-unavailable', modelLabel };
    }
    const duty = this.getDuty?.().trim();
    const prompt = [
      ...(duty ? ['STANDING DUTY (from the server bots row):', duty, ''] : []),
      'You file one auto-exported chat segment into an existing project folder.',
      'Do not use any tools. Do not read or write files. Reply with strict JSON only, no markdown, no explanation:',
      '{"folder": <one folder name from the list, or null>, "confidence": <number 0..1>, "topic": <short topic phrase>}',
      'Pick a folder only when the segment clearly belongs to that project.',
      'If none clearly fits, use folder null and a low confidence.',
      'Never invent a folder name that is not in the list.',
      '',
      `Existing project folders: ${JSON.stringify(folders)}`,
      '',
      'Segment (title, then messages verbatim, excerpt):',
      seg.body.trim().slice(0, MAX_SEGMENT_CHARS),
    ].join('\n');

    let text = '';
    try {
      for await (const delta of runner.run({ prompt })) {
        if (delta.text) text = delta.text;
        if (delta.done) break;
      }
    } catch {
      return { kind: 'error', error: 'claude-unavailable', modelLabel };
    }
    if (!text.trim()) {
      return { kind: 'error', error: 'bad-response', modelLabel };
    }
    const parsed = parseModelJson(text);
    if (!parsed) return { kind: 'error', error: 'bad-response', modelLabel };
    const rawConfidence = parsed.confidence;
    if (typeof rawConfidence !== 'number' || !Number.isFinite(rawConfidence)) {
      return { kind: 'error', error: 'bad-response', modelLabel };
    }
    const confidence = Math.min(1, Math.max(0, rawConfidence));
    // A folder that does not exist is never invented: it counts as no fit.
    const folder =
      typeof parsed.folder === 'string' && folders.includes(parsed.folder)
        ? parsed.folder
        : null;
    const topic =
      typeof parsed.topic === 'string' && parsed.topic.trim()
        ? parsed.topic.trim().slice(0, 120)
        : undefined;
    return {
      kind: 'ok',
      folder,
      confidence,
      ...(topic ? { topic } : {}),
      modelLabel,
    };
  }

  /** Atomically replace a file's content (temp in same dir + rename). */
  private writeAtomic(filePath: string, content: string): void {
    const tmp = path.join(
      path.dirname(filePath),
      `.tmp-curatao-${process.pid}-${path.basename(filePath)}`,
    );
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, filePath);
  }

  private recordAttempt(
    filePath: string,
    seg: SegmentFile,
    lines: string[],
  ): void {
    this.writeAtomic(filePath, renderWithAttempt(seg, lines));
  }

  private errorAttempt(
    file: string,
    filePath: string,
    seg: SegmentFile,
    error: string,
    modelLabel?: string,
  ): ScanResult {
    const prior =
      seg.attempt?.contentHash === seg.contentHash ? (seg.attempt.attempts ?? 0) : 0;
    const attempts = prior + 1;
    const delay = Math.min(this.retryBaseMs * 2 ** (attempts - 1), RETRY_MAX_MS);
    const retryAfter = new Date(this.now() + delay).toISOString();
    this.recordAttempt(filePath, seg, [
      'classification:',
      `  folder: ${PENDING_FOLDER}`,
      ...(modelLabel ? [`  model: ${modelLabel}`] : []),
      `  by: ${CURATAO_BY}`,
      `  error: ${error}`,
      `  attempts: ${attempts}`,
      `  retryAfter: ${retryAfter}`,
      `  contentHash: ${seg.contentHash}`,
      `  attemptedAt: ${new Date(this.now()).toISOString()}`,
    ]);
    this.lastAction = `${file} kept in input (${error}, attempt ${attempts}, retry after ${retryAfter})`;
    this.log(this.lastAction);
    return { file, outcome: 'kept-error', detail: error };
  }

  private async classifyFile(file: string): Promise<ScanResult> {
    const filePath = path.join(this.inputDir, file);
    let stat: fs.Stats;
    let content: string;
    try {
      stat = fs.statSync(filePath);
      if (this.now() - stat.mtimeMs < this.settleMs) {
        return { file, outcome: 'skipped', detail: 'settling' };
      }
      content = fs.readFileSync(filePath, 'utf8');
      const after = fs.statSync(filePath);
      if (after.mtimeMs !== stat.mtimeMs || after.size !== stat.size) {
        return { file, outcome: 'skipped', detail: 'changing' };
      }
    } catch {
      return { file, outcome: 'skipped', detail: 'gone' };
    }

    const seg = parseSegment(content);
    if (!seg || !seg.auto) {
      return { file, outcome: 'skipped', detail: 'not an auto-export segment' };
    }

    // Already attempted on exactly this content: low-confidence verdicts
    // are final until the segment changes; errors wait out their backoff.
    const attempt = seg.attempt;
    if (attempt?.contentHash === seg.contentHash) {
      if (!attempt.error) return { file, outcome: 'skipped', detail: 'already attempted' };
      if (attempt.retryAfter && this.now() < Date.parse(attempt.retryAfter)) {
        return { file, outcome: 'skipped', detail: 'backoff' };
      }
    }

    const folders = this.listProjectFolders();
    if (folders.length === 0) {
      return this.errorAttempt(file, filePath, seg, 'no-project-folders');
    }

    const verdict = await this.askClaude(seg, folders);

    // The segment may have been re-exported while the model thought.
    // If the file changed under us, leave the fresh copy for the next scan.
    try {
      const nowContent = fs.readFileSync(filePath, 'utf8');
      if (nowContent !== content) {
        return { file, outcome: 'skipped', detail: 're-exported during classify' };
      }
    } catch {
      return { file, outcome: 'skipped', detail: 'gone' };
    }

    if (verdict.kind === 'error') {
      return this.errorAttempt(file, filePath, seg, verdict.error, verdict.modelLabel);
    }

    if (!verdict.folder || verdict.confidence < CONFIDENCE_THRESHOLD) {
      this.recordAttempt(filePath, seg, [
        'classification:',
        `  folder: ${PENDING_FOLDER}`,
        `  confidence: ${verdict.confidence}`,
        `  model: ${verdict.modelLabel}`,
        `  by: ${CURATAO_BY}`,
        ...(verdict.folder ? [`  suggested: ${verdict.folder}`] : []),
        ...(verdict.topic ? [`  topic: ${JSON.stringify(verdict.topic)}`] : []),
        `  contentHash: ${seg.contentHash}`,
        `  attemptedAt: ${new Date(this.now()).toISOString()}`,
      ]);
      this.lastAction =
        `${file} kept in input (confidence ${verdict.confidence}` +
        `${verdict.folder ? `, suggested ${verdict.folder}` : ', no folder fit'})`;
      this.log(this.lastAction);
      return { file, outcome: 'kept-low-confidence' };
    }

    // Confident: annotate, then move without ever overwriting.
    const annotated = renderWithAttempt(seg, [
      'classification:',
      `  folder: ${verdict.folder}`,
      `  confidence: ${verdict.confidence}`,
      `  model: ${verdict.modelLabel}`,
      `  by: ${CURATAO_BY}`,
      ...(verdict.topic ? [`  topic: ${JSON.stringify(verdict.topic)}`] : []),
      `  contentHash: ${seg.contentHash}`,
      `  attemptedAt: ${new Date(this.now()).toISOString()}`,
    ]);
    this.writeAtomic(filePath, annotated);

    const targetDir = path.join(this.outputDir, verdict.folder);
    const targetPath = path.join(targetDir, file);
    try {
      fs.linkSync(filePath, targetPath); // atomic; EEXIST if target present
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      let same = false;
      try {
        same = fs.readFileSync(targetPath, 'utf8') === annotated;
      } catch {
        same = false;
      }
      if (!same) {
        // Never overwrite a different file. Restore the attempt record
        // as a kept-in-input error so this is visible, not a loop.
        const kept = parseSegment(annotated)!;
        return this.errorAttempt(file, filePath, kept, 'target-exists', verdict.modelLabel);
      }
      // Identical copy already filed: just drop the input duplicate.
    }
    fs.unlinkSync(filePath);
    this.filedThisRun++;
    this.lastAction = `${file} -> ${verdict.folder}/ (confidence ${verdict.confidence} via ${verdict.modelLabel})`;
    this.log(this.lastAction);
    return { file, outcome: 'filed', detail: verdict.folder };
  }
}

/** Standing duty this bot follows. Empty uses the server duty. */
export const duty = '';

function envMs(name: string): number | undefined {
  const raw = process.env[name]?.trim();
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

function runnerEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    CLAUDE_TIMEOUT_MS: process.env.CLAUDE_TIMEOUT_MS?.trim() || '180000',
  };
}

let dutyText = '';
let curatao: Curatao | undefined;

function instance(): Curatao {
  if (curatao) return curatao;
  const settleMs = envMs('CURATAO_SETTLE_MS');
  const scanMs = envMs('CURATAO_SCAN_MS');
  const outputDir = resolveOutputDir();
  curatao = new Curatao({
    inputDir: resolveInputDir(outputDir),
    outputDir,
    env: runnerEnv(),
    getDuty: () => dutyText,
    ...(settleMs !== undefined ? { settleMs } : {}),
    ...(scanMs !== undefined ? { scanMs } : {}),
  });
  return curatao;
}

function statusText(): string {
  const active = instance();
  const runner = createClaudeRunner(runnerEnv());
  const folders = active.listProjectFolders();
  return [
    `Curatao status: watching \`${active.inputDir}\` via ${claudeModelLabel(runner)} (${runner.mode}).`,
    `Project folders: ${folders.length ? folders.join(', ') : '(none yet — segments stay in the Exportao work directory)'}.`,
    `Pending: ${active.pendingCount()}. Filed this run: ${active.filedThisRun}.`,
    `Last action: ${active.lastAction}.`,
    'Confident filings (confidence >= 0.7 into an existing folder) move automatically; the rest stay in the Exportao work directory with the attempt recorded in frontmatter.',
  ].join('\n');
}

/** Runtime identity announced on register. Secrets and local paths stay out. */
export function runtime(): BotRuntimeIdentity {
  const probe = createClaudeRunner(runnerEnv());
  return {
    implementation: 'claude-code',
    ...(probe.model ? { model: probe.model } : {}),
    params: { mode: probe.mode, inputDir: resolveInputDir(resolveOutputDir()) },
  };
}

/** When mentioned, reply with filing status. Do not start a new filing from chat. */
export async function reply(turn: BotTurn): Promise<string> {
  dutyText = turn.duty;
  return statusText();
}

/** Watch the Exportao work directory and file confident segments into existing project folders. */
export function start(): void {
  const active = instance();
  const probe = createClaudeRunner(runnerEnv());
  try {
    active.start();
  } catch (err) {
    console.error(`[curatao] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  console.log(
    `[curatao] watching ${active.inputDir} runtime=${claudeModelLabel(probe)} ` +
      `mode=${probe.mode} workdir=${probe.workdir} ` +
      `folders=${active.listProjectFolders().join(',') || '(none yet)'} ` +
      `pending=${active.pendingCount()}`,
  );
  if (probe.mode === 'mock') {
    console.warn(
      '[curatao] Claude Code unavailable (mock mode: CLAUDE_MOCK set or claude CLI missing) — segments stay in the Exportao work directory with backoff until a live runner appears',
    );
  }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      active.stop();
      process.exit(0);
    });
  }
}
