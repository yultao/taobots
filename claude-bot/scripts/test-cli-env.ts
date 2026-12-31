/**
 * Offline asserts for required Claude config (no defaults) and
 * stored-login preservation.
 * Run: npx tsx claude-bot/scripts/test-cli-env.ts
 */
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  buildClaudeArgs,
  buildClaudeChildEnv,
  createClaudeRunner,
  deskBotName,
  formatClaudeCliCommand,
  formatClaudeStartupLog,
  hasClaudeStoredLogin,
  requireClaudeConfig,
} from '../src/cli.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}
function assertThrows(fn: () => unknown, pattern: RegExp, msg: string): void {
  try {
    fn();
  } catch (err) {
    assert(pattern.test(err instanceof Error ? err.message : String(err)), msg);
    return;
  }
  throw new Error(`${msg}: did not throw`);
}

// buildClaudeChildEnv merges process.env; keep the test hermetic.
for (const key of [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_MODEL',
  'CLAUDE_MOCK',
]) {
  delete process.env[key];
}

function isolatedEnv(home: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    HOME: home,
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    PATH: process.env.PATH,
    ...extra,
  };
}

const home = mkdtempSync(path.join(tmpdir(), 'claude-required-config-'));
const configDir = path.join(home, '.claude');
mkdirSync(configDir, { recursive: true });

const unset = isolatedEnv(home);
assert(!hasClaudeStoredLogin(unset), 'fresh home has no stored login');

// No defaults: missing config fails fast naming every missing variable.
assertThrows(
  () => requireClaudeConfig(unset),
  /ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN or ANTHROPIC_API_KEY/,
  'missing config names all variables',
);
assertThrows(
  () => buildClaudeChildEnv(unset),
  /ANTHROPIC_BASE_URL/,
  'child env fails fast without config',
);
assertThrows(
  () => formatClaudeStartupLog({ name: 'Product', env: unset }),
  /ANTHROPIC_BASE_URL/,
  'startup log fails fast without config',
);
// Explicit local Ollama config passes through unchanged; nothing filled in.
const ollama = isolatedEnv(home, {
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:11434',
  ANTHROPIC_AUTH_TOKEN: 'ollama',
  ANTHROPIC_MODEL: 'qwen3',
});
requireClaudeConfig(ollama);
const child = buildClaudeChildEnv(ollama);
assert(child.ANTHROPIC_BASE_URL === 'http://127.0.0.1:11434', 'child base url as configured');
assert(child.ANTHROPIC_AUTH_TOKEN === 'ollama', 'child auth token as configured');
assert(child.ANTHROPIC_MODEL === undefined, 'child env drops ANTHROPIC_MODEL');

// Written empty token is missing config, not a silent default.
assertThrows(
  () =>
    requireClaudeConfig(
      isolatedEnv(home, {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:11434',
        ANTHROPIC_AUTH_TOKEN: '',
      }),
    ),
  /ANTHROPIC_AUTH_TOKEN or ANTHROPIC_API_KEY/,
  'written empty token fails fast',
);

// Explicit mock needs no endpoint config.
requireClaudeConfig(isolatedEnv(home, { CLAUDE_MOCK: '1' }));

// Stored login: ANTHROPIC_* may stay unset, nothing is filled in.
writeFileSync(
  path.join(configDir, '.credentials.json'),
  JSON.stringify({
    claudeAiOauth: { accessToken: 'stored-access', refreshToken: 'stored-refresh' },
  }),
);
const loggedIn = isolatedEnv(home);
assert(hasClaudeStoredLogin(loggedIn), 'credentials file counts as stored login');
requireClaudeConfig(loggedIn);
const preserved = buildClaudeChildEnv(loggedIn);
assert(preserved.ANTHROPIC_BASE_URL === undefined, 'stored login leaves base url unset');
assert(preserved.ANTHROPIC_AUTH_TOKEN === undefined, 'stored login leaves token unset');
assert(preserved.ANTHROPIC_API_KEY === undefined, 'stored login leaves api key unset');
assert(preserved.ANTHROPIC_MODEL === undefined, 'stored login leaves model unset');
const loginOverride = buildClaudeChildEnv(
  isolatedEnv(home, { ANTHROPIC_MODEL: 'company-model' }),
);
assert(loginOverride.ANTHROPIC_MODEL === undefined, 'written ANTHROPIC_MODEL is not a child model');
assert(loginOverride.ANTHROPIC_AUTH_TOKEN === undefined, 'login override leaves token unset');

writeFileSync(path.join(configDir, '.credentials.json'), '{}\n');
writeFileSync(
  path.join(configDir, '.claude.json'),
  JSON.stringify({ oauthAccount: { accountUuid: 'acct-1', emailAddress: 'dev@example.com' } }),
);
assert(hasClaudeStoredLogin(isolatedEnv(home)), 'oauthAccount counts as stored login');

const homeLog = formatClaudeStartupLog({
  name: 'Product',
  env: isolatedEnv(mkdtempSync(path.join(tmpdir(), 'claude-startup-home-')), {
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:11434',
    ANTHROPIC_AUTH_TOKEN: 'ollama',
    ANTHROPIC_MODEL: 'qwen3',
  }),
});
assert(homeLog.includes('name=Product'), 'startup log names the bot');
assert(!homeLog.includes('type='), 'startup log omits type');
assert(!homeLog.includes('runtime='), 'startup log omits runtime');
assert(homeLog.includes('baseURL=http://127.0.0.1:11434'), 'startup log uses configured base url');
assert(homeLog.includes('model=(database)'), 'startup log names the database model path');
assert(!homeLog.includes('model=qwen3'), 'startup log does not take the model from ANTHROPIC_MODEL');
assert(homeLog.includes('credential=ANTHROPIC_AUTH_TOKEN'), 'startup log names the credential in use');
assert(!homeLog.includes('ollama\n'), 'startup log does not print the auth token value');

const secretLog = formatClaudeStartupLog({
  name: 'Engineer',
  env: isolatedEnv(mkdtempSync(path.join(tmpdir(), 'claude-startup-secret-')), {
    ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
    ANTHROPIC_API_KEY: 'secret-claude-key',
    ANTHROPIC_AUTH_TOKEN: 'secret-claude-token',
    ANTHROPIC_MODEL: 'company-model',
  }),
});
assert(secretLog.includes('baseURL=https://api.anthropic.com'), 'written base url is logged');
assert(secretLog.includes('model=(database)'), 'startup log names the database model path');
assert(!secretLog.includes('model=company-model'), 'startup log does not take the model from ANTHROPIC_MODEL');
assert(secretLog.includes('credential=ANTHROPIC_API_KEY'), 'api key is the credential in use');
assert(!secretLog.includes('secret-claude-key'), 'startup log does not print the api key');
assert(!secretLog.includes('secret-claude-token'), 'startup log does not print the auth token');

const loginHome = mkdtempSync(path.join(tmpdir(), 'claude-startup-login-'));
mkdirSync(path.join(loginHome, '.claude'), { recursive: true });
writeFileSync(
  path.join(loginHome, '.claude', '.credentials.json'),
  JSON.stringify({
    claudeAiOauth: { accessToken: 'stored-access', refreshToken: 'stored-refresh' },
  }),
);
const loginLog = formatClaudeStartupLog({
  name: 'Product',
  env: isolatedEnv(loginHome),
});
assert(loginLog.includes('stored login'), 'stored login is named');
assert(!loginLog.includes('127.0.0.1:11434'), 'stored login does not log ollama base url');
assert(!loginLog.includes('model=qwen3'), 'stored login does not log ollama model');
assert(!loginLog.includes('stored-access'), 'startup log does not print stored access token');
assert(!loginLog.includes('stored-refresh'), 'startup log does not print stored refresh token');
assert(loginLog.includes('credential=stored login'), 'stored login is the credential in use');
assert(deskBotName({ CHATAO_BOT_NAME: 'Product' }) === 'Product', 'desk bot name uses env');
assertThrows(() => deskBotName({}), /CHATAO_BOT_NAME/, 'missing bot name fails fast');

const curataoLog = formatClaudeStartupLog({
  name: 'Curatao',
  env: isolatedEnv(mkdtempSync(path.join(tmpdir(), 'claude-startup-curatao-')), {
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:11434',
    ANTHROPIC_AUTH_TOKEN: 'ollama',
    ANTHROPIC_MODEL: 'qwen3',
  }),
});
assert(curataoLog.includes('name=Curatao'), 'curatao startup log names the bot');
assert(!curataoLog.includes('type='), 'curatao startup log omits type');
assert(curataoLog.includes('credential='), 'curatao startup log names credential state');

const sampleArgs = buildClaudeArgs(
  { prompt: 'hello world', resumeSessionId: 'sess-1' },
  {
    outputFormat: 'stream-json',
    verbose: true,
    includePartialMessages: true,
    model: 'qwen3',
    allowedTools: ['Read', 'Bash'],
  },
);
assert(
  formatClaudeCliCommand('/opt/claude', sampleArgs) ===
    '/opt/claude -p "hello world" --output-format stream-json --verbose --include-partial-messages --model qwen3 -r sess-1 --allowedTools Read Bash',
  'printed command includes executable and every argument',
);
assert(
  formatClaudeCliCommand('claude', ['-p', 'say "hi"', '--output-format', 'json']) ===
    'claude -p "say \\"hi\\"" --output-format json',
  'quoted prompt stays one argument in the printed command',
);

function writeFakeClaude(dir: string, body: string): string {
  const bin = path.join(dir, 'fake-claude');
  writeFileSync(bin, `#!/usr/bin/env node\n${body}\n`);
  chmodSync(bin, 0o755);
  return bin;
}

async function collectCliLogs(
  env: NodeJS.ProcessEnv,
  prompt: string,
  model?: string,
): Promise<{ logs: string[]; text: string }> {
  const logs: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(' '));
  };
  try {
    const runner = createClaudeRunner(env);
    let text = '';
    for await (const chunk of runner.run({
      prompt,
      ...(model ? { model } : {}),
    })) {
      if (chunk.done) text = chunk.text;
    }
    return { logs, text };
  } finally {
    console.log = original;
  }
}

const fakeDir = mkdtempSync(path.join(tmpdir(), 'claude-cli-command-'));
const jsonBin = writeFakeClaude(
  fakeDir,
  `process.stdout.write(JSON.stringify({ result: 'json-ok', session_id: 'sess-json' }));`,
);
const jsonEnv = isolatedEnv(fakeDir, {
  CLAUDE_BIN: jsonBin,
  CLAUDE_WORKDIR: fakeDir,
  CLAUDE_TIMEOUT_MS: '5000',
  ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
  ANTHROPIC_API_KEY: 'sk-secret-must-not-appear',
  ANTHROPIC_AUTH_TOKEN: 'token-secret-must-not-appear',
  ANTHROPIC_MODEL: 'qwen3',
  CLAUDE_CODE_OAUTH_TOKEN: 'oauth-secret-must-not-appear',
});
let emptyModelFailed = false;
try {
  await collectCliLogs(jsonEnv, 'hello world');
} catch (err) {
  emptyModelFailed = /database Model is empty/.test(err instanceof Error ? err.message : String(err));
}
assert(emptyModelFailed, 'empty database model fails clearly');

const jsonRun = await collectCliLogs(jsonEnv, 'hello world', 'qwen3');
assert(jsonRun.text === 'json-ok', 'json spawn still returns the fake CLI result');
assert(jsonRun.logs.length === 1, 'json spawn prints one command line');
assert(
  jsonRun.logs[0] === `[claude-bot] cli ${jsonBin} -p "hello world" --output-format json --model qwen3`,
  'json spawn prints the full command line',
);
assert(jsonRun.logs[0]!.includes('--model qwen3'), 'database model is passed as --model');
assert(!jsonRun.logs[0]!.includes('sk-secret-must-not-appear'), 'json command log omits the api key');
assert(!jsonRun.logs[0]!.includes('token-secret-must-not-appear'), 'json command log omits the auth token');
assert(!jsonRun.logs[0]!.includes('oauth-secret-must-not-appear'), 'json command log omits the oauth token');

const streamBin = writeFakeClaude(
  fakeDir,
  `process.stdout.write(JSON.stringify({ type: 'result', result: 'stream-ok', session_id: 'sess-stream' }) + '\\n');`,
);
const streamEnv = {
  ...jsonEnv,
  CLAUDE_BIN: streamBin,
  CLAUDE_STREAM: '1',
};
let emptyStreamFailed = false;
try {
  await collectCliLogs(streamEnv, 'resume please');
} catch (err) {
  emptyStreamFailed = /database Model is empty/.test(err instanceof Error ? err.message : String(err));
}
assert(emptyStreamFailed, 'empty database model fails clearly on a stream turn');

const streamRun = await collectCliLogs(streamEnv, 'resume please', 'qwen3');
assert(streamRun.text === 'stream-ok', 'stream spawn still returns the fake CLI result');
assert(streamRun.logs.length === 1, 'stream spawn prints one command line');
assert(
  streamRun.logs[0] ===
    `[claude-bot] cli ${streamBin} -p "resume please" --output-format stream-json --verbose --include-partial-messages --model qwen3`,
  'stream spawn prints the full command line',
);
assert(streamRun.logs[0]!.includes('--model qwen3'), 'stream turn passes the database model');
assert(!streamRun.logs[0]!.includes('sk-secret-must-not-appear'), 'stream command log omits the api key');

const modeledRun = await collectCliLogs(streamEnv, 'use db model', 'qwen3');
assert(modeledRun.text === 'stream-ok', 'modeled stream spawn still returns the fake CLI result');
assert(
  modeledRun.logs[0] ===
    `[claude-bot] cli ${streamBin} -p "use db model" --output-format stream-json --verbose --include-partial-messages --model qwen3`,
  'database model is logged as --model',
);

const mockLogs: string[] = [];
const originalLog = console.log;
console.log = (...args: unknown[]) => {
  mockLogs.push(args.map(String).join(' '));
};
try {
  const mockRunner = createClaudeRunner(
    isolatedEnv(fakeDir, {
      CLAUDE_BIN: 'claude',
      CLAUDE_WORKDIR: fakeDir,
      CLAUDE_TIMEOUT_MS: '5000',
      CLAUDE_MOCK: '1',
    }),
  );
  let mockEmptyFailed = false;
  try {
    for await (const chunk of mockRunner.run({ prompt: 'mock turn' })) {
      if (chunk.done) break;
    }
  } catch (err) {
    mockEmptyFailed = /database Model is empty/.test(err instanceof Error ? err.message : String(err));
  }
  assert(mockEmptyFailed, 'mock turn with empty database model fails clearly');
  for await (const chunk of mockRunner.run({ prompt: 'mock turn', model: 'qwen3' })) {
    if (chunk.done) break;
  }
} finally {
  console.log = originalLog;
}
assert(
  !mockLogs.some((line) => line.startsWith('[claude-bot] cli ')),
  'mock run does not print a CLI command line',
);

console.log(JSON.stringify({ ok: true }, null, 2));
