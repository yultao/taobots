/**
 * Inbound turn attachments for the Claude runtime.
 *
 * `turn.attachments` is metadata only; Claude Code reads files with
 * its Read tool, so the bytes have to land on disk first. Each
 * attachment on the waking message is downloaded (bot Bearer +
 * room membership, via `turn.downloadAttachment`) into
 * `<workdir>/attachments/` under its original filename, and the
 * prompt names the local paths in filename order — Minutes Reader
 * converts Watcher's screenshots exactly that way.
 *
 * A download that fails does not fail the turn: the prompt lists
 * the filename and the error so the bot can say plainly what it
 * could not read instead of inventing a transcript.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AttachmentRef, BotTurn } from '@chatao/sdk';

export interface MaterializedAttachment {
  attachment: AttachmentRef;
  /** Absolute local path under `<workdir>/attachments/`. */
  filePath: string;
}

export interface FailedAttachment {
  attachment: AttachmentRef;
  error: string;
}

export interface MaterializedTurnAttachments {
  /** Downloaded files, filename order. */
  files: MaterializedAttachment[];
  /** Attachments whose download/write failed, filename order. */
  failures: FailedAttachment[];
}

/** Filename order, matching Watcher's batch order; id breaks ties. */
function byFilename(a: AttachmentRef, b: AttachmentRef): number {
  return a.filename.localeCompare(b.filename) || a.id.localeCompare(b.id);
}

/**
 * On-disk name for an attachment: the original filename, flattened
 * to a basename (never a path), with control characters removed.
 * A name already used in this batch gets `-2`, `-3`, … before the
 * extension so two same-named screenshots never overwrite each
 * other; a later turn reusing the name overwrites with fresh bytes.
 */
export function localAttachmentName(
  filename: string,
  used: ReadonlySet<string>,
): string {
  let name = path
    .basename(filename.replace(/\\/g, '/'))
    .replace(/[\u0000-\u001f\u007f]/g, '_')
    .trim();
  if (!name || name === '.' || name === '..') name = 'file';
  if (!used.has(name)) return name;
  const ext = path.extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  for (let n = 2; ; n += 1) {
    const candidate = `${stem}-${n}${ext}`;
    if (!used.has(candidate)) return candidate;
  }
}

/**
 * Download every attachment on the waking message into
 * `<workdir>/attachments/`, in filename order. `download` is
 * injectable for tests; it defaults to the turn-bound SDK helper.
 */
export async function materializeTurnAttachments(
  turn: Pick<BotTurn, 'attachments' | 'downloadAttachment'>,
  workdir: string,
  download: BotTurn['downloadAttachment'] = turn.downloadAttachment,
): Promise<MaterializedTurnAttachments> {
  const files: MaterializedAttachment[] = [];
  const failures: FailedAttachment[] = [];
  const attachments = [...turn.attachments].sort(byFilename);
  if (!attachments.length) return { files, failures };

  const dir = path.join(workdir, 'attachments');
  const used = new Set<string>();
  for (const attachment of attachments) {
    try {
      const { data } = await download(attachment);
      await mkdir(dir, { recursive: true });
      const name = localAttachmentName(attachment.filename, used);
      used.add(name);
      const filePath = path.join(dir, name);
      await writeFile(filePath, data);
      files.push({ attachment, filePath });
    } catch (err) {
      failures.push({
        attachment,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { files, failures };
}

/**
 * Prompt context naming the downloaded files for Claude's Read
 * tool, in filename order. Empty string when the waking message
 * carried no attachments. The paths are for reading only: a media
 * path line in the reply would be re-uploaded and re-attached by
 * the runtime, so the prompt says never to post them.
 */
export function attachmentPromptContext(
  materialized: MaterializedTurnAttachments,
): string {
  const { files, failures } = materialized;
  if (!files.length && !failures.length) return '';
  const lines: string[] = [];
  if (files.length) {
    lines.push(
      'Attachments on the message that woke you were downloaded to this bot\'s workdir. ' +
        'Read each of these local files with your Read tool, in this filename order, before answering:',
      ...files.map(
        ({ attachment, filePath }) =>
          `- ${filePath} (${attachment.filename}, ${attachment.mimeType}, ${attachment.sizeBytes} bytes)`,
      ),
      'These paths are for your Read tool only. Never put one of these paths in your reply, ' +
        'on its own line or otherwise: the screenshots already arrived as attachments once, ' +
        'and a path in your reply would attach them again.',
    );
  }
  if (failures.length) {
    lines.push(
      'These attachments on the message that woke you could not be downloaded, so you cannot read them. ' +
        'Say so plainly for each instead of guessing at their contents:',
      ...failures.map(
        ({ attachment, error }) => `- ${attachment.filename}: ${error}`,
      ),
    );
  }
  return lines.join('\n');
}
