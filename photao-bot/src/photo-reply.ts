/**
 * Pure reply shaping for Photao: parse the agentao `photo` model's
 * structured JSON, keep only paths under the originals root, and
 * build the room reply. The reply names each original inline (a
 * path inside a sentence stays text) and puts the mirrored
 * thumbnail preview on its own line, which is the shape the SDK
 * uploads as an attachment. Originals are never uploaded: they can
 * be several MB each and attachments upload as-is, no compression.
 */
import path from 'node:path';

export interface PhotoCandidate {
  path: string;
  description: string;
}

export interface ParsedPhotoReply {
  prose: string;
  images: PhotoCandidate[];
  /** True when no {"images":[...]} object was found at all. */
  missingJson: boolean;
}

export const MAX_CANDIDATES = 5;

/** Extensions a thumbnail may keep; anything else maps to .jpg. */
const THUMBNAIL_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);

/** End index (exclusive) of the balanced {...} starting at `start`. */
function balancedObjectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/**
 * Split a photo-model answer into prose + candidates. The contract
 * is prose, then {"images":[{"path":absolute,"description":...}]};
 * a code fence around the JSON is tolerated. Candidates come only
 * from the JSON — paths mentioned in prose are ignored.
 */
export function parsePhotoReply(text: string): ParsedPhotoReply {
  for (let start = text.indexOf('{'); start !== -1; start = text.indexOf('{', start + 1)) {
    const end = balancedObjectEnd(text, start);
    if (end === -1) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text.slice(start, end));
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object') continue;
    const images = (parsed as { images?: unknown }).images;
    if (!Array.isArray(images)) continue;
    const candidates: PhotoCandidate[] = [];
    for (const item of images) {
      if (!item || typeof item !== 'object') continue;
      const p = (item as { path?: unknown }).path;
      const d = (item as { description?: unknown }).description;
      if (typeof p !== 'string' || !p.trim()) continue;
      candidates.push({
        path: p.trim(),
        description: typeof d === 'string' ? d.trim() : '',
      });
      if (candidates.length >= MAX_CANDIDATES) break;
    }
    const prose = `${text.slice(0, start)}\n${text.slice(end)}`
      .replace(/```(?:json)?/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return { prose, images: candidates, missingJson: false };
  }
  return { prose: text.trim(), images: [], missingJson: true };
}

/** True when `candidate` is an absolute path strictly under `root`. */
export function isUnderRoot(root: string, candidate: string): boolean {
  if (!path.isAbsolute(candidate)) return false;
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(candidate);
  return resolved.startsWith(`${resolvedRoot}${path.sep}`);
}

/**
 * Thumbnail candidates for an original, best first: the mirrored
 * path under the thumbnails root (originals/2026/x.jpg ->
 * thumbnails/2026/x.jpg), then the same stem as .jpg (a .heic
 * original's preview is x.jpg). Caller picks the first that exists.
 */
export function thumbnailCandidates(
  root: string,
  thumbnailsRoot: string,
  original: string,
): string[] {
  const relative = path.relative(path.resolve(root), path.resolve(original));
  const mirrored = path.join(thumbnailsRoot, relative);
  const ext = path.extname(mirrored).toLowerCase();
  const asJpg = `${mirrored.slice(0, mirrored.length - ext.length)}.jpg`;
  if (THUMBNAIL_EXTS.has(ext)) {
    return ext === '.jpg' ? [mirrored] : [mirrored, asJpg];
  }
  return [asJpg];
}

export interface BuildReplyInput {
  parsed: ParsedPhotoReply;
  root: string;
  thumbnailsRoot: string;
  /** Injectable for tests; defaults to fs existence in photao.ts. */
  exists: (filePath: string) => boolean;
}

/**
 * Build the room reply text. Thumbnail paths go on their own line
 * for the SDK to upload and strip; original paths stay inline in a
 * sentence so they are never uploaded. A missing thumbnail is
 * stated plainly instead of falling back to the large original.
 */
export function buildPhotoReply(input: BuildReplyInput): string {
  const { parsed, root, thumbnailsRoot, exists } = input;
  const valid = parsed.images.filter((image) => isUnderRoot(root, image.path));
  const blocked = parsed.images.length - valid.length;

  const lines: string[] = [];
  if (parsed.prose) lines.push(parsed.prose);
  if (parsed.missingJson) {
    lines.push(
      '(The photo model returned no structured result, so no photos are attached.)',
    );
  } else if (valid.length === 0 && blocked === 0 && !parsed.prose) {
    lines.push('No matching photos found.');
  }

  for (const image of valid) {
    lines.push('');
    if (image.description) lines.push(image.description);
    lines.push(`Original: \`${image.path}\``);
    const thumbnail = thumbnailCandidates(root, thumbnailsRoot, image.path).find(
      exists,
    );
    if (thumbnail) {
      lines.push(thumbnail);
    } else {
      lines.push(
        '(No thumbnail preview yet for this photo; the original was not uploaded.)',
      );
    }
  }

  if (blocked > 0) {
    lines.push('');
    lines.push(
      `(Blocked ${blocked} path(s) outside the photo root; not shown.)`,
    );
  }
  return lines.join('\n').trim();
}
