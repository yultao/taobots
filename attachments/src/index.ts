/**
 * Attachment upload + reply-media extraction, shared by the bots
 * that post files into a room (Watcher screenshots, Claude/OpenAI
 * evidence screenshots and videos).
 *
 * The HTTP call itself is the @chatao/sdk `uploadAttachment`
 * helper (raw binary body, bot Bearer token, room membership);
 * this package keeps the desk-shaped wrapper (server base + bot
 * token + roomId + filename + mimeType + data) plus uploadFile
 * and the reply path-line extraction.
 */
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  uploadAttachment as sdkUploadAttachment,
  type AttachmentRef,
  type BotReply as SdkBotReply,
} from '@chatao/sdk';

export type { AttachmentRef };

export interface UploadAttachmentInput {
  /** Server base, e.g. http://127.0.0.1:8787 (trailing slash ok). */
  httpUrl: string;
  botToken: string;
  roomId: string;
  filename: string;
  mimeType: string;
  data: Uint8Array;
}

export async function uploadAttachment(
  input: UploadAttachmentInput,
): Promise<AttachmentRef> {
  return sdkUploadAttachment(input.httpUrl, input.botToken, input.roomId, {
    filename: input.filename,
    mimeType: input.mimeType,
    data: input.data,
  });
}

/** Image/video extensions a reply path line may point at. */
export const MEDIA_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};

export function mimeTypeFor(filename: string): string | undefined {
  return MEDIA_MIME_TYPES[path.extname(filename).toLowerCase()];
}

/** Read a local file and upload it; filename/mime derive from the path. */
export async function uploadFile(input: {
  httpUrl: string;
  botToken: string;
  roomId: string;
  filePath: string;
}): Promise<AttachmentRef> {
  const filename = path.basename(input.filePath);
  const mimeType = mimeTypeFor(filename);
  if (!mimeType) {
    throw new Error(`unsupported attachment type: ${filename}`);
  }
  const data = await readFile(input.filePath);
  return uploadAttachment({
    httpUrl: input.httpUrl,
    botToken: input.botToken,
    roomId: input.roomId,
    filename,
    mimeType,
    data,
  });
}

/**
 * What a bot reply method may return: plain text, or the SDK's
 * BotReply (text plus the ids of attachments already uploaded to
 * the room). Matches the SDK ReplyMethod return, so index.ts
 * passes `reply` to startBot with no cast.
 */
export type BotReply = string | SdkBotReply;

/**
 * A line that is exactly one absolute path to a media file
 * (optionally backtick-wrapped) — the shape duties tell bots to
 * post screenshot/video evidence in. Returns the path or undefined.
 * Existence is checked by the caller.
 */
export function mediaPathLine(line: string): string | undefined {
  let candidate = line.trim();
  if (
    candidate.length > 2 &&
    candidate.startsWith('`') &&
    candidate.endsWith('`')
  ) {
    candidate = candidate.slice(1, -1).trim();
  }
  if (!path.isAbsolute(candidate)) return undefined;
  if (!mimeTypeFor(candidate)) return undefined;
  return candidate;
}

export interface AttachReplyMediaInput {
  text: string;
  httpUrl: string;
  botToken: string;
  roomId: string;
  /** Injectable for tests; defaults to uploadFile. */
  upload?: (filePath: string) => Promise<AttachmentRef>;
  /** Injectable for tests; defaults to fs stat isFile. */
  isFile?: (filePath: string) => Promise<boolean>;
  log?: (msg: string) => void;
}

/**
 * Turn media path lines in a bot reply into room attachments:
 * upload each existing image/video file named on its own line,
 * strip those lines from the text, and return text + attachmentIds
 * for the SDK to post as one message. A path that does not exist,
 * or whose upload fails, keeps its line unchanged — the room still
 * sees where the evidence lives. No media lines (or none uploaded)
 * returns the text untouched as a plain string, so empty replies
 * stay silent exactly as before.
 */
export async function attachReplyMedia(
  input: AttachReplyMediaInput,
): Promise<BotReply> {
  const lines = input.text.split('\n');
  const candidates = new Map<string, number[]>();
  lines.forEach((line, i) => {
    const filePath = mediaPathLine(line);
    if (!filePath) return;
    const at = candidates.get(filePath) ?? [];
    at.push(i);
    candidates.set(filePath, at);
  });
  if (!candidates.size) return input.text;

  const upload =
    input.upload ??
    ((filePath: string) =>
      uploadFile({
        httpUrl: input.httpUrl,
        botToken: input.botToken,
        roomId: input.roomId,
        filePath,
      }));
  const isFile =
    input.isFile ??
    (async (filePath: string) => {
      try {
        return (await stat(filePath)).isFile();
      } catch {
        return false;
      }
    });
  const log = input.log ?? ((msg: string) => console.warn(msg));

  const attachmentIds: string[] = [];
  const uploadedNames: string[] = [];
  const strip = new Set<number>();
  for (const [filePath, at] of candidates) {
    if (!(await isFile(filePath))) continue;
    try {
      const attachment = await upload(filePath);
      attachmentIds.push(attachment.id);
      uploadedNames.push(path.basename(filePath));
      for (const i of at) strip.add(i);
    } catch (err) {
      log(
        `[attachments] upload failed for ${filePath}, keeping path line: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  if (!attachmentIds.length) return input.text;

  const text = lines
    .filter((_, i) => !strip.has(i))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return {
    // A reply that was only path lines still needs a body.
    text: text || uploadedNames.join(', '),
    attachmentIds,
  };
}
