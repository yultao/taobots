/**
 * Offline asserts for Claude home defaults and stored-login preservation.
 * Run: npx tsx claude-bot/scripts/test-cli-env.ts
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  applyClaudeHomeDefaults,
  buildClaudeChildEnv,
  DEFAULT_CLAUDE_OLLAMA_AUTH_TOKEN,
  DEFAULT_CLAUDE_OLLAMA_BASE_URL,
  DEFAULT_CLAUDE_OLLAMA_MODEL,
  deskBotName,
  formatClaudeStartupLog,
  hasClaudeStoredLogin,
  resolveClaudeModel,
} from '../src/cli.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

function isolatedEnv(home: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    HOME: home,
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    PATH: process.env.PATH,
    ...extra,
  };
}

const home = mkdtempSync(path.join(tmpdir(), 'claude-home-defaults-'));
const configDir = path.join(home, '.claude');
mkdirSync(configDir, { recursive: true });

const unset = isolatedEnv(home);
assert(!hasClaudeStoredLogin(unset), 'fresh home has no stored login');

const defaults = applyClaudeHomeDefaults(unset);
assert(defaults.ANTHROPIC_BASE_URL === DEFAULT_CLAUDE_OLLAMA_BASE_URL, 'default base url');
assert(defaults.ANTHROPIC_AUTH_TOKEN === DEFAULT_CLAUDE_OLLAMA_AUTH_TOKEN, 'default auth token');
assert(defaults.ANTHROPIC_API_KEY === '', 'default api key empty');
assert(defaults.ANTHROPIC_MODEL === DEFAULT_CLAUDE_OLLAMA_MODEL, 'default model');
assert(resolveClaudeModel(unset) === undefined, 'unconfigured model resolves undefined, reported as default');
assert(resolveClaudeModel(isolatedEnv(home, { ANTHROPIC_MODEL: 'group-model' })) === 'group-model', 'group model resolves');
assert(resolveClaudeModel(isolatedEnv(home, { ANTHROPIC_MODEL: 'group-model', CHATAO_BOT_MODEL: 'bot-model' })) === 'bot-model', 'per-bot model wins over group');
assert(buildClaudeChildEnv(isolatedEnv(home, { ANTHROPIC_MODEL: 'group-model', CHATAO_BOT_MODEL: 'bot-model' })).ANTHROPIC_MODEL === 'bot-model', 'child env carries per-bot model');

const child = buildClaudeChildEnv(unset);
assert(child.ANTHROPIC_BASE_URL === 'http://127.0.0.1:11434', 'child default base url');
assert(child.ANTHROPIC_AUTH_TOKEN === 'ollama', 'child default auth token');
assert(child.ANTHROPIC_API_KEY === '', 'child default api key empty');
assert(child.ANTHROPIC_MODEL === 'qwen3', 'child default model');

const overridden = applyClaudeHomeDefaults(
  isolatedEnv(home, {
    ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
    ANTHROPIC_API_KEY: 'written-key',
    ANTHROPIC_AUTH_TOKEN: 'written-token',
    ANTHROPIC_MODEL: 'written-model',
  }),
);
assert(overridden.ANTHROPIC_BASE_URL === 'https://api.anthropic.com', 'written base url wins');
assert(overridden.ANTHROPIC_API_KEY === 'written-key', 'written api key wins');
assert(overridden.ANTHROPIC_AUTH_TOKEN === 'written-token', 'written auth token wins');
assert(overridden.ANTHROPIC_MODEL === 'written-model', 'written model wins');

const writtenEmpty = applyClaudeHomeDefaults(
  isolatedEnv(home, { ANTHROPIC_MODEL: '', ANTHROPIC_AUTH_TOKEN: '' }),
);
assert(writtenEmpty.ANTHROPIC_MODEL === '', 'written empty model wins');
assert(writtenEmpty.ANTHROPIC_AUTH_TOKEN === '', 'written empty auth token wins');
assert(writtenEmpty.ANTHROPIC_BASE_URL === DEFAULT_CLAUDE_OLLAMA_BASE_URL, 'unset base url still defaults');

writeFileSync(
  path.join(configDir, '.credentials.json'),
  JSON.stringify({
    claudeAiOauth: { accessToken: 'stored-access', refreshToken: 'stored-refresh' },
  }),
);
const loggedIn = isolatedEnv(home);
assert(hasClaudeStoredLogin(loggedIn), 'credentials file counts as stored login');
const preserved = applyClaudeHomeDefaults(loggedIn);
assert(preserved.ANTHROPIC_BASE_URL === undefined, 'stored login leaves base url unset');
assert(preserved.ANTHROPIC_AUTH_TOKEN === undefined, 'stored login leaves auth token unset');
assert(preserved.ANTHROPIC_API_KEY === undefined, 'stored login leaves api key unset');
assert(preserved.ANTHROPIC_MODEL === undefined, 'stored login leaves model unset');
assert(resolveClaudeModel(loggedIn) === undefined, 'stored login does not force qwen3');

const loginOverride = applyClaudeHomeDefaults(
  isolatedEnv(home, { ANTHROPIC_MODEL: 'company-model' }),
);
assert(loginOverride.ANTHROPIC_MODEL === 'company-model', 'written model wins over stored login');
assert(loginOverride.ANTHROPIC_AUTH_TOKEN === undefined, 'stored login still skips ollama token');

writeFileSync(path.join(configDir, '.credentials.json'), '{}\n');
writeFileSync(
  path.join(configDir, '.claude.json'),
  JSON.stringify({ oauthAccount: { accountUuid: 'acct-1', emailAddress: 'dev@example.com' } }),
);
assert(hasClaudeStoredLogin(isolatedEnv(home)), 'oauthAccount counts as stored login');

const homeLog = formatClaudeStartupLog({
  name: 'Product',
  env: isolatedEnv(mkdtempSync(path.join(tmpdir(), 'claude-startup-home-'))),
});
assert(homeLog.includes('name=Product'), 'startup log names the bot');
assert(!homeLog.includes('type='), 'startup log omits type');
assert(!homeLog.includes('runtime='), 'startup log omits runtime');
assert(homeLog.includes(`baseURL=${DEFAULT_CLAUDE_OLLAMA_BASE_URL}`), 'startup log uses default base url');
assert(homeLog.includes('model=default'), 'startup log reports default, not fake qwen3');
assert(homeLog.includes('credential=ANTHROPIC_AUTH_TOKEN'), 'startup log names the credential in use');
assert(!homeLog.includes(DEFAULT_CLAUDE_OLLAMA_AUTH_TOKEN), 'startup log does not print the auth token value');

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
assert(!loginLog.includes(DEFAULT_CLAUDE_OLLAMA_BASE_URL), 'stored login does not log ollama base url');
assert(!loginLog.includes(`model=${DEFAULT_CLAUDE_OLLAMA_MODEL}`), 'stored login does not log ollama model');
assert(!loginLog.includes('stored-access'), 'startup log does not print stored access token');
assert(!loginLog.includes('stored-refresh'), 'startup log does not print stored refresh token');
assert(loginLog.includes('credential=stored login'), 'stored login is the credential in use');
assert(deskBotName('claude-bot', { CHATAO_BOT_NAME: 'Product' }) === 'Product', 'desk bot name uses env');
assert(deskBotName('claude-bot', {}) === 'claude-bot', 'desk bot name falls back');

const curataoLog = formatClaudeStartupLog({
  name: 'Curatao',
  env: isolatedEnv(mkdtempSync(path.join(tmpdir(), 'claude-startup-curatao-'))),
});
assert(curataoLog.includes('name=Curatao'), 'curatao startup log names the bot');
assert(!curataoLog.includes('type='), 'curatao startup log omits type');
assert(curataoLog.includes('credential='), 'curatao startup log names credential state');

console.log(JSON.stringify({ ok: true, checks: 52 }, null, 2));
