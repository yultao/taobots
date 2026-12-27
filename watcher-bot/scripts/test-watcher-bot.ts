/**
 * Watcher bot tests: baseline on first run, 1s quiet-period
 * batching in filename order, one hint post per batch (count +
 * filenames + uploaded attachmentIds + structured @Reader; no
 * absolute paths in the text), ledger dedupe across restart,
 * upload/post failure stays pending and retries, screenshot-dir
 * resolution. Fake uploader and poster.
 * Run: npm test -w @chatao/watcher-bot
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
process.env.CHATAO_READER_ID = 'bot_live_reader';
import { resolveScreenshotDir } from '../src/screenshot-dir.js';
import { Watcher } from '../src/watcher.js';

const watcherIndex = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/index.ts'),
  'utf8',
);
assert.match(watcherIndex, /\[watcher-bot\] name=\$\{botName\}/);
assert.doesNotMatch(watcherIndex, /type=Watcher/);
assert.match(watcherIndex, /CHATAO_BOT_NAME/);

const dir = mkdtempSync(path.join(tmpdir(), 'chatao-watcher-'));
const shots = path.join(dir, 'shots');
const workdir = path.join(dir, 'taobot_watcher');
mkdirSync(shots, { recursive: true });
mkdirSync(workdir, { recursive: true });

let now = Date.now();
const old = new Date(now - 120_000);
function shot(name: string, content: string): void {
  const p = path.join(shots, name);
  writeFileSync(p, content);
  utimesSync(p, old, old);
}

const posted: { text: string; attachmentIds: string[] }[] = [];
const uploaded: string[] = [];
let postFails = false;
let uploadFails = false;

function makeWatcher(): Watcher {
  return new Watcher({
    screenshotDir: shots,
    workdir,
    now: () => now,
    log: () => {},
    upload: async (file) => {
      if (uploadFails) throw new Error('upload offline');
      uploaded.push(file.name);
      return `att_${file.name}`;
    },
    post: async (text, attachmentIds) => {
      if (postFails) throw new Error('room offline');
      posted.push({ text, attachmentIds });
    },
  });
}

// First run: existing screenshots baselined, not posted.
shot('a.png', 'AAA');
shot('ignore.txt', 'not an image');
let watcher = makeWatcher();
assert.equal(await watcher.scanOnce(), 'baselined');
assert.equal(posted.length, 0);
assert.equal(watcher.pendingCount(), 0);

// New screenshots: wait out the 1s quiet period, then each file
// uploads and ONE hint posts in filename order: filenames +
// attachmentIds + @Reader, no absolute paths. No transcript, no
// handoff to the five.
shot('c.jpg', 'CCC');
shot('b.png', 'BBB');
assert.equal(await watcher.scanOnce(), 'waiting');
now += 500;
assert.equal(await watcher.scanOnce(), 'waiting');
now += 1_000;
assert.equal(await watcher.scanOnce(), 'posted');
assert.equal(posted.length, 1);
assert.deepEqual(uploaded, ['b.png', 'c.jpg']);
assert.deepEqual(posted[0]!.attachmentIds, ['att_b.png', 'att_c.jpg']);
assert.match(
  posted[0]!.text,
  /Watcher: 2 new screenshot\(s\) attached: `b\.png`, `c\.jpg`/,
);
assert.ok(
  !posted[0]!.text.includes(shots),
  'no absolute paths in the hint text',
);
assert.match(posted[0]!.text, /@Reader \(id=bot_live_reader kind=bot\)/);
assert.doesNotMatch(posted[0]!.text, /@Interpreter|@Tracker|@Inquirer|@Translator/);
assert.equal(watcher.pendingCount(), 0);

// Restart: ledger dedupes, nothing reposted.
watcher = makeWatcher();
now += 60_000;
assert.equal(await watcher.scanOnce(), 'idle');
assert.equal(posted.length, 1);

// Post failure: stays pending, nothing marked; retry posts once.
postFails = true;
shot('d.webp', 'DDD');
assert.equal(await watcher.scanOnce(), 'waiting');
now += 11_000;
assert.equal(await watcher.scanOnce(), 'waiting');
assert.equal(watcher.pendingCount(), 1);
assert.equal(posted.length, 1);
postFails = false;
now += 11_000;
assert.equal(await watcher.scanOnce(), 'posted');
assert.equal(watcher.pendingCount(), 0);
assert.equal(posted.length, 2);
assert.match(posted[1]!.text, /Watcher: 1 new screenshot\(s\) attached[\s\S]*`d\.webp`/);
assert.deepEqual(posted[1]!.attachmentIds, ['att_d.webp']);
assert.match(posted[1]!.text, /@Reader \(id=bot_live_reader kind=bot\)/);

// Upload failure: stays pending, nothing posted; retry uploads + posts.
uploadFails = true;
shot('e.png', 'EEE');
assert.equal(await watcher.scanOnce(), 'waiting');
now += 11_000;
assert.equal(await watcher.scanOnce(), 'waiting');
assert.equal(watcher.pendingCount(), 1);
assert.equal(posted.length, 2);
uploadFails = false;
now += 11_000;
assert.equal(await watcher.scanOnce(), 'posted');
assert.equal(watcher.pendingCount(), 0);
assert.equal(posted.length, 3);
assert.deepEqual(posted[2]!.attachmentIds, ['att_e.png']);

// Screenshot-dir resolution: env > config.json > workdir/screenshots.
const home = path.join(dir, 'home');
mkdirSync(path.join(home, '.chatao'), { recursive: true });
assert.equal(
  resolveScreenshotDir({ env: {}, homeDir: home, workdir }),
  path.join(workdir, 'screenshots'),
);
writeFileSync(
  path.join(home, '.chatao', 'config.json'),
  JSON.stringify({ screenshotDir: '~/Screenshots/meetings' }),
);
assert.equal(
  resolveScreenshotDir({ env: {}, homeDir: home, workdir }),
  path.join(home, 'Screenshots', 'meetings'),
);
assert.equal(
  resolveScreenshotDir({
    env: { CHATAO_SCREENSHOT_DIR: '/tmp/shots' },
    homeDir: home,
    workdir,
  }),
  '/tmp/shots',
);
writeFileSync(
  path.join(home, '.chatao', 'config.json'),
  JSON.stringify({ screenshotDir: 42 }),
);
assert.throws(
  () => resolveScreenshotDir({ env: {}, homeDir: home, workdir }),
  /config\.json.*field "screenshotDir"/,
);

console.log('watcher bot ok');
