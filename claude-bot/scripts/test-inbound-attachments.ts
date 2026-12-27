/**
 * Inbound attachment materialization with a fake download: bytes
 * land in <workdir>/attachments/ under the original filename, in
 * filename order, duplicates disambiguated, path-y names flattened,
 * a failed download reported instead of failing the turn. Also pins
 * the runtime wiring: Claude materializes, OpenAI is metadata only.
 * Run: npm run test:inbound-attachments -w @taobots/claude-bot
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AttachmentRef } from '@chatao/sdk';
import {
  attachmentPromptContext,
  localAttachmentName,
  materializeTurnAttachments,
} from '../src/inbound-attachments.js';

function ref(id: string, filename: string): AttachmentRef {
  return {
    id,
    filename,
    mimeType: filename.endsWith('.jpg') ? 'image/jpeg' : 'image/png',
    sizeBytes: 3,
    kind: 'image',
  };
}

const workdir = mkdtempSync(path.join(tmpdir(), 'claude-attachments-'));
try {
  const attachments = [
    ref('att_b', 'b.png'),
    ref('att_a1', 'a.png'),
    ref('att_a2', 'a.png'),
    ref('att_c', 'sub/dir/c.jpg'),
    ref('att_d', 'd.png'),
  ];
  const downloadedIds: string[] = [];
  const turn = {
    attachments,
    downloadAttachment: async (attachment: string | AttachmentRef) => {
      const id = typeof attachment === 'string' ? attachment : attachment.id;
      downloadedIds.push(id);
      if (id === 'att_d') throw new Error('forbidden: Not a room member');
      return {
        data: new TextEncoder().encode(`bytes-${id}`),
        mimeType: 'image/png',
        filename: typeof attachment === 'string' ? undefined : attachment.filename,
      };
    },
  };

  const materialized = await materializeTurnAttachments(turn, workdir);

  // Filename order, duplicates kept apart, path flattened to basename.
  assert.deepEqual(
    downloadedIds,
    ['att_a1', 'att_a2', 'att_b', 'att_d', 'att_c'],
    'downloads run in filename order',
  );
  assert.deepEqual(
    materialized.files.map((f) => path.basename(f.filePath)),
    ['a.png', 'a-2.png', 'b.png', 'c.jpg'],
  );
  for (const file of materialized.files) {
    assert.equal(path.dirname(file.filePath), path.join(workdir, 'attachments'));
    assert.equal(
      readFileSync(file.filePath, 'utf8'),
      `bytes-${file.attachment.id}`,
      `${file.filePath} holds its own bytes`,
    );
  }
  assert.deepEqual(
    materialized.failures.map((f) => f.attachment.filename),
    ['d.png'],
  );
  assert.match(materialized.failures[0]!.error, /Not a room member/);

  // Prompt context: local paths in filename order for Read, a
  // no-repost warning, and the failure named plainly.
  const context = attachmentPromptContext(materialized);
  const positions = materialized.files.map((f) => context.indexOf(f.filePath));
  assert.ok(positions.every((pos) => pos >= 0), context);
  assert.deepEqual(positions, [...positions].sort((x, y) => x - y));
  assert.match(context, /Read tool, in this filename order/);
  assert.match(context, /Never put one of these paths in your reply/);
  assert.match(context, /- d\.png: forbidden: Not a room member/);

  // No attachments: nothing downloaded, no dir, empty context.
  const emptyWorkdir = path.join(workdir, 'empty');
  const empty = await materializeTurnAttachments(
    {
      attachments: [],
      downloadAttachment: async () => {
        throw new Error('must not download');
      },
    },
    emptyWorkdir,
  );
  assert.deepEqual(empty, { files: [], failures: [] });
  assert.equal(attachmentPromptContext(empty), '');
  assert.equal(existsSync(path.join(emptyWorkdir, 'attachments')), false);

  // Name flattening.
  assert.equal(localAttachmentName('../../x.png', new Set()), 'x.png');
  assert.equal(localAttachmentName('..\\..\\y.png', new Set()), 'y.png');
  assert.equal(localAttachmentName('..', new Set()), 'file');
  assert.equal(localAttachmentName('', new Set()), 'file');
  assert.equal(
    localAttachmentName('a.png', new Set(['a.png', 'a-2.png'])),
    'a-3.png',
  );

  // Runtime wiring: Claude materializes into its workdir; OpenAI
  // stays metadata only and never downloads.
  const desk = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const claudeSrc = readFileSync(path.join(desk, 'claude-bot/src/claude.ts'), 'utf8');
  assert.match(claudeSrc, /materializeTurnAttachments\(turn, active\.workdir\)/);
  assert.match(claudeSrc, /attachmentPromptContext\(/);
  const openaiSrc = readFileSync(path.join(desk, 'openai-bot/src/openai.ts'), 'utf8');
  assert.match(openaiSrc, /metadata only/);
  assert.doesNotMatch(openaiSrc, /downloadAttachment|materializeTurnAttachments/);
} finally {
  rmSync(workdir, { recursive: true, force: true });
}

console.log('inbound-attachments ok');
