import assert from 'node:assert/strict';
// @ts-expect-error plain .mjs scheduler, no types
import { parseDigestTime, nextDigestRun } from './digestao-schedule.mjs';

assert.deepEqual(parseDigestTime('21:00'), { hour: 21, minute: 0 });
assert.deepEqual(parseDigestTime('9:05'), { hour: 9, minute: 5 });
assert.equal(parseDigestTime('24:00'), null);
assert.equal(parseDigestTime('9pm'), null);
assert.equal(parseDigestTime(''), null);

const t = { hour: 21, minute: 0 };
// Before the time: today.
assert.equal(
  nextDigestRun(new Date(2026, 11, 27, 17, 0), t).getTime(),
  new Date(2026, 11, 27, 21, 0).getTime(),
);
// After the time: tomorrow, no catch-up.
assert.equal(
  nextDigestRun(new Date(2026, 11, 27, 22, 30), t).getTime(),
  new Date(2026, 11, 28, 21, 0).getTime(),
);
// Exactly at the time: tomorrow (strictly after).
assert.equal(
  nextDigestRun(new Date(2026, 11, 27, 21, 0), t).getTime(),
  new Date(2026, 11, 28, 21, 0).getTime(),
);
console.log('digestao-schedule ok');
