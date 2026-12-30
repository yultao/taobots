/**
 * Offline asserts for required Claude config (no defaults) and
 * stored-login preservation.
 * Run: npx tsx claude-bot/scripts/test-cli-env.ts
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  buildClaudeChildEnv,
  deskBotName,
  formatClaudeStartupLog,
  hasClaudeStoredLogin,
  requireClaudeConfig,
  resolveClaudeModel,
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
  'CHATAO_BOT_MODEL',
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
  /ANTHROPIC_BASE_URL, ANTHROPIC_MODEL, ANTHROPIC_AUTH_TOKEN or ANTHROPIC_API_KEY/,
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
assert(resolveClaudeModel(unset) === undefined, 'unconfigured model resolves undefined');
assert(
  resolveClaudeModel(isolatedEnv(home, { ANTHROPIC_MODEL: 'group-model' })) ===
    'group-model',
  'group model resolves',
);
assert(
  resolveClaudeModel(
    isolatedEnv(home, { ANTHROPIC_MODEL: 'group-model', CHATAO_BOT_MODEL: 'bot-model' }),
  ) === 'bot-model',
  'per-bot model wins over group',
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
assert(child.ANTHROPIC_MODEL === 'qwen3', 'child model as configured');
assert(
  buildClaudeChildEnv(
    isolatedEnv(home, {
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:11434',
      ANTHROPIC_AUTH_TOKEN: 'ollama',
      ANTHROPIC_MODEL: 'group-model',
      CHATAO_BOT_MODEL: 'bot-model',
    }),
  ).ANTHROPIC_MODEL === 'bot-model',
  'child env carries per-bot model',
);

// Written empty values are missing config, not a silent default.
assertThrows(
  () =>
    requireClaudeConfig(
      isolatedEnv(home, {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:11434',
        ANTHROPIC_MODEL: '',
        ANTHROPIC_AUTH_TOKEN: '',
      }),
    ),
  /ANTHROPIC_MODEL, ANTHROPIC_AUTH_TOKEN or ANTHROPIC_API_KEY/,
  'written empty model/token fail fast',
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
assert(resolveClaudeModel(loggedIn) === undefined, 'stored login does not force a model');
const loginOverride = buildClaudeChildEnv(
  isolatedEnv(home, { ANTHROPIC_MODEL: 'company-model' }),
);
assert(loginOverride.ANTHROPIC_MODEL === 'company-model', 'written model wins over stored login');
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
assert(homeLog.includes('model=qwen3'), 'startup log uses configured model');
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
assert(secretLog.includes('model=company-model'), 'written model is logged');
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

console.log(JSON.stringify({ ok: true }, null, 2));
