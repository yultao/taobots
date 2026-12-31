/**
 * Required config, no defaults: missing OPENAI_BASE_URL /
 * OPENAI_API_KEY fails fast naming the variables. The model is the
 * database Model on the turn, not OPENAI_MODEL. Mock only when
 * OPENAI_MOCK is set explicitly; a missing key never mocks.
 * Run: npm test -w @taobots/openai-bot
 */
import assert from 'node:assert/strict';
import { runtime } from '../src/openai.js';
import {
  createOpenAiStreamer,
  deskBotName,
  formatOpenAiStartupLog,
  requireDatabaseModel,
  resolveOpenAiConfig,
} from '../src/stream.js';

function modeOf(
  env: NodeJS.ProcessEnv,
  model?: string,
): { mode: 'live' | 'mock'; model: string } {
  const { mode, model: used } = createOpenAiStreamer(env, model);
  return { mode, model: used };
}

const FULL = {
  OPENAI_BASE_URL: 'http://127.0.0.1:11434/v1',
  OPENAI_API_KEY: 'ollama',
};

// Missing config fails fast, naming every missing variable.
assert.throws(
  () => resolveOpenAiConfig({}),
  /missing required env: OPENAI_BASE_URL, OPENAI_API_KEY/,
);
assert.throws(
  () => resolveOpenAiConfig({ OPENAI_BASE_URL: FULL.OPENAI_BASE_URL }),
  /missing required env: OPENAI_API_KEY/,
);
assert.throws(() => modeOf({}, 'db-model'), /OPENAI_BASE_URL/);

const cfg = resolveOpenAiConfig(FULL);
assert.equal(cfg.baseURL, FULL.OPENAI_BASE_URL);
assert.equal(cfg.apiKey, 'ollama');
assert.equal(cfg.forceMock, false);
assert.equal('model' in cfg, false);

assert.deepEqual(modeOf(FULL, 'db-model'), { mode: 'live', model: 'db-model' });
assert.equal(createOpenAiStreamer(FULL, '  db-model  ').model, 'db-model');
assert.throws(() => createOpenAiStreamer(FULL), /database Model is empty/);
assert.throws(() => createOpenAiStreamer(FULL, ''), /database Model is empty/);
assert.throws(() => createOpenAiStreamer(FULL, '   '), /database Model is empty/);
assert.throws(
  () => createOpenAiStreamer({ ...FULL, OPENAI_MODEL: 'qwen3' }),
  /database Model is empty/,
);
assert.equal(requireDatabaseModel('qwen3'), 'qwen3');

// Mock is explicit only, and needs no endpoint config. Empty Model still fails.
assert.deepEqual(modeOf({ OPENAI_MOCK: '1' }, 'db-model'), { mode: 'mock', model: 'db-model' });
assert.deepEqual(modeOf({ OPENAI_MOCK: 'true' }, 'db-model'), { mode: 'mock', model: 'db-model' });
assert.deepEqual(modeOf({ ...FULL, OPENAI_MOCK: '1' }, 'db-model'), {
  mode: 'mock',
  model: 'db-model',
});
assert.throws(() => modeOf({ OPENAI_MOCK: '1' }), /database Model is empty/);

const company = modeOf(
  {
    OPENAI_BASE_URL: 'https://company.example/v1',
    OPENAI_API_KEY: 'company-key',
    OPENAI_MODEL: 'company-model',
  },
  'office-db-model',
);
assert.deepEqual(company, { mode: 'live', model: 'office-db-model' });

const homeLog = formatOpenAiStartupLog({ name: 'Grammar', env: FULL });
assert.equal(
  homeLog,
  'name=Grammar baseURL=http://127.0.0.1:11434/v1 model=(database) credential=OPENAI_API_KEY',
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
assert.match(secretLog, /model=\(database\)/);
assert.doesNotMatch(secretLog, /model=projects/);
assert.doesNotMatch(secretLog, /type=/);
assert.doesNotMatch(secretLog, /runtime=/);
assert.match(secretLog, /credential=OPENAI_API_KEY/);
assert.equal(secretLog.includes('secret-openai-key'), false);
assert.equal(deskBotName({ CHATAO_BOT_NAME: 'Grammar' }), 'Grammar');
assert.throws(() => deskBotName({}), /CHATAO_BOT_NAME/);

process.env.OPENAI_BASE_URL = FULL.OPENAI_BASE_URL;
process.env.OPENAI_API_KEY = FULL.OPENAI_API_KEY;
process.env.OPENAI_MODEL = 'qwen3';
delete process.env.OPENAI_MOCK;
const reported = runtime();
assert.equal(reported.implementation, 'openai-bot');
assert.equal(reported.baseUrl, FULL.OPENAI_BASE_URL);
assert.equal(reported.model, undefined);
assert.equal(reported.provider, undefined);
assert.equal(JSON.stringify(reported).includes('ollama'), false);
assert.equal(JSON.stringify(reported).includes('qwen3'), false);

console.log('openai-bot config: ok');
