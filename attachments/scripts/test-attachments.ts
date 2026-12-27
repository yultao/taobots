/**
 * Attachment tests: upload client against the HTTP contract (fake
 * HTTP server, through the @chatao/sdk helper), reply-media
 * extraction with fake uploader/filesystem —
 * path lines upload + strip, missing files and upload failures
 * keep their line, duplicates upload once, plain text untouched.
 * Also pins the Claude/OpenAI reply wiring (attachReplyMedia with
 * the turn's httpUrl/token/roomId).
 * Run: npm test -w @taobots/attachments
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  attachReplyMedia,
  mediaPathLine,
  mimeTypeFor,
  uploadAttachment,
  type AttachmentRef,
} from '../src/index.js';

// --- upload client contract -------------------------------------------
{
  const calls: {
    method: string;
    url: string;
    headers: Record<string, string | string[] | undefined>;
    body: Buffer;
  }[] = [];
  let failNext = false;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      calls.push({
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks),
      });
      if (failNext) {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'forbidden', message: 'Not a room member' }));
        return;
      }
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          attachment: {
            id: 'att_1',
            filename: 'a b.png',
            mimeType: 'image/png',
            sizeBytes: 3,
            kind: 'image',
          },
        }),
      );
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address == null || typeof address === 'string') throw new Error('no port');
  const httpUrl = `http://127.0.0.1:${address.port}/`;
  try {
    const ref = await uploadAttachment({
      httpUrl,
      botToken: 'tok',
      roomId: 'room 1',
      filename: 'a b.png',
      mimeType: 'image/png',
      data: new Uint8Array([1, 2, 3]),
    });
    assert.equal(ref.id, 'att_1');
    assert.equal(ref.kind, 'image');
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.method, 'POST');
    assert.equal(calls[0]!.url, '/api/rooms/room%201/attachments');
    assert.equal(calls[0]!.headers['authorization'], 'Bearer tok');
    assert.equal(calls[0]!.headers['content-type'], 'image/png');
    assert.equal(calls[0]!.headers['x-filename'], 'a%20b.png');
    assert.deepEqual([...calls[0]!.body], [1, 2, 3]);

    failNext = true;
    await assert.rejects(
      uploadAttachment({
        httpUrl,
        botToken: 'tok',
        roomId: 'r',
        filename: 'a.png',
        mimeType: 'image/png',
        data: new Uint8Array([1]),
      }),
      /Not a room member/,
    );
  } finally {
    server.close();
    await once(server, 'close').catch(() => {});
  }
}

// --- path-line detection ----------------------------------------------
assert.equal(mediaPathLine('/tmp/shot.PNG'), '/tmp/shot.PNG');
assert.equal(mediaPathLine('  `/tmp/flow.webm`  '), '/tmp/flow.webm');
assert.equal(mediaPathLine('/tmp/notes.txt'), undefined);
assert.equal(mediaPathLine('relative/shot.png'), undefined);
assert.equal(mediaPathLine('see /tmp/shot.png for proof'), undefined);
assert.equal(mediaPathLine('/tmp/shot.png and more'), undefined);
assert.equal(mimeTypeFor('a.MOV'), 'video/quicktime');
assert.equal(mimeTypeFor('a.txt'), undefined);

// --- reply extraction with fakes --------------------------------------
const existing = new Set(['/tmp/shot.png', '/tmp/flow.mp4', '/tmp/bad.jpg']);
const uploaded: string[] = [];
let failBad = true;
async function fakeUpload(filePath: string): Promise<AttachmentRef> {
  if (failBad && filePath.endsWith('bad.jpg')) throw new Error('server down');
  uploaded.push(filePath);
  const filename = path.basename(filePath);
  return {
    id: `att_${filename}`,
    filename,
    mimeType: mimeTypeFor(filename) ?? 'application/octet-stream',
    sizeBytes: 1,
    kind: filename.endsWith('.mp4') ? 'video' : 'image',
  };
}
const base = {
  httpUrl: 'http://127.0.0.1:8787',
  botToken: 'tok',
  roomId: 'room1',
  upload: fakeUpload,
  isFile: async (p: string) => existing.has(p),
  log: () => {},
};

// Plain text: untouched string, no uploads.
assert.equal(
  await attachReplyMedia({ ...base, text: 'done, all green' }),
  'done, all green',
);
assert.equal(uploaded.length, 0);

// Path lines upload + strip; missing file and failed upload keep
// their lines; duplicate path uploads once and strips both lines.
const reply = await attachReplyMedia({
  ...base,
  text: [
    'Verdict: pass.',
    '/tmp/shot.png',
    '/tmp/gone.png',
    'Flow recording:',
    '/tmp/flow.mp4',
    '/tmp/shot.png',
    '/tmp/bad.jpg',
    'Inline mention /tmp/shot.png stays.',
  ].join('\n'),
});
assert.deepEqual(reply, {
  text: [
    'Verdict: pass.',
    '/tmp/gone.png',
    'Flow recording:',
    '/tmp/bad.jpg',
    'Inline mention /tmp/shot.png stays.',
  ].join('\n'),
  attachmentIds: ['att_shot.png', 'att_flow.mp4'],
});
assert.deepEqual(uploaded, ['/tmp/shot.png', '/tmp/flow.mp4']);

// Only path lines: body falls back to filenames.
assert.deepEqual(
  await attachReplyMedia({ ...base, text: '/tmp/shot.png' }),
  { text: 'shot.png', attachmentIds: ['att_shot.png'] },
);

// All uploads fail: original text back as a plain string.
failBad = true;
assert.equal(
  await attachReplyMedia({ ...base, text: 'proof:\n/tmp/bad.jpg' }),
  'proof:\n/tmp/bad.jpg',
);

// --- runtime wiring ----------------------------------------------------
const desk = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);
for (const runtimeSrc of ['claude-bot/src/claude.ts', 'openai-bot/src/openai.ts']) {
  const src = readFileSync(path.join(desk, runtimeSrc), 'utf8');
  assert.match(src, /attachReplyMedia\(/, runtimeSrc);
  assert.match(src, /httpUrl: turn\.httpUrl/, runtimeSrc);
  assert.match(src, /botToken: turn\.token/, runtimeSrc);
  assert.match(src, /roomId: turn\.roomId/, runtimeSrc);
}

console.log('attachments ok');
