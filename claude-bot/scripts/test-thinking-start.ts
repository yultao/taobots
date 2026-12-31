/**
 * Thinking start line shows the database model when set, including
 * on resume. Empty model omits the name and never says `default`.
 * Run: npx tsx claude-bot/scripts/test-thinking-start.ts
 */
import { thinkingStartSummary } from '../src/claude.js';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

assert(
  thinkingStartSummary({
    resumed: false,
    mode: 'live',
    stream: true,
    model: 'qwen3',
  }) === 'Thinking… (live, stream, qwen3)',
  'new turn includes the database model',
);

assert(
  thinkingStartSummary({
    resumed: true,
    mode: 'live',
    stream: true,
    model: 'qwen3',
  }) === 'Thinking… (resuming live, stream, qwen3)',
  'resume includes the database model',
);

assert(
  thinkingStartSummary({
    resumed: false,
    mode: 'live',
    stream: true,
  }) === 'Thinking… (live, stream)',
  'empty model omits the name on a new turn',
);

assert(
  thinkingStartSummary({
    resumed: true,
    mode: 'live',
    stream: true,
    model: '   ',
  }) === 'Thinking… (resuming live, stream)',
  'blank model omits the name on resume',
);

for (const line of [
  thinkingStartSummary({ resumed: false, mode: 'live', stream: true }),
  thinkingStartSummary({ resumed: true, mode: 'mock', stream: false }),
  thinkingStartSummary({
    resumed: true,
    mode: 'live',
    stream: true,
    model: 'qwen3',
  }),
]) {
  assert(!/\bdefault\b/.test(line), `thinking line must not say default: ${line}`);
}

console.log('test-thinking-start: ok');
