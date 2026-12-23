/**
 * Exportao: watch durable messages in the rooms this bot belongs to and
 * write each completed human-ask segment as the same verbatim Markdown the
 * Chatao server auto-export writes, into <exportDir>/_inbox for Curatao to file.
 *
 * No model. Joins only membership rooms. Other rooms are ignored.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  exportSlug,
  mentionedBotIds,
  renderTimelineExportMarkdown,
  type RoomMessage,
  type TimelineExportEdge,
} from '@chatao/protocol';
import { ChataoBot, listBotRooms } from '@chatao/sdk';

export const INBOX = '_inbox';
export const DEFAULT_DEBOUNCE_MS = 90_000;

export interface ExportaoRoom {
  id: string;
  name: string;
}

export interface ExportaoOptions {
  rooms: readonly ExportaoRoom[];
  exportDir: string;
  debounceMs?: number;
  workdir?: string;
  log?: (msg: string) => void;
}

interface PendingSegment {
  roomId: string;
  correlationId: string;
  timer?: ReturnType<typeof setTimeout> | undefined;
  exporting?: Promise<void> | undefined;
  dirty?: boolean;
  needsExport?: boolean;
}

/** Export-dir resolution, same rules as Curatao and the server. */
export function resolveExportDir(opts?: {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}): string {
  const env = opts?.env ?? process.env;
  const homeDir = opts?.homeDir ?? os.homedir();
  const fromEnv = env.CHATAO_EXPORT_DIR?.trim();
  if (fromEnv) return expandPath(fromEnv, homeDir);
  const configFile = expandPath(
    env.CHATAO_CONFIG?.trim() || path.join(homeDir, '.chatao', 'config.json'),
    homeDir,
  );
  let text: string;
  try {
    text = fs.readFileSync(configFile, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return path.join(homeDir, '.chatao', 'exports');
    }
    throw new Error(`config file ${configFile}: cannot read (${(err as Error).message})`);
  }
  const parsed = JSON.parse(text) as { exportDir?: unknown };
  if (parsed.exportDir === undefined) return path.join(homeDir, '.chatao', 'exports');
  if (typeof parsed.exportDir !== 'string' || !parsed.exportDir.trim()) {
    throw new Error(`config file ${configFile}: field "exportDir" must be a non-empty string`);
  }
  return expandPath(parsed.exportDir.trim(), homeDir);
}

function expandPath(raw: string, homeDir: string): string {
  if (raw === '~') return homeDir;
  if (raw.startsWith('~/')) return path.join(homeDir, raw.slice(2));
  return path.resolve(raw);
}

function previewText(text: string, max = 72): string {
  const one = text.replace(/\s+/g, ' ').trim();
  if (one.length <= max) return one;
  return `${one.slice(0, max - 1)}…`;
}

function deriveEdges(messages: readonly RoomMessage[]): TimelineExportEdge[] {
  const edges: TimelineExportEdge[] = [];
  const openBots = new Set<string>();
  const alwaysEdged = new Set<string>();
  let root: RoomMessage | undefined;
  for (const m of messages) {
    const outbound = mentionedBotIds(m.mentions).filter((id) => id !== m.sender.id);
    if (m.sender.kind === 'user' && !root) root = m;
    if (m.sender.kind === 'bot' && root && !openBots.has(m.sender.id)) {
      if (!alwaysEdged.has(m.sender.id)) {
        alwaysEdged.add(m.sender.id);
        edges.push({ fromActorId: root.sender.id, toActorId: m.sender.id, reason: 'always' });
      }
      openBots.add(m.sender.id);
    }
    if (outbound.length > 0) {
      openBots.delete(m.sender.id);
      for (const botId of outbound) {
        edges.push({ fromActorId: m.sender.id, toActorId: botId, reason: 'mention' });
        openBots.add(botId);
      }
    } else if (m.sender.kind === 'bot') {
      openBots.delete(m.sender.id);
    }
  }
  return edges;
}

function segmentFilename(
  roomName: string,
  roomId: string,
  root: RoomMessage,
  correlationId: string,
): string {
  const d = new Date(root.createdAt);
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const time = `${pad(d.getHours())}${pad(d.getMinutes())}`;
  const hash = createHash('sha256').update(`${roomId}\0${correlationId}`).digest('hex').slice(0, 8);
  return `${date}-${time}-${exportSlug(roomName, 24)}-${hash}.md`;
}

function segmentHash(filename: string): string {
  return filename.slice(-11, -3);
}

function pendingKey(roomId: string, correlationId: string): string {
  return `${roomId}\0${correlationId}`;
}

export class Exportao {
  readonly exportDir: string;
  private readonly rooms = new Map<string, string>();
  private readonly debounceMs: number;
  private readonly workdir: string | undefined;
  private readonly log: (msg: string) => void;
  private readonly messages = new Map<string, RoomMessage>();
  private readonly pending = new Map<string, PendingSegment>();
  private readonly currentCorrelation = new Map<string, string>();

  constructor(opts: ExportaoOptions) {
    if (opts.rooms.length === 0) throw new Error('Exportao needs at least one room');
    for (const room of opts.rooms) this.rooms.set(room.id, room.name);
    this.exportDir = opts.exportDir;
    this.debounceMs = opts.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.workdir = opts.workdir;
    this.log = opts.log ?? ((msg) => console.log(`[exportao] ${msg}`));
    this.loadLedger();
  }

  /** Record one durable room message. Messages from other rooms are dropped. */
  ingest(message: RoomMessage): void {
    if (!this.rooms.has(message.roomId)) return;
    this.messages.set(message.id, message);
    this.saveLedger();
    const correlationId = message.correlationId ?? message.id;
    if (message.sender.kind === 'user') {
      const previous = this.currentCorrelation.get(message.roomId);
      this.currentCorrelation.set(message.roomId, correlationId);
      if (previous && previous !== correlationId) this.forceClose(message.roomId, previous);
    }
    this.touch(message.roomId, correlationId);
  }

  ingestMany(messages: readonly RoomMessage[]): void {
    const ordered = [...messages].sort((a, b) =>
      a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0,
    );
    for (const message of ordered) this.ingest(message);
  }

  async flush(): Promise<void> {
    const running = [...this.pending.values()]
      .map((seg) => seg.exporting)
      .filter((p): p is Promise<void> => Boolean(p));
    await Promise.allSettled(running);
  }

  stop(): void {
    for (const seg of this.pending.values()) {
      if (seg.timer) clearTimeout(seg.timer);
    }
    this.pending.clear();
  }

  private touch(roomId: string, correlationId: string): void {
    const seg = this.ensure(roomId, correlationId);
    seg.needsExport = true;
    if (seg.timer) clearTimeout(seg.timer);
    seg.timer = setTimeout(() => {
      seg.timer = undefined;
      if (!seg.needsExport) return;
      void this.exportSegment(seg);
    }, this.debounceMs);
    seg.timer.unref?.();
  }

  private forceClose(roomId: string, correlationId: string): void {
    const seg = this.pending.get(pendingKey(roomId, correlationId));
    if (!seg || (!seg.needsExport && !seg.exporting)) return;
    if (seg.timer) {
      clearTimeout(seg.timer);
      seg.timer = undefined;
    }
    void this.exportSegment(seg);
  }

  private ensure(roomId: string, correlationId: string): PendingSegment {
    const key = pendingKey(roomId, correlationId);
    let seg = this.pending.get(key);
    if (!seg) {
      seg = { roomId, correlationId };
      this.pending.set(key, seg);
    }
    return seg;
  }

  private exportSegment(seg: PendingSegment): Promise<void> {
    if (seg.exporting) {
      seg.dirty = true;
      return seg.exporting;
    }
    seg.needsExport = false;
    const roomName = this.rooms.get(seg.roomId) ?? seg.roomId;
    const run = (async () => {
      try {
        this.writeSegment(seg.roomId, roomName, seg.correlationId);
      } catch (err) {
        this.log(
          `export failed room=${roomName} segment=${seg.correlationId} ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    })();
    seg.exporting = run;
    void run.finally(() => {
      seg.exporting = undefined;
      const key = pendingKey(seg.roomId, seg.correlationId);
      if (seg.dirty) {
        seg.dirty = false;
        void this.exportSegment(seg);
      } else if (!seg.timer && !seg.needsExport) {
        if (this.pending.get(key) === seg) this.pending.delete(key);
      }
    });
    return run;
  }

  private writeSegment(roomId: string, roomName: string, correlationId: string): void {
    const messages = [...this.messages.values()]
      .filter((m) => m.roomId === roomId && (m.correlationId ?? m.id) === correlationId)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
    const root = messages.find((m) => m.sender.kind === 'user');
    if (!root) return;

    const filename = segmentFilename(roomName, roomId, root, correlationId);
    const nameById = new Map<string, string>();
    for (const m of messages) {
      const name = (m.sender.displayName ?? '').trim();
      if (name) nameById.set(m.sender.id, name);
      for (const mention of m.mentions ?? []) {
        const mentionName = (mention.displayName ?? '').trim();
        if (mentionName && !nameById.has(mention.id)) nameById.set(mention.id, mentionName);
      }
    }
    const markdown = renderTimelineExportMarkdown({
      roomName,
      label: previewText(root.text),
      startMs: new Date(root.createdAt).getTime(),
      timelineId: root.id,
      messages,
      edges: deriveEdges(messages),
      nameById,
      extraFrontmatter: ['auto: true', `segment: ${correlationId}`, 'classification: null'],
    });

    const inboxDir = path.join(this.exportDir, INBOX);
    fs.mkdirSync(inboxDir, { recursive: true });
    const inboxPath = path.join(inboxDir, filename);
    const tmpPath = path.join(inboxDir, `.tmp-${process.pid}-${segmentHash(filename)}`);
    fs.writeFileSync(tmpPath, markdown, 'utf8');
    fs.renameSync(tmpPath, inboxPath);
    this.removeStaleCopies(filename, inboxPath);
    this.log(`exported room=${roomName} segment=${correlationId} -> ${inboxPath}`);
  }

  private removeStaleCopies(filename: string, keepPath: string): void {
    const suffix = `-${segmentHash(filename)}.md`;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.exportDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const dir = path.join(this.exportDir, entry.name);
      let files: string[];
      try {
        files = fs.readdirSync(dir);
      } catch {
        continue;
      }
      for (const file of files) {
        if (!file.endsWith(suffix)) continue;
        if (!/^\d{4}-\d{2}-\d{2}-\d{4}-.+-[0-9a-f]{8}\.md$/.test(file)) continue;
        const candidate = path.join(dir, file);
        if (candidate === keepPath) continue;
        try {
          fs.unlinkSync(candidate);
        } catch {
          // Best effort.
        }
      }
    }
  }

  private ledgerPath(): string | undefined {
    return this.workdir ? path.join(this.workdir, 'messages.json') : undefined;
  }

  private loadLedger(): void {
    const file = this.ledgerPath();
    if (!file || !fs.existsSync(file)) return;
    try {
      const rows = JSON.parse(fs.readFileSync(file, 'utf8')) as RoomMessage[];
      for (const row of rows) {
        if (row?.id && this.rooms.has(row.roomId)) this.messages.set(row.id, row);
      }
    } catch {
      this.log(`ledger unreadable at ${file}`);
    }
  }

  private saveLedger(): void {
    const file = this.ledgerPath();
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const rows = [...this.messages.values()].sort((a, b) =>
      a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0,
    );
    fs.writeFileSync(file, `${JSON.stringify(rows)}\n`);
  }
}

function envMs(name: string): number | undefined {
  const raw = process.env[name]?.trim();
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

function resolveWorkdir(): string {
  return (
    process.env.CLAUDE_WORKDIR?.trim() ||
    path.join(os.homedir(), 'Taobots', 'taobot_exportao')
  );
}

/** Join membership rooms and export their completed human-ask segments. */
export async function start(): Promise<void> {
  const token = process.env.CHATAO_BOT_TOKEN?.trim();
  if (!token) {
    console.error('[exportao] CHATAO_BOT_TOKEN is required');
    process.exit(1);
  }
  const httpUrl = (process.env.CHATAO_URL?.trim() || 'http://127.0.0.1:8787').replace(/\/$/, '');
  const memberships = await listBotRooms(httpUrl, token);
  if (memberships.length === 0) {
    console.error('[exportao] bot has no room memberships');
    process.exit(1);
  }
  const debounceMs = envMs('EXPORTAO_DEBOUNCE_MS');
  const workdir = resolveWorkdir();
  fs.mkdirSync(workdir, { recursive: true });
  const exporter = new Exportao({
    rooms: memberships.map((room) => ({ id: room.id, name: room.name })),
    exportDir: resolveExportDir(),
    workdir,
    ...(debounceMs !== undefined ? { debounceMs } : {}),
  });

  const roomIds = memberships.map((room) => room.id);
  const bot = new ChataoBot({
    wsUrl: `${httpUrl.replace(/^http/i, 'ws')}/ws`,
    httpUrl,
    botToken: token,
    roomIds,
    autoJoinMemberships: false,
    roomHistoryLimit: 50,
    runtime: { implementation: 'exportao-bot' },
  });
  bot.on('roomJoined', (info) => {
    if (!roomIds.includes(info.roomId)) return;
    if (info.history?.length) exporter.ingestMany(info.history);
  });
  bot.on('messageNew', (_envelope, payload) => {
    if (payload.message) exporter.ingest(payload.message);
  });
  bot.on('error', (payload) => {
    console.error('[exportao] protocol error', payload.code, payload.message);
  });
  bot.start();
  await bot.waitUntilConnected();
  for (const roomId of roomIds) await bot.joinRoom(roomId);
  const names = memberships.map((room) => room.name).join(',');
  console.log(
    `[exportao] watching rooms=${names} inbox=${exporter.exportDir}/${INBOX}`,
  );
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      exporter.stop();
      bot.stop();
      process.exit(0);
    });
  }
}
