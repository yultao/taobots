/**
 * Watcher core: a thin sensor. Watch a screenshot folder, batch new
 * meeting-caption screenshots after a 1s quiet period, upload each
 * screenshot as a room attachment, and post ONE hint to Minutes:
 * count + filenames + the attachmentIds + a structured @Reader
 * mention. No absolute paths in the hint text — the screenshots
 * arrive as attachments on Watcher's message, once. Watcher itself
 * runs no model and posts no transcript.
 *
 * Deterministic harness: fs.watch + poll, size-stability check,
 * quiet-period batching in filename order, processed ledger
 * (content hash) in the bot workdir so restarts never repost.
 * First run with no ledger baselines screenshots already in the
 * folder (status `baseline`, not posted) — a configured folder
 * like ~/Desktop must not dump its history into Minutes on first
 * start; WATCHER_PROCESS_EXISTING=1 overrides. Ledger marks a
 * batch done when the hint post succeeds — Watcher's
 * responsibility ends at delivery to Reader. Upload or post
 * failure (room offline / no token): nothing is marked, the batch
 * retries on later scans (already-uploaded files upload again;
 * the orphaned attachments are unreferenced).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { BotTurn } from '@chatao/sdk';
import { ChataoBot } from '@chatao/sdk';
import { uploadFile } from '@taobots/attachments';
import { resolveScreenshotDir, resolveWorkdir } from './screenshot-dir.js';
export const DEFAULT_QUIET_MS = 1_000;
export const DEFAULT_SCAN_MS = 1_000;
const DEFAULT_SETTLE_MS = 500;
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

/** Structured mention token; the server parses it into mentions[]. */
export function readerMention(readerId = process.env.CHATAO_READER_ID?.trim()): string {
  if (!readerId) {
    throw new Error('CHATAO_READER_ID is required (live Reader bot id from provision)');
  }
  return `@Reader (id=${readerId} kind=bot)`;
}

export interface ScreenshotFile {
  name: string;
  path: string;
  size: number;
  mtimeMs: number;
  hash: string;
}

export interface WatcherOptions {
  screenshotDir: string;
  /** Ledger + lock live here. */
  workdir: string;
  /** Upload one screenshot, return its attachment id. Throw = batch stays pending. */
  upload: (file: ScreenshotFile) => Promise<string>;
  /** Post one message to Minutes. Throw = offline, batch stays pending. */
  post: (text: string, attachmentIds: string[]) => Promise<void>;
  quietMs?: number;
  scanMs?: number;
  settleMs?: number;
  processExisting?: boolean;
  now?: () => number;
  log?: (msg: string) => void;
}

type LedgerStatus = 'done' | 'failed' | 'baseline';
interface LedgerEntry {
  name: string;
  size: number;
  mtimeMs: number;
  status: LedgerStatus;
  at: string;
  error?: string;
}
interface Ledger {
  version: 1;
  entries: Record<string, LedgerEntry>;
}

export class Watcher {
  readonly screenshotDir: string;
  readonly workdir: string;
  private readonly upload: (file: ScreenshotFile) => Promise<string>;
  private readonly post: (text: string, attachmentIds: string[]) => Promise<void>;
  private readonly quietMs: number;
  private readonly scanMs: number;
  private readonly settleMs: number;
  private readonly processExisting: boolean;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;

  private ledger: Ledger = { version: 1, entries: {} };
  private ledgerExisted = false;
  private baselined = false;
  private seen = new Map<string, { size: number; mtimeMs: number; hash: string }>();
  private lastChangeAt = 0;
  private watcher: fs.FSWatcher | undefined;
  private interval: ReturnType<typeof setInterval> | undefined;
  private scanning = false;
  private lockPath: string | undefined;
  lastAction = 'nothing yet this run';
  postedThisRun = 0;

  constructor(opts: WatcherOptions) {
    this.screenshotDir = opts.screenshotDir;
    this.workdir = opts.workdir;
    this.upload = opts.upload;
    this.post = opts.post;
    this.quietMs = opts.quietMs ?? DEFAULT_QUIET_MS;
    this.scanMs = opts.scanMs ?? DEFAULT_SCAN_MS;
    this.settleMs = opts.settleMs ?? DEFAULT_SETTLE_MS;
    this.processExisting = opts.processExisting ?? false;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((msg) => console.log(`[watcher] ${msg}`));
    this.loadLedger();
  }

  private get ledgerPath(): string {
    return path.join(this.workdir, 'watcher-ledger.json');
  }

  private loadLedger(): void {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.ledgerPath, 'utf8')) as Ledger;
      if (parsed && typeof parsed === 'object' && parsed.entries) {
        this.ledger = { version: 1, entries: parsed.entries };
        this.ledgerExisted = true;
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.log(`ledger unreadable, starting fresh: ${(err as Error).message}`);
      }
    }
  }

  private saveLedger(): void {
    fs.mkdirSync(this.workdir, { recursive: true });
    const tmp = `${this.ledgerPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(this.ledger, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, this.ledgerPath);
  }

  private mark(files: ScreenshotFile[], status: LedgerStatus, error?: string): void {
    for (const f of files) {
      this.ledger.entries[f.hash] = {
        name: f.name,
        size: f.size,
        mtimeMs: f.mtimeMs,
        status,
        at: new Date(this.now()).toISOString(),
        ...(error ? { error } : {}),
      };
    }
    this.saveLedger();
  }

  /** Image files in the folder, filename order, with content hashes. */
  private listScreenshots(): ScreenshotFile[] {
    let names: string[] = [];
    try {
      names = fs
        .readdirSync(this.screenshotDir)
        .filter(
          (f) => !f.startsWith('.') && IMAGE_EXTS.has(path.extname(f).toLowerCase()),
        )
        .sort((a, b) => a.localeCompare(b));
    } catch {
      return [];
    }
    const out: ScreenshotFile[] = [];
    for (const name of names) {
      const filePath = path.join(this.screenshotDir, name);
      try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile() || stat.size === 0) continue;
        const cached = this.seen.get(name);
        let hash: string;
        if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
          hash = cached.hash;
        } else {
          hash = createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
          this.seen.set(name, { size: stat.size, mtimeMs: stat.mtimeMs, hash });
          // New or changed file: restart the quiet period.
          this.lastChangeAt = this.now();
        }
        out.push({ name, path: filePath, size: stat.size, mtimeMs: stat.mtimeMs, hash });
      } catch {
        /* vanished mid-scan */
      }
    }
    return out;
  }

  pendingCount(): number {
    return this.listScreenshots().filter((f) => !this.ledger.entries[f.hash]).length;
  }

  private acquireLock(): void {
    fs.mkdirSync(this.workdir, { recursive: true });
    const lockPath = path.join(this.workdir, '.watcher.lock');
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
        } catch { /* stale */ }
        let alive = false;
        if (Number.isInteger(holderPid) && holderPid > 0 && holderPid !== process.pid) {
          try {
            process.kill(holderPid, 0);
            alive = true;
          } catch (err) {
            alive = (err as NodeJS.ErrnoException).code === 'EPERM';
          }
        }
        if (alive) {
          throw new Error(
            `another watcher-bot (pid ${holderPid}) already runs (${lockPath})`,
          );
        }
        fs.unlinkSync(lockPath);
      }
    }
    throw new Error(`could not acquire watcher lock ${lockPath}`);
  }

  private releaseLock(): void {
    if (!this.lockPath) return;
    try {
      const holder = Number(fs.readFileSync(this.lockPath, 'utf8').split('\n')[0]);
      if (holder === process.pid) fs.unlinkSync(this.lockPath);
    } catch { /* gone */ }
    this.lockPath = undefined;
  }

  start(): void {
    if (this.lockPath) return;
    this.acquireLock();
    fs.mkdirSync(this.screenshotDir, { recursive: true });
    const scan = () => void this.scanOnce().catch((err) => this.log(`scan failed: ${err instanceof Error ? err.message : String(err)}`));
    this.watcher = fs.watch(this.screenshotDir, scan);
    this.interval = setInterval(scan, this.scanMs);
    this.interval.unref?.();
    scan();
  }

  stop(): void {
    this.watcher?.close();
    this.watcher = undefined;
    if (this.interval) clearInterval(this.interval);
    this.interval = undefined;
    this.releaseLock();
  }

  /** One scan: baseline first run, else batch after the quiet period. */
  async scanOnce(): Promise<'baselined' | 'posted' | 'waiting' | 'idle'> {
    if (this.scanning) return 'waiting';
    this.scanning = true;
    try {
      const files = this.listScreenshots();

      if (!this.baselined && !this.ledgerExisted && !this.processExisting) {
        this.baselined = true;
        const existing = files.filter((f) => !this.ledger.entries[f.hash]);
        if (existing.length) {
          this.mark(existing, 'baseline');
          this.lastAction = `baselined ${existing.length} existing screenshot(s), not posted`;
          this.log(this.lastAction);
          return 'baselined';
        }
        // Persist an (empty) ledger so a later restart is not a first run.
        this.saveLedger();
        this.ledgerExisted = true;
        return 'idle';
      }
      this.baselined = true;

      const pending = files.filter((f) => !this.ledger.entries[f.hash]);
      if (!pending.length) return 'idle';

      const now = this.now();
      const quietFor = now - this.lastChangeAt;
      const allSettled = pending.every((f) => now - f.mtimeMs >= this.settleMs);
      if (quietFor < this.quietMs || !allSettled) return 'waiting';

      return await this.processBatch(pending);
    } finally {
      this.scanning = false;
    }
  }

  /**
   * Upload the screenshots, post the hint, mark done. The hint IS
   * the delivery: count + filenames + attachmentIds (screenshots
   * attached to this message, once) + structured @Reader. No
   * absolute paths in the text.
   */
  private async processBatch(
    files: ScreenshotFile[],
  ): Promise<'posted' | 'waiting'> {
    const hint =
      `Watcher: ${files.length} new screenshot(s) attached: ` +
      `${files.map((f) => `\`${f.name}\``).join(', ')}\n` +
      `${readerMention()} — please read the attached screenshots, ` +
      'convert them to transcript text in filename order, post the ' +
      'transcript text only (no paths), then hand off.';
    try {
      const attachmentIds: string[] = [];
      for (const file of files) {
        attachmentIds.push(await this.upload(file));
      }
      await this.post(hint, attachmentIds);
    } catch (err) {
      // Room offline: nothing marked; the batch (uploads + hint)
      // retries on a later scan.
      this.lastAction = `hint post failed, batch stays pending: ${err instanceof Error ? err.message : String(err)}`;
      this.log(this.lastAction);
      return 'waiting';
    }
    this.mark(files, 'done');
    this.postedThisRun++;
    this.lastAction = `handed ${files.length} screenshot(s) to Reader (${files.map((f) => f.name).join(', ')})`;
    this.log(this.lastAction);
    return 'posted';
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

let watcher: Watcher | undefined;
let poster: ChataoBot | undefined;
let posterReady = false;
let screenshotDir = '';

function serverHttpUrl(): string {
  return (process.env.CHATAO_URL?.trim() || 'http://127.0.0.1:8787').replace(
    /\/$/,
    '',
  );
}

function instance(): Watcher {
  if (watcher) return watcher;
  const workdir = resolveWorkdir();
  screenshotDir = resolveScreenshotDir({ workdir });
  const roomId = process.env.CHATAO_ROOM_ID?.trim();
  if (!roomId) {
    throw new Error('CHATAO_ROOM_ID is required (Minutes room id from provision)');
  }
  const quietMs = envMs('WATCHER_QUIET_MS');
  const scanMs = envMs('WATCHER_SCAN_MS');
  watcher = new Watcher({
    screenshotDir,
    workdir,
    ...(quietMs !== undefined ? { quietMs } : {}),
    ...(scanMs !== undefined ? { scanMs } : {}),
    processExisting: process.env.WATCHER_PROCESS_EXISTING === '1',
    upload: async (file) => {
      const botToken = process.env.CHATAO_BOT_TOKEN?.trim();
      if (!botToken) throw new Error('not connected to chatao');
      const attachment = await uploadFile({
        httpUrl: serverHttpUrl(),
        botToken,
        roomId,
        filePath: file.path,
      });
      return attachment.id;
    },
    post: async (text, attachmentIds) => {
      if (!poster || !posterReady) throw new Error('not connected to chatao');
      await poster.sendMessageAndWait({ roomId, text, attachmentIds });
    },
  });
  return watcher;
}

function statusText(): string {
  const active = instance();
  return [
    `Watcher status: watching \`${screenshotDir}\`, ` +
      `1s quiet-period batching, handing new screenshots to Reader in Minutes.`,
    `Pending screenshots: ${active.pendingCount()}. Batches handed off this run: ${active.postedThisRun}.`,
    `Last action: ${active.lastAction}.`,
    'Configure the folder with `screenshotDir` in ~/.chatao/config.json or CHATAO_SCREENSHOT_DIR; ' +
      'unconfigured it is the bot workdir screenshots/ subfolder.',
  ].join('\n');
}

async function connectPoster(): Promise<void> {
  const botToken = process.env.CHATAO_BOT_TOKEN?.trim();
  if (!botToken || poster) return;
  const roomId = process.env.CHATAO_ROOM_ID?.trim();
  if (!roomId) return;
  const httpUrl = serverHttpUrl();
  const wsUrl = `${httpUrl.replace(/^http/i, 'ws')}/ws`;
  poster = new ChataoBot({
    wsUrl,
    httpUrl,
    botToken,
    runtime: {
      implementation: 'watcher-bot',
      params: { screenshotDir: screenshotDir || resolveScreenshotDir({ workdir: resolveWorkdir() }) },
    },
    roomIds: [roomId],
  });
  poster.start();
  try {
    await poster.waitUntilConnected();
    posterReady = true;
  } catch (err) {
    console.warn(
      `[watcher] chat connect failed (${err instanceof Error ? err.message : String(err)}) — batches stay pending`,
    );
  }
}

/** When mentioned, reply with watcher status. Screenshot handoff is not a chat turn. */
export async function reply(_turn: BotTurn): Promise<string> {
  return statusText();
}

/** Watch the screenshot folder and post one hint per quiet-period batch. */
export async function start(): Promise<void> {
  const roomId = process.env.CHATAO_ROOM_ID?.trim();
  if (!roomId) {
    console.error('[watcher] CHATAO_ROOM_ID is required (Minutes room id from provision)');
    process.exit(1);
  }
  if (!process.env.CHATAO_BOT_TOKEN?.trim()) {
    console.warn(
      '[watcher] CHATAO_BOT_TOKEN unset — watching, but batches stay pending until a token is set',
    );
  }
  const active = instance();
  await connectPoster();
  try {
    active.start();
  } catch (err) {
    console.error(`[watcher] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  console.log(
    `[watcher] watching ${screenshotDir} workdir=${active.workdir} room=${roomId} ` +
      `pending=${active.pendingCount()}`,
  );
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      active.stop();
      poster?.stop();
      process.exit(0);
    });
  }
}
