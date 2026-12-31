/**
 * Claude Code CLI adapter — non-interactive spawn (`claude -p`), not a TTY.
 *
 * Env (required values are set by the launch script or .env; no
 * defaults, missing config fails fast naming the variable):
 *   CLAUDE_BIN                    — path or command (required)
 *   CLAUDE_WORKDIR                — child cwd (required)
 *   CLAUDE_STREAM=1               — `--output-format stream-json` (else `json`);
 *                                   also passes `--include-partial-messages` so
 *                                   thinking_delta / text_delta stream_events arrive
 *   CLAUDE_VERBOSE=0              — omit `--verbose` (default: on for stream-json;
 *                                   Claude Code requires `--verbose` with
 *                                   `--print --output-format stream-json`)
 *   CLAUDE_TIMEOUT_MS             — kill hung child (required)
 *   CLAUDE_ALLOWED_TOOLS          — space/comma list → `--allowedTools …`
 *   CLAUDE_DANGEROUSLY_SKIP_PERMISSIONS=1
 *     → `--dangerously-skip-permissions` (DANGEROUS: bypasses tool prompts;
 *        only use in an isolated sandbox / trusted workdir)
 *   CLAUDE_MOCK=1                 — offline mock (no binary)
 *   ANTHROPIC_BASE_URL            — API endpoint the Claude CLI reads
 *   ANTHROPIC_API_KEY             — API key the Claude CLI reads
 *   ANTHROPIC_AUTH_TOKEN          — bearer token the Claude CLI reads
 *   ANTHROPIC_MODEL               — group model name the Claude CLI reads
 *   CHATAO_BOT_MODEL              — per-bot model from the catalog definition;
 *                                   wins over ANTHROPIC_MODEL, passed as
 *                                   `--model`.
 *   With a stored Claude Code login, ANTHROPIC_* may stay unset and the
 *   login is used. Without one, ANTHROPIC_BASE_URL, a model
 *   (CHATAO_BOT_MODEL or ANTHROPIC_MODEL), and a credential
 *   (ANTHROPIC_AUTH_TOKEN or ANTHROPIC_API_KEY) are required.
 *
 * Turns:
 *   First:  claude -p "<text>" --output-format json|stream-json [--verbose] [tool flags]
 *   Later:  … -r <session_id> …
 *
 * Work is serialized per workdir (one in-flight Claude child at a time).
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants as fsConstants, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, resolve as resolvePath } from 'node:path';


export type ClaudeOutputFormat = 'json' | 'stream-json';

/**
 * Which stream channel a delta updates.
 * `tool` is status-only (no durable text) — Claude Code `tool_use` blocks.
 */
export type ClaudeStreamChannel = 'text' | 'thinking' | 'tool';

export type ClaudeDelta = {
  /** Incremental text for this channel (may be empty on control / open frames). */
  delta: string;
  /** Accumulated assistant reply text so far (final `message.send` source). */
  text: string;
  /** Accumulated thinking / reasoning text so far (ephemeral Runtime Events only). */
  thinking: string;
  /** Which channel `delta` applies to; omitted on session-only / terminal frames. */
  channel?: ClaudeStreamChannel;
  /**
   * UI hint when the model has not emitted thinking/text tokens yet
   * (e.g. content_block_start, tool_use). Not folded into durable chat.
   */
  statusHint?: string;
  /** Tool name when `channel === 'tool'`. */
  toolName?: string;
  done: boolean;
  sessionId?: string;
};

export type ClaudeTurnInput = {
  prompt: string;
  /** DB-configured model for this bot; wins over catalog/env model. */
  model?: string;
  /** Prior Claude `session_id` from JSON / stream-json (maps to `-r`). */
  resumeSessionId?: string;
};

export type ClaudeRunner = {
  mode: 'live' | 'mock';
  stream: boolean;
  bin: string;
  workdir: string;
  /** Configured model (per-bot or group), or '(stored login)'. */
  model: string;
  run: (input: ClaudeTurnInput) => AsyncIterable<ClaudeDelta>;
};

export function resolveClaudeBin(env: NodeJS.ProcessEnv = process.env): string {
  const bin = env.CLAUDE_BIN?.trim();
  if (!bin) {
    throw new Error(
      'claude-bot config missing required env: CLAUDE_BIN ' +
        '(set in the launch script or .env; no defaults)',
    );
  }
  return bin;
}

function envText(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const raw = env[key];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed ? trimmed : undefined;
}

function readJsonFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

function hasOauthAccount(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const oauth = (value as Record<string, unknown>).oauthAccount;
  if (!oauth || typeof oauth !== 'object') return false;
  const account = oauth as Record<string, unknown>;
  const uuid = typeof account.accountUuid === 'string' ? account.accountUuid.trim() : '';
  const email = typeof account.emailAddress === 'string' ? account.emailAddress.trim() : '';
  return Boolean(uuid || email);
}

function hasCredentialTokens(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  const oauth = rec.claudeAiOauth;
  if (oauth && typeof oauth === 'object') {
    const tokens = oauth as Record<string, unknown>;
    if (typeof tokens.accessToken === 'string' && tokens.accessToken.trim()) return true;
    if (typeof tokens.refreshToken === 'string' && tokens.refreshToken.trim()) return true;
  }
  return typeof rec.primaryApiKey === 'string' && Boolean(rec.primaryApiKey.trim());
}

function claudeHome(env: NodeJS.ProcessEnv): string {
  return env.HOME?.trim() || homedir();
}

function claudeConfigDir(env: NodeJS.ProcessEnv): string {
  return env.CLAUDE_CONFIG_DIR?.trim() || join(claudeHome(env), '.claude');
}

function claudeJsonPath(env: NodeJS.ProcessEnv): string {
  const custom = env.CLAUDE_CONFIG_DIR?.trim();
  return custom ? join(custom, '.claude.json') : join(claudeHome(env), '.claude.json');
}

function macKeychainService(env: NodeJS.ProcessEnv): string {
  const custom = env.CLAUDE_CONFIG_DIR?.trim();
  if (!custom) return 'Claude Code-credentials';
  const hash = createHash('sha256').update(custom.normalize('NFC')).digest('hex').slice(0, 8);
  return `Claude Code-credentials-${hash}`;
}

function hasMacKeychainLogin(env: NodeJS.ProcessEnv): boolean {
  if (process.platform !== 'darwin') return false;
  const result = spawnSync(
    'security',
    ['find-generic-password', '-s', macKeychainService(env)],
    { encoding: 'utf8', timeout: 3000 },
  );
  return result.status === 0;
}

/**
 * True when Claude Code already has a stored login on this machine.
 * Reads the account record and credential files, not token values for logs.
 */
export function hasClaudeStoredLogin(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (envText(env, 'CLAUDE_CODE_OAUTH_TOKEN')) return true;
  if (hasCredentialTokens(readJsonFile(join(claudeConfigDir(env), '.credentials.json')))) {
    return true;
  }
  if (hasOauthAccount(readJsonFile(claudeJsonPath(env)))) return true;
  if (hasOauthAccount(readJsonFile(join(claudeConfigDir(env), '.config.json')))) return true;
  return hasMacKeychainLogin(env);
}

/**
 * Fail fast when Claude configuration is missing. A stored Claude
 * Code login is explicit configuration owned by the CLI, so with one
 * ANTHROPIC_* may stay unset. Without one, base URL, model, and
 * credential must be set in the launch script or .env.
 */
export function requireClaudeConfig(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (forceMock(env) || hasClaudeStoredLogin(env)) return;
  const missing: string[] = [];
  if (!envText(env, 'ANTHROPIC_BASE_URL')) missing.push('ANTHROPIC_BASE_URL');
  if (!resolveClaudeModel(env)) missing.push('ANTHROPIC_MODEL');
  if (!envText(env, 'ANTHROPIC_AUTH_TOKEN') && !envText(env, 'ANTHROPIC_API_KEY')) {
    missing.push('ANTHROPIC_AUTH_TOKEN or ANTHROPIC_API_KEY');
  }
  if (missing.length) {
    throw new Error(
      `claude-bot config missing required env: ${missing.join(', ')} ` +
        '(set in .env, or log in with Claude Code; no defaults)',
    );
  }
}

/** Per-bot model from the catalog definition, via start-desk env. */
export function resolvePerBotClaudeModel(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  return env.CHATAO_BOT_MODEL?.trim() || undefined;
}

/**
 * Configured model only: per-bot catalog model wins over the group
 * ANTHROPIC_MODEL. Unconfigured resolves to undefined; requireClaudeConfig
 * fails fast unless a stored login supplies the model.
 */
export function resolveClaudeModel(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  return resolvePerBotClaudeModel(env) || env.ANTHROPIC_MODEL?.trim() || undefined;
}

function credentialFlag(value: string | undefined): 'set' | 'unset' {
  return value?.trim() ? 'set' : 'unset';
}

/** Desk bot display name, set by start-desk from the catalog. Required. */
export function deskBotName(env: NodeJS.ProcessEnv = process.env): string {
  const name = env.CHATAO_BOT_NAME?.trim();
  if (!name) {
    throw new Error(
      'config missing required env: CHATAO_BOT_NAME ' +
        '(set in the launch script or .env; no defaults)',
    );
  }
  return name;
}

/**
 * One startup line: name, effective URL and model, and whether a
 * credential is set. Never includes secret values. Fails fast when
 * required config is missing (requireClaudeConfig).
 */
export function formatClaudeStartupLog(opts: {
  name: string;
  env?: NodeJS.ProcessEnv;
}): string {
  const env = opts.env ?? process.env;
  requireClaudeConfig(env);
  const storedLogin = hasClaudeStoredLogin(env);
  const apiKey = credentialFlag(env.ANTHROPIC_API_KEY);
  const authToken = credentialFlag(env.ANTHROPIC_AUTH_TOKEN);
  const credential = storedLogin
    ? apiKey === 'set'
      ? 'stored login+ANTHROPIC_API_KEY'
      : authToken === 'set'
        ? 'stored login+ANTHROPIC_AUTH_TOKEN'
        : 'stored login'
    : apiKey === 'set'
      ? 'ANTHROPIC_API_KEY'
      : authToken === 'set'
        ? 'ANTHROPIC_AUTH_TOKEN'
        : 'none';
  const parts = [`name=${opts.name}`];
  if (storedLogin) {
    parts.push('stored login');
    const writtenBase = env.ANTHROPIC_BASE_URL?.trim();
    if (writtenBase) parts.push(`baseURL=${writtenBase}`);
    parts.push(`model=${resolveClaudeModel(env) ?? '(stored login)'}`);
  } else {
    parts.push(`baseURL=${env.ANTHROPIC_BASE_URL?.trim() || '(unset)'}`);
    parts.push(`model=${resolveClaudeModel(env) ?? '(stored login)'}`);
  }
  parts.push(`credential=${credential}`);
  return parts.join(' ');
}

/**
 * Child process env for one Claude spawn: inherit the process env,
 * carry the per-bot model, and fail fast on missing configuration.
 * Nothing is filled in.
 */
export function buildClaudeChildEnv(
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const merged = { ...process.env, ...env };
  const perBot = resolvePerBotClaudeModel(merged);
  if (perBot) merged.ANTHROPIC_MODEL = perBot;
  requireClaudeConfig(merged);
  return merged;
}

export function resolveClaudeWorkdir(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.CLAUDE_WORKDIR?.trim();
  if (!raw) {
    throw new Error(
      'claude-bot config missing required env: CLAUDE_WORKDIR ' +
        '(set in the launch script or .env; no defaults)',
    );
  }
  return resolvePath(raw);
}

export function resolveClaudeTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.CLAUDE_TIMEOUT_MS?.trim();
  const n = raw ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(
      'claude-bot config missing required env: CLAUDE_TIMEOUT_MS ' +
        '(positive milliseconds, set in the launch script or .env; no defaults)',
    );
  }
  return Math.floor(n);
}

export function preferStreamJson(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CLAUDE_STREAM === '1' || env.CLAUDE_STREAM === 'true';
}

/**
 * Claude Code `--print --output-format stream-json` fails without `--verbose`
 * ("stream-json requires --verbose"). Default on for stream-json; set
 * CLAUDE_VERBOSE=0 to opt out (json-only runs).
 */
export function preferClaudeVerbose(
  env: NodeJS.ProcessEnv = process.env,
  outputFormat?: ClaudeOutputFormat,
): boolean {
  const raw = env.CLAUDE_VERBOSE?.trim().toLowerCase();
  if (raw === '0' || raw === 'false' || raw === 'no' || raw === 'off') return false;
  if (raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on') return true;
  // Default: required for stream-json under --print; also helps surface errors.
  return outputFormat === 'stream-json' || preferStreamJson(env);
}

export function forceMock(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CLAUDE_MOCK === '1' || env.CLAUDE_MOCK === 'true';
}

/** True when `bin` resolves on PATH or as an absolute executable. */
export function isClaudeCliAvailable(bin = resolveClaudeBin()): boolean {
  if (isAbsolute(bin)) {
    try {
      accessSync(bin, fsConstants.X_OK);
      return true;
    } catch {
      return false;
    }
  }
  const pathEnv = process.env.PATH ?? '';
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    try {
      accessSync(`${dir}/${bin}`, fsConstants.X_OK);
      return true;
    } catch {
      // try next
    }
  }
  return false;
}

export function resolveAllowedTools(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.CLAUDE_ALLOWED_TOOLS?.trim();
  if (!raw) return [];
  return raw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function resolveDangerouslySkipPermissions(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const v = env.CLAUDE_DANGEROUSLY_SKIP_PERMISSIONS?.trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

/**
 * Quote one argv token for a printed command line.
 * Tokens with spaces or quotes stay one argument in the log.
 */
function formatCliToken(value: string): string {
  if (value.length > 0 && !/[\s"'\\]/.test(value)) return value;
  return JSON.stringify(value);
}

/**
 * Full Claude Code CLI command line: executable plus every argument.
 * Does not include the child environment, so API keys and tokens stay out.
 */
export function formatClaudeCliCommand(bin: string, args: readonly string[]): string {
  return [bin, ...args].map(formatCliToken).join(' ');
}

/** Print the full CLI command on the bot terminal before the process starts. */
export function logClaudeCliCommand(bin: string, args: readonly string[]): void {
  console.log(`[claude-bot] cli ${formatClaudeCliCommand(bin, args)}`);
}

/** Build argv for a non-interactive Claude Code turn. */
export function buildClaudeArgs(
  input: ClaudeTurnInput,
  opts: {
    outputFormat: ClaudeOutputFormat;
    allowedTools?: string[];
    dangerouslySkipPermissions?: boolean;
    /**
     * Pass `--verbose`. Required by current Claude Code CLI when using
     * `--print --output-format stream-json`; also surfaces errors on stderr.
     * Default: true for stream-json.
     */
    verbose?: boolean;
    /**
     * Pass `--include-partial-messages` for token-level `stream_event` frames
     * (thinking_delta / text_delta). Default: true for stream-json.
     */
    includePartialMessages?: boolean;
    /** When set, pass `--model <name>`. */
    model?: string;
  },
): string[] {
  const args: string[] = ['-p', input.prompt, '--output-format', opts.outputFormat];
  const verbose =
    opts.verbose ?? (opts.outputFormat === 'stream-json');
  if (verbose) {
    args.push('--verbose');
  }
  const includePartial =
    opts.includePartialMessages ?? (opts.outputFormat === 'stream-json');
  if (includePartial) {
    args.push('--include-partial-messages');
  }
  if (opts.model?.trim()) {
    args.push('--model', opts.model.trim());
  }
  if (input.resumeSessionId) {
    args.push('-r', input.resumeSessionId);
  }
  const tools = opts.allowedTools ?? [];
  if (tools.length > 0) {
    args.push('--allowedTools', ...tools);
  }
  if (opts.dangerouslySkipPermissions) {
    args.push('--dangerously-skip-permissions');
  }
  return args;
}

/** Per-workdir FIFO: at most one Claude child in flight for a given cwd. */
const workdirQueues = new Map<string, Promise<unknown>>();

export function enqueueForWorkdir<T>(workdir: string, task: () => Promise<T>): Promise<T> {
  const key = resolvePath(workdir);
  const prev = workdirQueues.get(key) ?? Promise.resolve();
  const next = prev.then(task, task);
  workdirQueues.set(
    key,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );
  return next;
}

/**
 * Same per-workdir FIFO as `enqueueForWorkdir`, but yields stream frames live.
 * Buffering the whole child before yield made long turns look silent
 * (Thinking… only after the CLI exited).
 */
export async function* enqueueStreamForWorkdir<T>(
  workdir: string,
  task: () => AsyncIterable<T>,
): AsyncGenerator<T, void, undefined> {
  const key = resolvePath(workdir);
  let release!: () => void;
  const done = new Promise<void>((r) => {
    release = r;
  });
  const prev = workdirQueues.get(key) ?? Promise.resolve();
  workdirQueues.set(
    key,
    prev.then(
      () => done,
      () => done,
    ),
  );
  // Run even if the prior turn failed (matches enqueueForWorkdir's .then(task, task)).
  await prev.then(
    () => undefined,
    () => undefined,
  );
  try {
    for await (const item of task()) {
      yield item;
    }
  } finally {
    release();
  }
}

function extractTextFromUnknown(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  const obj = value as Record<string, unknown>;
  for (const key of ['result', 'text', 'content', 'message', 'output']) {
    const v = obj[key];
    if (typeof v === 'string' && v.trim()) return v;
  }
  if (Array.isArray(obj.content)) {
    return extractAssistantTextFromBlocks(obj.content);
  }
  return '';
}

/** Assistant reply text only — skips `thinking` content blocks. */
export function extractAssistantTextFromBlocks(content: unknown): string {
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block);
      continue;
    }
    if (!block || typeof block !== 'object') continue;
    const b = block as Record<string, unknown>;
    const blockType = typeof b.type === 'string' ? b.type : '';
    if (blockType === 'thinking') continue;
    if (typeof b.text === 'string') parts.push(b.text);
  }
  return parts.join('');
}

/** Model thinking / reasoning from content blocks (`type: "thinking"`). */
export function extractThinkingFromBlocks(content: unknown): string {
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const b = block as Record<string, unknown>;
    const blockType = typeof b.type === 'string' ? b.type : '';
    if (blockType === 'thinking' && typeof b.thinking === 'string') {
      parts.push(b.thinking);
    }
  }
  return parts.join('');
}

function contentArrayFromFrame(obj: Record<string, unknown>): unknown {
  if (Array.isArray(obj.content)) return obj.content;
  const message = obj.message;
  if (message && typeof message === 'object') {
    const m = message as Record<string, unknown>;
    if (Array.isArray(m.content)) return m.content;
  }
  return undefined;
}

function extractSessionId(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const obj = value as Record<string, unknown>;
  const sid = obj.session_id ?? obj.sessionId;
  return typeof sid === 'string' && sid.trim() ? sid.trim() : undefined;
}

/** Parse one-shot `--output-format json` stdout. */
export function parseJsonResult(stdout: string): { text: string; sessionId?: string } {
  const trimmed = stdout.trim();
  if (!trimmed) return { text: '' };
  // Some CLI builds may print a trailing JSON object after logs — take the last `{…}` block.
  let jsonText = trimmed;
  const lastBrace = trimmed.lastIndexOf('{');
  if (lastBrace > 0) {
    jsonText = trimmed.slice(lastBrace);
  }
  try {
    const parsed = JSON.parse(jsonText) as unknown;
    const text = extractTextFromUnknown(parsed);
    const sessionId = extractSessionId(parsed);
    return sessionId ? { text, sessionId } : { text };
  } catch {
    return { text: trimmed };
  }
}

type StreamParseState = {
  text: string;
  thinking: string;
  sessionId?: string;
  /** Offset in `thinking` where the current thinking segment began. */
  thinkingSegmentStart?: number;
};

function snapshotDelta(
  state: StreamParseState,
  opts: {
    delta?: string;
    channel?: ClaudeStreamChannel;
    done?: boolean;
    sessionId?: string;
    statusHint?: string;
    toolName?: string;
  } = {},
): ClaudeDelta {
  return {
    delta: opts.delta ?? '',
    text: state.text,
    thinking: state.thinking,
    ...(opts.channel ? { channel: opts.channel } : {}),
    ...(opts.statusHint ? { statusHint: opts.statusHint } : {}),
    ...(opts.toolName ? { toolName: opts.toolName } : {}),
    done: opts.done ?? false,
    ...(opts.sessionId
      ? { sessionId: opts.sessionId }
      : state.sessionId
        ? { sessionId: state.sessionId }
        : {}),
  };
}

/** Status-only frame from content_block_start / tool_use (no token growth). */
function statusHintDelta(
  state: StreamParseState,
  opts: {
    channel: ClaudeStreamChannel;
    statusHint: string;
    toolName?: string;
  },
): ClaudeDelta {
  return snapshotDelta(state, {
    delta: '',
    channel: opts.channel,
    statusHint: opts.statusHint,
    ...(opts.toolName ? { toolName: opts.toolName } : {}),
  });
}

function toolNameFromBlock(block: Record<string, unknown>): string {
  return typeof block.name === 'string' && block.name.trim()
    ? block.name.trim()
    : 'tool';
}

/** Collect tool_use names from assistant content blocks. */
export function extractToolNamesFromBlocks(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  const names: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const b = block as Record<string, unknown>;
    if (b.type === 'tool_use') names.push(toolNameFromBlock(b));
  }
  return names;
}


/**
 * Merge a full thinking block into the accumulated thinking. A turn can
 * think in several segments (think -> tool -> think again); each segment's
 * full block contains only that segment, so replacing would make the
 * earlier reasoning vanish and restart. Append new segments instead.
 * Returns the added delta, or null for duplicate echoes.
 */
function mergeFullThinking(state: StreamParseState, piece: string): string | null {
  if (!state.thinking) {
    state.thinking = piece;
    return piece;
  }
  if (piece === state.thinking || state.thinking.startsWith(piece)) return null;
  if (piece.startsWith(state.thinking)) {
    const delta = piece.slice(state.thinking.length);
    state.thinking = piece;
    return delta || null;
  }
  const segStart = state.thinkingSegmentStart;
  if (segStart !== undefined && segStart <= state.thinking.length) {
    const segment = state.thinking.slice(segStart);
    if (piece.startsWith(segment)) {
      const delta = piece.slice(segment.length);
      if (!delta) return null;
      state.thinking += delta;
      return delta;
    }
    if (segment.startsWith(piece)) return null;
    // Full block disagrees with its own partials: trust the full block for
    // this segment only, keep earlier segments.
    state.thinking = state.thinking.slice(0, segStart) + piece;
    return piece;
  }
  // No segment marker: full echo of the latest segment after its deltas.
  if (state.thinking.endsWith(piece)) return null;
  // Partial overlap: state ends with a prefix of the full segment.
  for (let k = Math.min(piece.length - 1, state.thinking.length); k >= 4; k -= 1) {
    if (state.thinking.endsWith(piece.slice(0, k))) {
      const delta = piece.slice(k);
      state.thinking += delta;
      return delta;
    }
  }
  // A new segment with no partials seen: append, never replace.
  const separator = state.thinking.endsWith('\n') ? '' : '\n\n';
  state.thinking += separator + piece;
  return separator + piece;
}

/** Mark where a new thinking segment starts (content_block_start). */
function beginThinkingSegment(state: StreamParseState): void {
  if (state.thinking && !state.thinking.endsWith('\n')) {
    state.thinking += '\n\n';
  }
  state.thinkingSegmentStart = state.thinking.length;
}

/**
 * Apply text growth for a channel. Returns a delta when the channel grew;
 * suppresses no-op / duplicate full-block echoes after partial streaming.
 */
function applyChannelGrowth(
  state: StreamParseState,
  channel: ClaudeStreamChannel,
  piece: string,
  mode: 'append' | 'full',
): ClaudeDelta | null {
  if (!piece) return null;
  if (channel === 'thinking') {
    if (mode === 'full') {
      const delta = mergeFullThinking(state, piece);
      if (!delta) return null;
      return snapshotDelta(state, { delta, channel: 'thinking' });
    }
    state.thinking += piece;
    return snapshotDelta(state, { delta: piece, channel: 'thinking' });
  }

  // text channel
  if (mode === 'full') {
    if (piece === state.text) return null;
    if (state.text && piece.startsWith(state.text)) {
      const delta = piece.slice(state.text.length);
      if (!delta) return null;
      state.text = piece;
      return snapshotDelta(state, { delta, channel: 'text' });
    }
    if (state.text && !piece.startsWith(state.text) && state.text.startsWith(piece)) {
      return null;
    }
    const delta =
      state.text && piece.startsWith(state.text) ? piece.slice(state.text.length) : piece;
    state.text = piece;
    return snapshotDelta(state, { delta: delta || piece, channel: 'text' });
  }
  state.text += piece;
  return snapshotDelta(state, { delta: piece, channel: 'text' });
}

function parseContentBlockDelta(
  state: StreamParseState,
  deltaObj: Record<string, unknown>,
): ClaudeDelta | null {
  const dType = typeof deltaObj.type === 'string' ? deltaObj.type : '';
  if (dType === 'thinking_delta' && typeof deltaObj.thinking === 'string') {
    return applyChannelGrowth(state, 'thinking', deltaObj.thinking, 'append');
  }
  if (dType === 'text_delta' && typeof deltaObj.text === 'string') {
    return applyChannelGrowth(state, 'text', deltaObj.text, 'append');
  }
  // Legacy / loose shapes: text field without typed delta.
  if (!dType && typeof deltaObj.text === 'string') {
    return applyChannelGrowth(state, 'text', deltaObj.text, 'append');
  }
  if (!dType && typeof deltaObj.thinking === 'string') {
    return applyChannelGrowth(state, 'thinking', deltaObj.thinking, 'append');
  }
  return null;
}

/**
 * Apply one stream-json NDJSON line.
 * May return multiple deltas when a single assistant frame carries both
 * thinking and text content blocks.
 */
export function applyStreamJsonLine(
  state: StreamParseState,
  line: string,
): ClaudeDelta[] {
  const trimmed = line.trim();
  if (!trimmed) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object') return [];
  const obj = parsed as Record<string, unknown>;

  const sid = extractSessionId(obj) ?? extractSessionId(obj.message);
  if (sid) state.sessionId = sid;

  const type = typeof obj.type === 'string' ? obj.type : '';
  const subtype = typeof obj.subtype === 'string' ? obj.subtype : '';

  // Terminal result frame — assistant reply only (never fold thinking into reply).
  if (type === 'result' || subtype === 'success' || subtype === 'error') {
    const finalText = extractTextFromUnknown(obj) || state.text;
    state.text = finalText;
    const content = contentArrayFromFrame(obj);
    if (content) {
      const thinking = extractThinkingFromBlocks(content);
      if (thinking) mergeFullThinking(state, thinking);
    }
    return [snapshotDelta(state, { done: true })];
  }

  // Token-level Anthropic SSE wrapped as stream_event (needs --include-partial-messages).
  if (type === 'stream_event') {
    const event = obj.event;
    if (event && typeof event === 'object') {
      const ev = event as Record<string, unknown>;
      const evType = typeof ev.type === 'string' ? ev.type : '';
      if (evType === 'content_block_start') {
        const block =
          ev.content_block && typeof ev.content_block === 'object'
            ? (ev.content_block as Record<string, unknown>)
            : null;
        const blockType = block && typeof block.type === 'string' ? block.type : '';
        if (blockType === 'thinking' || blockType === 'redacted_thinking') {
          beginThinkingSegment(state);
          return [
            statusHintDelta(state, {
              channel: 'thinking',
              statusHint: 'Thinking…',
            }),
          ];
        }
        if (blockType === 'tool_use' && block) {
          const toolName = toolNameFromBlock(block);
          return [
            statusHintDelta(state, {
              channel: 'tool',
              statusHint: `Running ${toolName}…`,
              toolName,
            }),
          ];
        }
        if (blockType === 'text') {
          return [
            statusHintDelta(state, {
              channel: 'text',
              statusHint: 'Writing…',
            }),
          ];
        }
        return [];
      }
      if (evType === 'content_block_delta' && ev.delta && typeof ev.delta === 'object') {
        const d = parseContentBlockDelta(state, ev.delta as Record<string, unknown>);
        return d ? [d] : [];
      }
      if (typeof ev.text === 'string' && ev.text) {
        const d = applyChannelGrowth(state, 'text', ev.text, 'append');
        return d ? [d] : [];
      }
    }
    return sid ? [snapshotDelta(state, { sessionId: sid })] : [];
  }

  // Bare content_block_delta / content_block_start (some CLI builds).
  if (type === 'content_block_start') {
    const block =
      obj.content_block && typeof obj.content_block === 'object'
        ? (obj.content_block as Record<string, unknown>)
        : null;
    const blockType = block && typeof block.type === 'string' ? block.type : '';
    if (blockType === 'thinking' || blockType === 'redacted_thinking') {
      beginThinkingSegment(state);
      return [
        statusHintDelta(state, { channel: 'thinking', statusHint: 'Thinking…' }),
      ];
    }
    if (blockType === 'tool_use' && block) {
      const toolName = toolNameFromBlock(block);
      return [
        statusHintDelta(state, {
          channel: 'tool',
          statusHint: `Running ${toolName}…`,
          toolName,
        }),
      ];
    }
  }
  if (type === 'content_block_delta' && obj.delta && typeof obj.delta === 'object') {
    const d = parseContentBlockDelta(state, obj.delta as Record<string, unknown>);
    return d ? [d] : [];
  }

  // Completed assistant / message frames (full blocks; may duplicate partials).
  if (type === 'assistant' || type === 'message') {
    const content = contentArrayFromFrame(obj);
    const out: ClaudeDelta[] = [];
    if (content) {
      const thinkingFull = extractThinkingFromBlocks(content);
      const textFull = extractAssistantTextFromBlocks(content);
      const toolNames = extractToolNamesFromBlocks(content);
      const thinkingDelta = thinkingFull
        ? applyChannelGrowth(state, 'thinking', thinkingFull, 'full')
        : null;
      const textDelta = textFull ? applyChannelGrowth(state, 'text', textFull, 'full') : null;
      if (thinkingDelta) out.push(thinkingDelta);
      if (textDelta) out.push(textDelta);
      for (const toolName of toolNames) {
        out.push(
          statusHintDelta(state, {
            channel: 'tool',
            statusHint: `Running ${toolName}…`,
            toolName,
          }),
        );
      }
      // No thinking tokens and no text yet, but the assistant frame arrived —
      // still surface a Thinking… heartbeat so the UI is not blank.
      if (!out.length && !state.thinking && !state.text) {
        out.push(
          statusHintDelta(state, {
            channel: 'thinking',
            statusHint: 'Thinking…',
          }),
        );
      }
    } else {
      const textFull =
        extractTextFromUnknown(obj) || extractTextFromUnknown(obj.message);
      const textDelta = textFull ? applyChannelGrowth(state, 'text', textFull, 'full') : null;
      if (textDelta) out.push(textDelta);
    }
    if (out.length) return out;
    return sid ? [snapshotDelta(state, { sessionId: sid })] : [];
  }

  if (typeof obj.delta === 'string' && obj.delta) {
    const d = applyChannelGrowth(state, 'text', obj.delta, 'append');
    return d ? [d] : [];
  }

  // Session-id-only control frame.
  if (sid) {
    return [snapshotDelta(state, { sessionId: sid })];
  }
  return [];
}

async function* mockClaudeStream(input: ClaudeTurnInput): AsyncIterable<ClaudeDelta> {
  const sessionId =
    input.resumeSessionId ?? `mock-session-${Date.now().toString(36)}`;
  const thinking = input.resumeSessionId
    ? `Mock thinking (resume): consider prior context for ${sessionId.slice(0, 12)}…`
    : 'Mock thinking: skim the user ask, draft a short reply…';
  const reply = input.resumeSessionId
    ? `Mock Claude resume (${sessionId.slice(0, 12)}): ${input.prompt.trim().slice(0, 100) || '(empty)'}`
    : `Mock Claude reply: ${input.prompt.trim().slice(0, 120) || '(empty)'}`;
  let thinkingAcc = '';
  let text = '';
  yield { delta: '', text: '', thinking: '', done: false, sessionId };
  const thinkingParts = thinking.match(/\S+\s*/g) ?? [thinking];
  for (const part of thinkingParts) {
    thinkingAcc += part;
    yield {
      delta: part,
      text,
      thinking: thinkingAcc,
      channel: 'thinking',
      done: false,
      sessionId,
    };
    await new Promise((r) => setTimeout(r, 12));
  }
  const parts = reply.match(/\S+\s*/g) ?? [reply];
  for (const part of parts) {
    text += part;
    yield {
      delta: part,
      text,
      thinking: thinkingAcc,
      channel: 'text',
      done: false,
      sessionId,
    };
    await new Promise((r) => setTimeout(r, 20));
  }
  yield { delta: '', text, thinking: thinkingAcc, done: true, sessionId };
}

function spawnClaudeJson(opts: {
  bin: string;
  args: string[];
  workdir: string;
  timeoutMs: number;
  env: NodeJS.ProcessEnv;
}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    logClaudeCliCommand(opts.bin, opts.args);
    const child = spawn(opts.bin, opts.args, {
      cwd: opts.workdir,
      env: opts.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      setTimeout(() => {
        if (!child.killed) child.kill('SIGKILL');
      }, 2_000).unref();
      if (!settled) {
        settled = true;
        reject(new Error(`Claude Code CLI timed out after ${opts.timeoutMs}ms`));
      }
    }, opts.timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      reject(
        new Error(
          `Claude Code CLI exited ${code}: ${(stderr || stdout).trim().slice(0, 400) || '(no output)'}`,
        ),
      );
    });
  });
}

async function* spawnClaudeStreamJson(opts: {
  bin: string;
  args: string[];
  workdir: string;
  timeoutMs: number;
  env: NodeJS.ProcessEnv;
}): AsyncIterable<ClaudeDelta> {
  logClaudeCliCommand(opts.bin, opts.args);
  const child = spawn(opts.bin, opts.args, {
    cwd: opts.workdir,
    env: opts.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const state: StreamParseState = { text: '', thinking: '' };
  let stderr = '';
  let buffer = '';
  let timedOut = false;
  let streamError: Error | null = null;
  const pending: ClaudeDelta[] = [];
  let wake: (() => void) | null = null;
  let closed = false;

  const timer = setTimeout(() => {
    timedOut = true;
    child.kill('SIGTERM');
    setTimeout(() => {
      if (!child.killed) child.kill('SIGKILL');
    }, 2_000).unref();
  }, opts.timeoutMs);

  const push = (d: ClaudeDelta) => {
    pending.push(d);
    wake?.();
  };

  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      for (const delta of applyStreamJsonLine(state, line)) push(delta);
    }
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  child.on('error', (err) => {
    streamError = err;
    wake?.();
  });
  child.on('close', (code) => {
    clearTimeout(timer);
    if (buffer.trim()) {
      for (const delta of applyStreamJsonLine(state, buffer)) push(delta);
      buffer = '';
    }
    if (timedOut) {
      streamError = new Error(`Claude Code CLI timed out after ${opts.timeoutMs}ms`);
    } else if (code !== 0 && code !== null) {
      streamError = new Error(
        `Claude Code CLI exited ${code}: ${(stderr || state.text).trim().slice(0, 400) || '(no output)'}`,
      );
    } else if (!pending.some((p) => p.done)) {
      // Ensure a terminal frame even if the CLI omitted `type: result`.
      push(snapshotDelta(state, { done: true }));
    }
    closed = true;
    wake?.();
  });

  while (!closed || pending.length > 0) {
    if (pending.length === 0) {
      await new Promise<void>((r) => {
        wake = r;
      });
      wake = null;
    }
    while (pending.length > 0) {
      const next = pending.shift()!;
      yield next;
      if (next.done) {
        clearTimeout(timer);
        return;
      }
    }
    if (streamError) {
      clearTimeout(timer);
      throw streamError;
    }
  }
  if (streamError) throw streamError;
}

export function createClaudeRunner(
  env: NodeJS.ProcessEnv = process.env,
): ClaudeRunner {
  const bin = resolveClaudeBin(env);
  const workdir = resolveClaudeWorkdir(env);
  const timeoutMs = resolveClaudeTimeoutMs(env);
  const stream = preferStreamJson(env);
  const outputFormat: ClaudeOutputFormat = stream ? 'stream-json' : 'json';
  const verbose = preferClaudeVerbose(env, outputFormat);
  const allowedTools = resolveAllowedTools(env);
  const dangerouslySkipPermissions = resolveDangerouslySkipPermissions(env);
  const perBotModel = resolvePerBotClaudeModel(env);
  const model = resolveClaudeModel(env) ?? '(stored login)';
  const mock = forceMock(env);
  if (!mock && !isClaudeCliAvailable(bin)) {
    throw new Error(
      `Claude Code CLI not available at CLAUDE_BIN=${bin} ` +
        '(install it, fix CLAUDE_BIN, or set CLAUDE_MOCK=1 explicitly)',
    );
  }

  if (mock) {
    return {
      mode: 'mock',
      stream,
      bin,
      workdir,
      model,
      run(input) {
        return enqueueStreamForWorkdir(workdir, () => mockClaudeStream(input));
      },
    };
  }

  return {
    mode: 'live',
    stream,
    bin,
    workdir,
    model,
    run(input) {
      const modelArg = input.model?.trim() || perBotModel;
      const args = buildClaudeArgs(input, {
        outputFormat,
        allowedTools,
        dangerouslySkipPermissions,
        verbose,
        includePartialMessages: stream,
        ...(modelArg ? { model: modelArg } : {}),
      });
      const childEnv = buildClaudeChildEnv(env);

      if (stream) {
        return enqueueStreamForWorkdir(workdir, () =>
          spawnClaudeStreamJson({
            bin,
            args,
            workdir,
            timeoutMs,
            env: childEnv,
          }),
        );
      }

      return (async function* () {
        const { stdout } = await enqueueForWorkdir(workdir, () =>
          spawnClaudeJson({
            bin,
            args,
            workdir,
            timeoutMs,
            env: childEnv,
          }),
        );
        const parsed = parseJsonResult(stdout);
        yield {
          delta: parsed.text,
          text: parsed.text,
          thinking: '',
          done: true,
          ...(parsed.sessionId ? { sessionId: parsed.sessionId } : {}),
        };
      })();
    },
  };
}
