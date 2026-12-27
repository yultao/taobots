/**
 * Mock only when OPENAI_MOCK is set. A missing key does not mock local Ollama
 * or silently mock a company URL.
 * Run: npm test -w @taobots/openai-bot
 */
import assert from 'node:assert/strict';
import {
  DEFAULT_OPENAI_BASE_URL,
  DEFAULT_OPENAI_MODEL,
  createOpenAiStreamer,
  deskBotName,
  formatOpenAiStartupLog,
  isLocalDefaultOpenAiBaseUrl,
  resolveOpenAiConfig,
} from '../src/stream.js';

function modeOf(env: NodeJS.ProcessEnv): { mode: 'live' | 'mock'; model: string } {
  const { mode, model } = createOpenAiStreamer(env);
  return { mode, model };
}

assert.equal(isLocalDefaultOpenAiBaseUrl(DEFAULT_OPENAI_BASE_URL), true);
assert.equal(isLocalDefaultOpenAiBaseUrl(`${DEFAULT_OPENAI_BASE_URL}/`), true);
assert.equal(isLocalDefaultOpenAiBaseUrl('https://company.example/v1'), false);

const unset = resolveOpenAiConfig({});
assert.equal(unset.baseURL, DEFAULT_OPENAI_BASE_URL);
assert.equal(unset.model, DEFAULT_OPENAI_MODEL);
assert.equal(unset.apiKey, undefined);
assert.equal(unset.forceMock, false);
assert.equal(resolveOpenAiConfig({ OPENAI_MODEL: 'group', CHATAO_BOT_MODEL: 'bot' }).model, 'bot');

assert.deepEqual(modeOf({}), { mode: 'live', model: DEFAULT_OPENAI_MODEL });
assert.deepEqual(modeOf({ OPENAI_API_KEY: '' }), {
  mode: 'live',
  model: DEFAULT_OPENAI_MODEL,
});
assert.deepEqual(modeOf({ OPENAI_BASE_URL: DEFAULT_OPENAI_BASE_URL }), {
  mode: 'live',
  model: DEFAULT_OPENAI_MODEL,
});
assert.deepEqual(
  modeOf({ OPENAI_BASE_URL: DEFAULT_OPENAI_BASE_URL, OPENAI_API_KEY: '  ' }),
  { mode: 'live', model: DEFAULT_OPENAI_MODEL },
);

assert.deepEqual(modeOf({ OPENAI_MOCK: '1' }), { mode: 'mock', model: 'mock' });
assert.deepEqual(modeOf({ OPENAI_MOCK: 'true' }), { mode: 'mock', model: 'mock' });
assert.deepEqual(
  modeOf({
    OPENAI_MOCK: '1',
    OPENAI_BASE_URL: DEFAULT_OPENAI_BASE_URL,
    OPENAI_API_KEY: 'ollama',
  }),
  { mode: 'mock', model: 'mock' },
);

const company = modeOf({
  OPENAI_BASE_URL: 'https://company.example/v1',
  OPENAI_API_KEY: '',
});
assert.equal(company.mode, 'live');
assert.equal(company.model, DEFAULT_OPENAI_MODEL);

const homeLog = formatOpenAiStartupLog({ name: 'Grammar', env: {} });
assert.equal(
  homeLog,
  `name=Grammar baseURL=${DEFAULT_OPENAI_BASE_URL} model=${DEFAULT_OPENAI_MODEL} credential=none`,
);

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
assert.equal(deskBotName('openai-bot', { CHATAO_BOT_NAME: 'Grammar' }), 'Grammar');
assert.equal(deskBotName('openai-bot', {}), 'openai-bot');

assert.deepEqual(
  modeOf({
    OPENAI_BASE_URL: 'https://company.example/v1',
    OPENAI_API_KEY: 'company-key',
    OPENAI_MODEL: 'company-model',
  }),
  { mode: 'live', model: 'company-model' },
);

console.log('openai-bot config: ok');
