/**
 * Curatao bot (Claude Code runtime, stubbed `claude` invocation):
 * confident filing + frontmatter, low confidence stays, invented
 * folder stays (never created), Claude down stays + backoff retry,
 * bad JSON stays, mock mode never files, the Claude child inherits
 * ANTHROPIC_* unchanged, re-exported segment re-classifies, no overwrite
 * of a different file, attempt recording prevents reclassify loops,
 * input/output dirs ignore the Chatao export path, single-instance lock,
 * unmentioned new export stays put, mention files a just-written export
 * immediately without a 2 second wait.
 * Real Claude Code is Mac-pending; this stubs the CLI.
 * Run: npm test -w @chatao/curatao-bot
 */
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BotTurn } from '@chatao/sdk';
import {
  Curatao,
  reply,
  resolveInputDir,
  resolveOutputDir,
  runtime,
  start,
} from '../src/curatao.js';

const curataoIndex = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/index.ts'),
  'utf8',
);
assert.match(curataoIndex, /\[curatao-bot\]/);
assert.match(curataoIndex, /formatClaudeStartupLog/);
assert.doesNotMatch(curataoIndex, /type: 'Curatao'/);

const curataoSrc = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/curatao.ts'),
  'utf8',
);
assert.doesNotMatch(curataoSrc, /CHATAO_EXPORT_DIR|CHATAO_CONFIG|\.chatao\/exports|resolveExportDir|_inbox/);
assert.doesNotMatch(curataoSrc, /fs\.watch|setInterval|CURATAO_SCAN_MS/);
assert.doesNotMatch(curataoSrc, /CURATAO_SETTLE_MS|DEFAULT_SETTLE_MS|settleMs|settling/);
assert.match(curataoIndex, /CHATAO_BOT_TOKEN/);
assert.doesNotMatch(curataoIndex, /idle until a mention/, 'no idle fallback without a token');
assert.doesNotMatch(curataoIndex, /filing watcher only|watcher keeps filing/);
const curataoDuty = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '../../catalog/bots/curatao.md'),
  'utf8',
);
assert.match(curataoDuty, /Exportao work directory|taobot_exportao/);
assert.doesNotMatch(curataoDuty, /only Robotao|only its own room|only this room/i);
assert.doesNotMatch(curataoDuty, /_inbox/);
assert.doesNotMatch(curataoDuty, /Baotao/);

const dir = mkdtempSync(path.join(tmpdir(), 'chatao-curatao-'));
const inputDir = path.join(dir, 'taobot_exportao');
const outputDir = path.join(dir, 'taobot_curatao');
mkdirSync(inputDir, { recursive: true });
mkdirSync(path.join(outputDir, 'chatao'), { recursive: true });

// Stubbed `claude` CLI: verdict by prompt marker, records invocations.
// Real Claude Code (Ollama-launched at home, Anthropic at company) is
// Mac-pending; this proves the harness invocation + filing mechanics.
const workdir = outputDir;
const recordPath = path.join(dir, 'claude-record.jsonl');
const downPath = path.join(dir, 'claude-down');
const fakeClaude = path.join(dir, 'fake-claude.mjs');
writeFileSync(
  fakeClaude,
  [
    '#!/usr/bin/env node',
    "import { appendFileSync, existsSync } from 'node:fs';",
    'const args = process.argv.slice(2);',
    "const prompt = args[args.indexOf('-p') + 1] ?? '';",
    'appendFileSync(process.env.FAKE_CLAUDE_RECORD, JSON.stringify({',
    '  args: args.filter((a) => a !== prompt), prompt,',
    '  anthropicBaseUrl: process.env.ANTHROPIC_BASE_URL ?? null,',
    '  anthropicModel: process.env.ANTHROPIC_MODEL ?? null,',
    '  hasAuthToken: Boolean(process.env.ANTHROPIC_AUTH_TOKEN),',
    "}) + '\\n');",
    'if (existsSync(process.env.FAKE_CLAUDE_DOWN_FILE)) {',
    "  console.error('fake claude: provider down'); process.exit(3);",
    '}',
    'let verdict;',
    "if (prompt.includes('Bad JSON')) verdict = 'I think chatao, probably.';",
    "else if (prompt.includes('File somewhere new'))",
    "  verdict = JSON.stringify({ folder: 'no-such-project', confidence: 0.99, topic: 'invented' });",
    "else if (prompt.includes('What is the weather') && !prompt.includes('Late reply'))",
    "  verdict = JSON.stringify({ folder: 'chatao', confidence: 0.3, topic: 'maybe' });",
    "else verdict = JSON.stringify({ folder: 'chatao', confidence: 0.92, topic: 'auto-export' });",
    "if (args.includes('stream-json')) {",
    "  console.log(JSON.stringify({ type: 'result', subtype: 'success', result: verdict, session_id: 'fake-session' }));",
    '} else {',
    "  console.log(JSON.stringify({ type: 'result', result: verdict, session_id: 'fake-session' }));",
    '}',
    '',
  ].join('\n'),
);
chmodSync(fakeClaude, 0o755);

function claudeEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CLAUDE_BIN: fakeClaude,
    CLAUDE_WORKDIR: workdir,
    CLAUDE_TIMEOUT_MS: '180000',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:11434',
    ANTHROPIC_AUTH_TOKEN: 'ollama',
    ANTHROPIC_MODEL: 'qwen3',
    FAKE_CLAUDE_RECORD: recordPath,
    FAKE_CLAUDE_DOWN_FILE: downPath,
    ...extra,
  };
  delete env.CLAUDE_MOCK;
  delete env.CLAUDE_STREAM;
  if (extra.CLAUDE_MOCK) env.CLAUDE_MOCK = extra.CLAUDE_MOCK;
  if (extra.CLAUDE_STREAM) env.CLAUDE_STREAM = extra.CLAUDE_STREAM;
  return env;
}

interface ClaudeRecord {
  args: string[];
  prompt: string;
  anthropicBaseUrl: string | null;
  anthropicModel: string | null;
  hasAuthToken: boolean;
}
function claudeRecords(): ClaudeRecord[] {
  if (!existsSync(recordPath)) return [];
  return readFileSync(recordPath, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as ClaudeRecord);
}

let nowMs = Date.now() + 60_000; // ahead of file mtimes; tests advance it explicitly
const curatao = new Curatao({
  inputDir,
  outputDir,
  env: claudeEnv(),
  getDuty: () => 'Curate the archive: file segments into existing folders.',
  getModel: () => 'qwen3',
  retryBaseMs: 1_000,
  now: () => nowMs,
  log: () => undefined,
});

function segmentFile(name: string, ask: string, reply: string): string {
  const content = [
    '---',
    'room: Devs',
    'date: 2026-12-20T00:00:00.000Z',
    `timeline: msg_${name}`,
    'messages: 2',
    'auto: true',
    `segment: corr-${name}`,
    'classification: null',
    '---',
    '',
    `# Devs · ${ask}`,
    '',
    `## Human · 2026-12-20T00:00:00.000Z · msg_${name}`,
    '',
    ask,
    '',
    '## Coder · 2026-12-20T00:01:00.000Z · msg_reply',
    '',
    reply,
    '',
  ].join('\n');
  const file = `2026-12-20-0000-Devs-${name}.md`;
  writeFileSync(path.join(inputDir, file), content);
  return file;
}

try {
  // (1) Confident → moved into existing folder, frontmatter updated.
  const f1 = segmentFile('aaaa0001', 'Implement auto-export', 'Done.');
  let results = await curatao.scanOnce();
  assert.equal(results.find((r) => r.file === f1)?.outcome, 'filed');
  assert.ok(!existsSync(path.join(inputDir, f1)), 'left Exportao work directory');
  const filed1 = readFileSync(path.join(outputDir, 'chatao', f1), 'utf8');
  assert.match(
    filed1,
    /classification:\n {2}folder: chatao\n {2}confidence: 0\.92\n {2}model: claude-code\/qwen3\n {2}by: curatao$/m,
  );
  assert.ok(filed1.includes('Implement auto-export'), 'body verbatim');
  const firstCall = claudeRecords().at(-1)!;
  assert.ok(
    firstCall.prompt.includes('["chatao"]'),
    'Claude sees only existing folders',
  );
  assert.ok(firstCall.prompt.includes('Curate the archive'), 'duty in prompt');
  assert.ok(firstCall.prompt.includes('Do not use any tools'), 'no-tools instruction');
  assert.ok(firstCall.args.includes('--model'), 'database model is passed as --model');
  assert.equal(firstCall.args[firstCall.args.indexOf('--model') + 1], 'qwen3');
  assert.equal(firstCall.anthropicBaseUrl, 'http://127.0.0.1:11434');
  assert.equal(firstCall.anthropicModel, null, 'child env does not carry ANTHROPIC_MODEL');
  assert.ok(firstCall.hasAuthToken, 'ANTHROPIC_AUTH_TOKEN inherited by Claude child');

  // (2) Low confidence → stays, attempt recorded, no reclassify loop.
  const f2 = segmentFile('aaaa0002', 'What is the weather?', 'Sunny.');
  results = await curatao.scanOnce();
  assert.equal(results.find((r) => r.file === f2)?.outcome, 'kept-low-confidence');
  const kept2 = readFileSync(path.join(inputDir, f2), 'utf8');
  assert.match(kept2, / {2}folder: pending\n {2}confidence: 0\.3/);
  assert.match(kept2, / {2}suggested: chatao/);
  assert.match(kept2, / {2}by: curatao/);
  assert.match(kept2, / {2}contentHash: [0-9a-f]{16}/);
  const callsBefore = claudeRecords().length;
  results = await curatao.scanOnce();
  assert.equal(results.find((r) => r.file === f2)?.outcome, 'skipped');
  assert.equal(claudeRecords().length, callsBefore, 'same content is not re-classified');

  // (3) Invented folder at high confidence → stays, folder not created.
  const f3 = segmentFile('aaaa0003', 'File somewhere new', 'OK.');
  results = await curatao.scanOnce();
  assert.equal(results.find((r) => r.file === f3)?.outcome, 'kept-low-confidence');
  assert.ok(existsSync(path.join(inputDir, f3)));
  assert.ok(!existsSync(path.join(outputDir, 'no-such-project')), 'never invents');

  // (4) Claude down → stays with error attempt + backoff; retry after
  // retryAfter succeeds when Claude is back.
  writeFileSync(downPath, 'down');
  const f4 = segmentFile('aaaa0004', 'Claude is down', 'Captured anyway.');
  results = await curatao.scanOnce();
  assert.equal(results.find((r) => r.file === f4)?.outcome, 'kept-error');
  const kept4 = readFileSync(path.join(inputDir, f4), 'utf8');
  assert.match(kept4, / {2}error: claude-unavailable/);
  assert.match(kept4, / {2}attempts: 1/);
  assert.match(kept4, / {2}retryAfter: /);
  results = await curatao.scanOnce();
  assert.equal(
    results.find((r) => r.file === f4)?.detail,
    'backoff',
    'no hammering a dead Claude',
  );
  rmSync(downPath);
  nowMs += 2_000; // past retryAfter
  results = await curatao.scanOnce();
  assert.equal(results.find((r) => r.file === f4)?.outcome, 'filed');
  assert.ok(existsSync(path.join(outputDir, 'chatao', f4)));

  // (4b) Bad JSON → stays with bad-response attempt.
  const f4b = segmentFile('aaaa0005', 'Bad JSON please', 'Hmm.');
  results = await curatao.scanOnce();
  assert.equal(results.find((r) => r.file === f4b)?.outcome, 'kept-error');
  assert.match(
    readFileSync(path.join(inputDir, f4b), 'utf8'),
    / {2}error: bad-response/,
  );

  // (5) Late-reply re-export: server rewrites the kept file with new
  // content + classification null → classifiable again, then filed.
  const f2b = segmentFile('aaaa0002', 'What is the weather?', 'Sunny. Late reply added.');
  assert.equal(f2b, f2, 'same deterministic filename');
  results = await curatao.scanOnce();
  assert.equal(results.find((r) => r.file === f2)?.outcome, 'filed');
  assert.ok(
    readFileSync(path.join(outputDir, 'chatao', f2), 'utf8').includes('Late reply'),
  );

  // (6) Never overwrite a different file in the target folder.
  const f6 = segmentFile('aaaa0006', 'Collision course', 'Watch out.');
  writeFileSync(path.join(outputDir, 'chatao', f6), '# Someone elses file\n');
  results = await curatao.scanOnce();
  assert.equal(results.find((r) => r.file === f6)?.outcome, 'kept-error');
  assert.equal(
    readFileSync(path.join(outputDir, 'chatao', f6), 'utf8'),
    '# Someone elses file\n',
    'existing different file untouched',
  );
  assert.match(
    readFileSync(path.join(inputDir, f6), 'utf8'),
    / {2}error: target-exists/,
  );

  // Non-segment files in the input dir are left alone.
  writeFileSync(path.join(inputDir, 'manual-note.md'), '# Manual\n');
  results = await curatao.scanOnce();
  assert.equal(
    results.find((r) => r.file === 'manual-note.md')?.outcome,
    'skipped',
  );
  assert.equal(
    readFileSync(path.join(inputDir, 'manual-note.md'), 'utf8'),
    '# Manual\n',
  );

  // (7) Office Anthropic endpoint: inherit URL/credential; --model from DB.
  const anthropic = new Curatao({
    inputDir,
    outputDir,
    env: claudeEnv({
      ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
      ANTHROPIC_API_KEY: 'office-key',
      ANTHROPIC_AUTH_TOKEN: '',
      ANTHROPIC_MODEL: 'office-model',
    }),
    getModel: () => 'office-model',
    retryBaseMs: 1_000,
    now: () => nowMs,
    log: () => undefined,
  });
  const f7 = segmentFile('aaaa0007', 'Company machine segment', 'Filed via Anthropic.');
  results = await anthropic.scanOnce();
  assert.equal(results.find((r) => r.file === f7)?.outcome, 'filed');
  assert.match(
    readFileSync(path.join(outputDir, 'chatao', f7), 'utf8'),
    / {2}model: claude-code\/office-model\n {2}by: curatao$/m,
  );
  const anthropicCall = claudeRecords().at(-1)!;
  assert.ok(anthropicCall.args.includes('--model'), 'office: database model is passed as --model');
  assert.equal(anthropicCall.args[anthropicCall.args.indexOf('--model') + 1], 'office-model');
  assert.equal(anthropicCall.anthropicBaseUrl, 'https://api.anthropic.com');
  assert.equal(anthropicCall.anthropicModel, null, 'office: child env does not carry ANTHROPIC_MODEL');

  // (8) Explicit mock mode (CLAUDE_MOCK=1) never files.
  const mockMissingModel = new Curatao({
    inputDir,
    outputDir,
    env: claudeEnv({ CLAUDE_MOCK: '1' }),
    retryBaseMs: 1_000,
    now: () => nowMs,
    log: () => undefined,
  });
  const f8missing = segmentFile('aaaa0008m', 'Mock missing model', 'Stay put.');
  await assert.rejects(
    () => mockMissingModel.scanOnce(),
    /database Model is empty/,
  );
  const mock = new Curatao({
    inputDir,
    outputDir,
    env: claudeEnv({ CLAUDE_MOCK: '1' }),
    getModel: () => 'qwen3',
    retryBaseMs: 1_000,
    now: () => nowMs,
    log: () => undefined,
  });
  const f8 = segmentFile('aaaa0008', 'Mock must not file this', 'Stay put.');
  const callsBeforeMock = claudeRecords().length;
  results = await mock.scanOnce();
  assert.equal(results.find((r) => r.file === f8)?.outcome, 'kept-error');
  assert.match(
    readFileSync(path.join(inputDir, f8), 'utf8'),
    / {2}error: claude-unavailable/,
  );
  assert.equal(claudeRecords().length, callsBeforeMock, 'mock spawns no claude');
  assert.equal(existsSync(path.join(inputDir, f8missing)), true, 'empty Model leaves the mock segment');

  // Workdir resolution ignores the Chatao export path.
  const home = path.join(dir, 'home');
  mkdirSync(path.join(home, '.chatao'), { recursive: true });
  writeFileSync(
    path.join(home, '.chatao', 'config.json'),
    JSON.stringify({ exportDir: '~/exports/projects' }),
  );
  assert.throws(
    () => resolveOutputDir({ env: {}, homeDir: home }),
    /CLAUDE_WORKDIR/,
    'missing CLAUDE_WORKDIR fails fast, no default workdir',
  );
  assert.throws(
    () => resolveInputDir({ env: {}, homeDir: home }),
    /CURATAO_INPUT_DIR/,
    'missing CURATAO_INPUT_DIR fails fast, no sibling derivation',
  );
  assert.equal(
    resolveInputDir({
      env: { CURATAO_INPUT_DIR: '~/Taobots/taobot_exportao' },
      homeDir: home,
    }),
    path.join(home, 'Taobots', 'taobot_exportao'),
  );
  assert.equal(
    resolveOutputDir({
      env: {
        CLAUDE_WORKDIR: '~/custom-curatao',
        CHATAO_EXPORT_DIR: '/tmp/elsewhere',
        CHATAO_CONFIG: path.join(home, '.chatao', 'config.json'),
      },
      homeDir: home,
    }),
    path.join(home, 'custom-curatao'),
    'CLAUDE_WORKDIR wins; Chatao export env is ignored',
  );

  // Single-instance lock: a second start() on the same output dir fails.
  const first = new Curatao({
    inputDir,
    outputDir,
    env: claudeEnv(),
    log: () => undefined,
  });
  first.start();
  try {
    assert.ok(existsSync(path.join(outputDir, '.curatao.lock')));
    assert.deepEqual(
      first.listProjectFolders(),
      ['chatao'],
      'lock dotfile is not a project folder',
    );
    const second = new Curatao({
      inputDir,
      outputDir,
      env: claudeEnv(),
      log: () => undefined,
    });
    // Same pid in this test process: simulate another holder by pid file.
    writeFileSync(path.join(outputDir, '.curatao.lock'), '1\n');
    assert.throws(() => second.start(), /already runs/);
  } finally {
    writeFileSync(
      path.join(outputDir, '.curatao.lock'),
      `${process.pid}\n`,
    );
    first.stop();
  }
  assert.ok(!existsSync(path.join(outputDir, '.curatao.lock')), 'lock released');
  assert.deepEqual(
    readdirSync(inputDir).filter((f) => f.startsWith('.tmp')),
    [],
    'no temp files left behind',
  );

  // Unmentioned new export is not filed. A mention files it.
  const mentionRoot = mkdtempSync(path.join(tmpdir(), 'chatao-curatao-mention-'));
  const mentionInput = path.join(mentionRoot, 'taobot_exportao');
  const mentionOutput = path.join(mentionRoot, 'taobot_curatao');
  mkdirSync(mentionInput, { recursive: true });
  mkdirSync(path.join(mentionOutput, 'chatao'), { recursive: true });
  const mentionRecord = path.join(mentionRoot, 'claude-record.jsonl');
  const savedEnv: Record<string, string | undefined> = {
    CLAUDE_BIN: process.env.CLAUDE_BIN,
    CLAUDE_WORKDIR: process.env.CLAUDE_WORKDIR,
    CLAUDE_MOCK: process.env.CLAUDE_MOCK,
    CLAUDE_STREAM: process.env.CLAUDE_STREAM,
    ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
    ANTHROPIC_AUTH_TOKEN: process.env.ANTHROPIC_AUTH_TOKEN,
    ANTHROPIC_MODEL: process.env.ANTHROPIC_MODEL,
    FAKE_CLAUDE_RECORD: process.env.FAKE_CLAUDE_RECORD,
    FAKE_CLAUDE_DOWN_FILE: process.env.FAKE_CLAUDE_DOWN_FILE,
  };
  const mentionTurn = (): BotTurn => ({
    roomId: 'robotao',
    messageId: 'msg_mention',
    text: '@Curatao file pending exports',
    fromName: 'Human',
    fromKind: 'user',
    duty: 'Curate the archive: file segments into existing folders.',
    model: 'qwen3',
    botName: 'Curatao',
    transcript: '',
    roster: '',
    correlationId: 'corr_mention',
    token: 'test-token',
    httpUrl: 'http://127.0.0.1:8787',
    attachments: [],
    attachmentFiles: [],
    attachmentPaths: [],
    attachmentFailures: [],
    attachmentContext: '',
    downloadAttachment: async () => {
      throw new Error('no attachments in this fake turn');
    },
    uploadAttachment: async () => {
      throw new Error('no uploads in this fake turn');
    },
    progress: () => undefined,
  });
  try {
    process.env.CLAUDE_BIN = fakeClaude;
    process.env.CLAUDE_WORKDIR = mentionOutput;
    process.env.CLAUDE_TIMEOUT_MS = '180000';
    process.env.CURATAO_INPUT_DIR = mentionInput;
    process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:11434';
    process.env.ANTHROPIC_AUTH_TOKEN = 'ollama';
    process.env.ANTHROPIC_MODEL = 'qwen3';
    process.env.FAKE_CLAUDE_RECORD = mentionRecord;
    process.env.FAKE_CLAUDE_DOWN_FILE = downPath;
    delete process.env.CLAUDE_MOCK;
    delete process.env.CLAUDE_STREAM;

    start();
    const mentionFile = '2026-12-20-0000-Devs-bbbb0001.md';
    writeFileSync(
      path.join(mentionInput, mentionFile),
      [
        '---',
        'room: Devs',
        'date: 2026-12-20T00:00:00.000Z',
        'timeline: msg_bbbb0001',
        'messages: 2',
        'auto: true',
        'segment: corr-bbbb0001',
        'classification: null',
        '---',
        '',
        '# Devs · Mention files this',
        '',
        '## Human · 2026-12-20T00:00:00.000Z · msg_bbbb0001',
        '',
        'Mention files this',
        '',
        '## Coder · 2026-12-20T00:01:00.000Z · msg_reply',
        '',
        'Ready.',
        '',
      ].join('\n'),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.ok(
      existsSync(path.join(mentionInput, mentionFile)),
      'unmentioned new export stays in the Exportao work directory',
    );
    assert.ok(
      !existsSync(path.join(mentionOutput, 'chatao', mentionFile)),
      'unmentioned new export is not filed',
    );
    assert.ok(!existsSync(mentionRecord), 'unmentioned export does not call the model');

    const mentionMtimeMs = statSync(path.join(mentionInput, mentionFile)).mtimeMs;
    assert.ok(
      Date.now() - mentionMtimeMs < 2_000,
      'mention sees a file whose mtime is younger than 2 seconds',
    );
    const mentionStarted = Date.now();
    const status = await reply(mentionTurn());
    assert.ok(
      Date.now() - mentionStarted < 2_000,
      'mention files immediately without the 2 second wait',
    );
    assert.match(status, /Filed this run: 1/);
    assert.ok(
      !existsSync(path.join(mentionInput, mentionFile)),
      'mention moves the export out of the Exportao work directory',
    );
    assert.ok(
      existsSync(path.join(mentionOutput, 'chatao', mentionFile)),
      'mention files the export into the Curatao work directory',
    );
    assert.ok(existsSync(mentionRecord), 'mention calls the model');
  } finally {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(mentionRoot, { recursive: true, force: true });
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const runtimeDir = mkdtempSync(path.join(tmpdir(), 'chatao-curatao-runtime-'));
process.env.CLAUDE_BIN = 'claude';
process.env.CLAUDE_WORKDIR = runtimeDir;
process.env.CLAUDE_TIMEOUT_MS = '5000';
process.env.CLAUDE_MOCK = '1';
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:11434';
process.env.CURATAO_INPUT_DIR = runtimeDir;
const reported = runtime();
assert.equal(reported.implementation, 'curatao-bot');
assert.equal(reported.baseUrl, 'http://127.0.0.1:11434');
assert.equal(reported.model, undefined);
assert.equal(reported.provider, undefined);
rmSync(runtimeDir, { recursive: true, force: true });

console.log('test-curatao-bot: ok');
