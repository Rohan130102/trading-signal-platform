import { z } from 'zod';

/**
 * Screenshots attached to trades (and to feedback). Images are checked by their content, not their name
 * or declared type, re-encoded on the server (which also drops location and camera data), and stored
 * apart from the trade itself. A trade never waits for its screenshots: it is published first, and
 * screenshots follow, each with its own progress and retry.
 */

/**
 * What may be uploaded. iPhone HEIC photos are not among them: the server's image library cannot decode them,
 * so the apps send JPEG instead (the phone app converts when it picks a photo; browsers on iPhone convert too).
 */
export const ATTACHMENT_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
/** Every type recognised by content, including HEIC, so a HEIC file gets a clear answer rather than a vague one. */
export type AttachmentMimeType = (typeof ATTACHMENT_MIME_TYPES)[number] | 'image/heic' | 'image/heif';

/** Defaults. The server's operator can change both (ATTACHMENT_MAX_COUNT, ATTACHMENT_MAX_MB). */
export const DEFAULT_ATTACHMENT_MAX_COUNT = 6;
export const DEFAULT_ATTACHMENT_MAX_MB = 12;
export const ATTACHMENT_CAPTION_MAX = 200;
/** Long edge of the stored image: sharp enough to read chart labels when zoomed in. */
export const ATTACHMENT_MAX_EDGE = 2560;
export const ATTACHMENT_THUMB_EDGE = 480;

export const attachmentCaptionSchema = z
  .string()
  .trim()
  .max(ATTACHMENT_CAPTION_MAX, `Keep the caption under ${ATTACHMENT_CAPTION_MAX} characters`);

export const updateAttachmentSchema = z.strictObject({
  caption: attachmentCaptionSchema.nullable(),
});

/** Limits as the admin apps need them, so they can refuse early with the same numbers. */
export interface AttachmentLimits {
  maxCount: number;
  maxBytes: number;
  mimeTypes: readonly string[];
}

/** Bytes as people read them. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Recognises an image from its first bytes. The server relies on its decoder as well; this lets both
 * sides reject a renamed document before uploading or decoding it.
 */
export function sniffImageType(head: Uint8Array): AttachmentMimeType | null {
  const b = head;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (
    b.length >= 8 &&
    b[0] === 0x89 &&
    b[1] === 0x50 &&
    b[2] === 0x4e &&
    b[3] === 0x47 &&
    b[4] === 0x0d &&
    b[5] === 0x0a &&
    b[6] === 0x1a &&
    b[7] === 0x0a
  ) {
    return 'image/png';
  }
  const ascii = (from: number, to: number) => String.fromCharCode(...b.slice(from, to));
  if (b.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (b.length >= 12 && ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis'].includes(brand)) return 'image/heic';
    if (['mif1', 'msf1'].includes(brand)) return 'image/heif';
  }
  return null;
}
