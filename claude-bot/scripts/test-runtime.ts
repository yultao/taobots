/**
 * Register identity reports type and base URL. Model stays empty until
 * the database Model is known. Secrets stay out.
 * Run: npx tsx claude-bot/scripts/test-runtime.ts
 */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runtime } from '../src/claude.js';

const workdir = mkdtempSync(path.join(tmpdir(), 'claude-runtime-'));
process.env.CLAUDE_BIN = 'claude';
process.env.CLAUDE_WORKDIR = workdir;
process.env.CLAUDE_TIMEOUT_MS = '5000';
process.env.CLAUDE_MOCK = '1';
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:11434';
process.env.ANTHROPIC_AUTH_TOKEN = 'ollama';

const reported = runtime();
assert.equal(reported.implementation, 'claude-bot');
assert.equal(reported.baseUrl, 'http://127.0.0.1:11434');
assert.equal(reported.model, undefined);
assert.equal(reported.provider, undefined);
assert.equal(JSON.stringify(reported).includes('ollama'), false);

delete process.env.ANTHROPIC_BASE_URL;
// runtime() reads env on each call for base URL; runner stays cached.
const emptyUrl = runtime();
assert.equal(emptyUrl.implementation, 'claude-bot');
assert.equal(emptyUrl.baseUrl, undefined);

console.log('claude-bot runtime: ok');
