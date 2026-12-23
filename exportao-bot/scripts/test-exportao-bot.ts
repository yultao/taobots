/**
 * Exportao: one bot watches membership rooms, writes Markdown into its
 * work directory, ignores other rooms, skips bot-only chains, force-closes
 * on a new human root, late-reply rewrite, no model.
 * Run: npm test -w @taobots/exportao-bot
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RoomMessage } from '@chatao/protocol';
import { Exportao, resolveArchiveDir, resolveWorkdir } from '../src/exportao.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const indexSrc = readFileSync(path.join(root, 'src/index.ts'), 'utf8');
const exportaoSrc = readFileSync(path.join(root, 'src/exportao.ts'), 'utf8');
assert.match(indexSrc, /\[exportao-bot\] name=\$\{botName\}/);
assert.doesNotMatch(indexSrc, /openai|claude|anthropic|model/i);
assert.doesNotMatch(exportaoSrc, /createClaudeRunner|openai|ANTHROPIC_|OPENAI_/);
assert.match(exportaoSrc, /autoJoinMemberships: false/);
assert.match(exportaoSrc, /listBotRooms/);
assert.doesNotMatch(exportaoSrc, /CHATAO_ROOM_ID/);
assert.doesNotMatch(exportaoSrc, /autoExport/);
assert.doesNotMatch(exportaoSrc, /CHATAO_EXPORT_DIR|CHATAO_CONFIG|\.chatao\/exports|resolveExportDir/);

const desk = path.resolve(root, '..');
const launch = JSON.parse(readFileSync(path.join(desk, 'scripts/launch.json'), 'utf8')) as {
  exportao: string[];
  roomForBot: Record<string, string>;
};
const rooms = readdirSync(path.join(desk, 'catalog/rooms'))
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(readFileSync(path.join(desk, 'catalog/rooms', f), 'utf8')) as {
    key: string;
    members: string[];
  });
const exportaoBots = readdirSync(path.join(desk, 'catalog/bots'))
  .filter((f) => f.startsWith('exportao') && f.endsWith('.md'))
  .map((f) => {
    const raw = readFileSync(path.join(desk, 'catalog/bots', f), 'utf8');
    const id = raw.match(/^id: (\S+)/m)?.[1];
    const key = raw.match(/^key: (\S+)/m)?.[1];
    return { id, key, file: f };
  });
const exportRooms = new Set(['specs', 'design', 'pulls', 'devs', 'minutes']);
assert.deepEqual(launch.exportao, ['exportao'], 'launch.json starts one Exportao');
assert.equal(launch.roomForBot.exportao, undefined, 'Exportao is not mapped to one room');
assert.equal(exportaoBots.length, 1, 'one Exportao catalog bot');
assert.equal(exportaoBots[0]?.key, 'exportao');
assert.equal(exportaoBots[0]?.id, 'bot_seed_exportao');
assert.equal(exportaoBots[0]?.file, 'exportao.md');
for (const room of rooms) {
  const hasExportao = room.members.includes('bot_seed_exportao');
  const leftover = room.members.filter((id) => id.startsWith('bot_seed_exportao_'));
  assert.equal(leftover.length, 0, `${room.key} has no leftover Exportao seat`);
  if (exportRooms.has(room.key)) {
    assert.equal(hasExportao, true, `${room.key} invites Exportao`);
  } else {
    assert.equal(hasExportao, false, `${room.key} has no Exportao`);
  }
}
const curatao = readFileSync(path.join(desk, 'catalog/bots/curatao.md'), 'utf8');
assert.match(curatao, /Exportao work directory|taobot_exportao/);
assert.doesNotMatch(curatao, /only Robotao|only its own room|only this room/i);
assert.doesNotMatch(curatao, /_inbox/);

const home = path.join(tmpdir(), 'exportao-home-unused');
assert.equal(
  resolveWorkdir({ env: {}, homeDir: home }),
  path.join(home, 'Taobots', 'taobot_exportao'),
);
assert.equal(
  resolveWorkdir({
    env: { CLAUDE_WORKDIR: '~/custom-exportao', CHATAO_EXPORT_DIR: '/tmp/chatao-exports' },
    homeDir: home,
  }),
  path.join(home, 'custom-exportao'),
  'CLAUDE_WORKDIR wins; CHATAO_EXPORT_DIR is ignored',
);
assert.equal(
  resolveArchiveDir(path.join(home, 'Taobots', 'taobot_exportao')),
  path.join(home, 'Taobots', 'taobot_curatao'),
);

const dir = mkdtempSync(path.join(tmpdir(), 'chatao-exportao-'));
const workdir = path.join(dir, 'taobot_exportao');
const archiveDir = path.join(dir, 'taobot_curatao');
mkdirSync(workdir, { recursive: true });
mkdirSync(path.join(archiveDir, 'chatao'), { recursive: true });

const roomId = 'room_devs';
const specsRoom = 'room_specs';
const otherRoom = 'room_glass';
const human = { id: 'user_george', kind: 'user' as const, displayName: 'George' };
const botActor = { id: 'bot_coder', kind: 'bot' as const, displayName: 'Coder' };

function msg(
  partial: Partial<RoomMessage> & Pick<RoomMessage, 'id' | 'text' | 'sender' | 'correlationId'>,
): RoomMessage {
  return {
    roomId,
    createdAt: '2026-12-22T18:00:00.000Z',
    ...partial,
  };
}

function outFiles(): string[] {
  return readdirSync(workdir).filter((f) => f.endsWith('.md')).sort();
}

function readOut(name?: string): string {
  const files = outFiles();
  if (name) {
    const match = files.find((f) => f.includes(name));
    assert.ok(match, `expected workdir file containing ${name}, got ${files.join(',')}`);
    return readFileSync(path.join(workdir, match), 'utf8');
  }
  assert.equal(files.length, 1, `expected one workdir file, got ${files.join(',')}`);
  return readFileSync(path.join(workdir, files[0]!), 'utf8');
}

async function waitFor(label: string, predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

const exporter = new Exportao({
  rooms: [
    { id: roomId, name: 'Devs' },
    { id: specsRoom, name: 'Specs' },
  ],
  workdir,
  archiveDir,
  debounceMs: 40,
  log: () => undefined,
});

exporter.ingest(
  msg({
    id: 'm_other',
    roomId: otherRoom,
    sender: human,
    text: 'Do not export Glass from Exportao',
    correlationId: 'corr-other',
  }),
);
exporter.ingest(
  msg({
    id: 'm_root',
    sender: human,
    text: 'Implement auto-export for chatao segments',
    correlationId: 'corr-1',
    mentions: [{ id: 'bot_coder', kind: 'bot', displayName: 'Coder' }],
  }),
);
exporter.ingest(
  msg({
    id: 'm_bot',
    sender: botActor,
    text: 'Done: segments export after quiescence.',
    correlationId: 'corr-1',
    createdAt: '2026-12-22T18:00:01.000Z',
  }),
);
await waitFor('corr-1 exported', () => outFiles().length === 1);
const md1 = readOut();
assert.match(md1, /^---\nroom: Devs\n/m);
assert.ok(md1.includes('timeline: m_root'));
assert.match(md1, /^messages: 2$/m);
assert.match(md1, /^auto: true$/m);
assert.match(md1, /^segment: corr-1$/m);
assert.match(md1, /^classification: null$/m);
assert.ok(md1.includes('Implement auto-export for chatao segments'));
assert.ok(md1.includes('Done: segments export after quiescence.'));
assert.ok(md1.includes('```mermaid'));
assert.equal(md1.includes('Do not export Glass'), false);
assert.match(outFiles()[0]!, /^\d{4}-\d{2}-\d{2}-\d{4}-Devs-[0-9a-f]{8}\.md$/);

exporter.ingest(
  msg({
    id: 'm_specs',
    roomId: specsRoom,
    sender: human,
    text: 'Specs writeup needs a gap list',
    correlationId: 'corr-specs',
    createdAt: '2026-12-22T18:00:03.000Z',
  }),
);
await waitFor('specs exported', () => outFiles().some((f) => f.includes('-Specs-')));
assert.equal(readOut('Specs').includes('Specs writeup needs a gap list'), true);
assert.equal(outFiles().some((f) => f.includes('Glass')), false);

const filed = path.join(archiveDir, 'chatao', outFiles().find((f) => f.includes('-Devs-'))!);
writeFileSync(filed, md1.replace('classification: null', 'classification:\n  folder: chatao\n'));
rmSync(path.join(workdir, outFiles().find((f) => f.includes('-Devs-'))!));
exporter.ingest(
  msg({
    id: 'm_late',
    sender: botActor,
    text: 'Late follow-up: also handles restarts.',
    correlationId: 'corr-1',
    createdAt: '2026-12-22T18:00:02.000Z',
  }),
);
await waitFor(
  'late reply re-export',
  () => outFiles().some((f) => f.includes('-Devs-') && readOut('Devs').includes('messages: 3')),
);
assert.equal(readOut('Devs').includes('Late follow-up: also handles restarts.'), true);
assert.equal(readdirSync(path.join(archiveDir, 'chatao')).filter((f) => f.endsWith('.md')).length, 0);

exporter.ingest(
  msg({
    id: 'm_bot_only',
    sender: botActor,
    text: 'bot chain with no human root',
    correlationId: 'corr-bot',
    createdAt: '2026-12-22T18:01:00.000Z',
  }),
);
await new Promise((resolve) => setTimeout(resolve, 80));
assert.equal(
  outFiles().some((f) => readFileSync(path.join(workdir, f), 'utf8').includes('corr-bot')),
  false,
  'bot-only chain is not exported',
);

exporter.ingest(
  msg({
    id: 'm_q2',
    sender: human,
    text: 'First question',
    correlationId: 'corr-2',
    createdAt: '2026-12-22T18:02:00.000Z',
  }),
);
exporter.ingest(
  msg({
    id: 'm_q3',
    sender: human,
    text: 'Second question force-closes the first',
    correlationId: 'corr-3',
    createdAt: '2026-12-22T18:02:01.000Z',
  }),
);
await waitFor('force-close corr-2', () =>
  outFiles().some((f) => readFileSync(path.join(workdir, f), 'utf8').includes('segment: corr-2')),
);

exporter.stop();
rmSync(dir, { recursive: true, force: true });
console.log('test-exportao-bot: ok');
