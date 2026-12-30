/**
 * Required config, no defaults: missing OPENAI_BASE_URL / OPENAI_MODEL /
 * OPENAI_API_KEY fails fast naming the variables. Mock only when
 * OPENAI_MOCK is set explicitly; a missing key never mocks.
 * Run: npm test -w @taobots/openai-bot
 */
import assert from 'node:assert/strict';
import {
  createOpenAiStreamer,
  deskBotName,
  formatOpenAiStartupLog,
  resolveOpenAiConfig,
} from '../src/stream.js';

function modeOf(env: NodeJS.ProcessEnv): { mode: 'live' | 'mock'; model: string } {
  const { mode, model } = createOpenAiStreamer(env);
  return { mode, model };
}

const FULL = {
  OPENAI_BASE_URL: 'http://127.0.0.1:11434/v1',
  OPENAI_MODEL: 'qwen3',
  OPENAI_API_KEY: 'ollama',
};

// Missing config fails fast, naming every missing variable.
assert.throws(
  () => resolveOpenAiConfig({}),
  /missing required env: OPENAI_BASE_URL, OPENAI_MODEL, OPENAI_API_KEY/,
);
assert.throws(
  () => resolveOpenAiConfig({ OPENAI_BASE_URL: FULL.OPENAI_BASE_URL }),
  /missing required env: OPENAI_MODEL, OPENAI_API_KEY/,
);
assert.throws(() => modeOf({}), /OPENAI_BASE_URL/);

const cfg = resolveOpenAiConfig(FULL);
assert.equal(cfg.baseURL, FULL.OPENAI_BASE_URL);
assert.equal(cfg.model, 'qwen3');
assert.equal(cfg.apiKey, 'ollama');
assert.equal(cfg.forceMock, false);
// Per-bot catalog model wins over the group model.
assert.equal(
  resolveOpenAiConfig({ ...FULL, OPENAI_MODEL: 'group', CHATAO_BOT_MODEL: 'bot' }).model,
  'bot',
);
// Per-bot model alone satisfies the model requirement.
assert.equal(
  resolveOpenAiConfig({
    OPENAI_BASE_URL: FULL.OPENAI_BASE_URL,
    OPENAI_API_KEY: 'k',
    CHATAO_BOT_MODEL: 'bot',
  }).model,
  'bot',
);

assert.deepEqual(modeOf(FULL), { mode: 'live', model: 'qwen3' });

// Mock is explicit only, and needs no endpoint config.
assert.deepEqual(modeOf({ OPENAI_MOCK: '1' }), { mode: 'mock', model: 'mock' });
assert.deepEqual(modeOf({ OPENAI_MOCK: 'true' }), { mode: 'mock', model: 'mock' });
assert.deepEqual(modeOf({ ...FULL, OPENAI_MOCK: '1' }), { mode: 'mock', model: 'mock' });

const company = modeOf({
  OPENAI_BASE_URL: 'https://company.example/v1',
  OPENAI_API_KEY: 'company-key',
  OPENAI_MODEL: 'company-model',
});
assert.deepEqual(company, { mode: 'live', model: 'company-model' });

const homeLog = formatOpenAiStartupLog({ name: 'Grammar', env: FULL });
assert.equal(
  homeLog,
  'name=Grammar baseURL=http://127.0.0.1:11434/v1 model=qwen3 credential=OPENAI_API_KEY',
);
assert.throws(() => formatOpenAiStartupLog({ name: 'Grammar', env: {} }), /OPENAI_BASE_URL/);

const secretLog = formatOpenAiStartupLog({
  name: 'Baotao',
  env: {
    OPENAI_BASE_URL: 'http://127.0.0.1:8325/v1',
    OPENAI_API_KEY: 'secret-openai-key',
    OPENAI_MODEL: 'projects',
  },
});
assert.match(secretLog, /name=Baotao/);
assert.match(secretLog, /baseURL=http:\/\/127\.0\.0\.1:8325\/v1/);
assert.match(secretLog, /model=projects/);
assert.doesNotMatch(secretLog, /type=/);
assert.doesNotMatch(secretLog, /runtime=/);
assert.match(secretLog, /credential=OPENAI_API_KEY/);
assert.equal(secretLog.includes('secret-openai-key'), false);
assert.equal(deskBotName({ CHATAO_BOT_NAME: 'Grammar' }), 'Grammar');
assert.throws(() => deskBotName({}), /CHATAO_BOT_NAME/);

console.log('openai-bot config: ok');
