import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { ATTACHMENT_MAX_EDGE, ATTACHMENT_THUMB_EDGE, sniffImageType } from '@signaldesk/domain';
import sharp, { type Metadata, type OutputInfo } from 'sharp';
import { AppError } from '../common/http.js';

/** Huge dimensions are refused before decoding, so a crafted file cannot exhaust memory. */
const MAX_INPUT_PIXELS = 60_000_000;

export interface ProcessedImage {
  image: Buffer;
  thumb: Buffer;
  mimeType: 'image/jpeg' | 'image/png';
  width: number;
  height: number;
  thumbWidth: number;
  thumbHeight: number;
  sha256: string;
  /** What was received, by its content. */
  originalType: string;
  originalBytes: number;
}

/**
 * Reads an upload's body after the request has been authenticated (no body parser runs on these routes),
 * refusing it as soon as it passes the limit instead of buffering the whole thing first.
 */
export async function readUpload(req: Request, maxBytes: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length'] ?? '0');
  if (declared > maxBytes) throw tooLarge(maxBytes);
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    total += chunk.length;
    if (total > maxBytes) {
      req.destroy();
      throw tooLarge(maxBytes);
    }
    chunks.push(chunk);
  }
  if (total === 0) throw new AppError(422, 'EMPTY_UPLOAD', 'No image was received. Try again.');
  return Buffer.concat(chunks, total);
}

function tooLarge(maxBytes: number): AppError {
  return new AppError(
    413,
    'IMAGE_TOO_LARGE',
    `This image is larger than ${Math.round(maxBytes / (1024 * 1024))} MB. Choose a smaller one.`,
  );
}

const unreadable = () =>
  new AppError(415, 'UNSUPPORTED_IMAGE', 'This file is not an image that can be shown. Use a JPEG, PNG or WebP.');

/**
 * Checks that the bytes are really an image (by content, then by decoding it), turns it the right way up,
 * caps its size and re-encodes it. Re-encoding drops everything but the pixels: location, camera and any
 * other embedded data never reach subscribers. Chart screenshots keep their text sharp: PNG stays lossless
 * when that is smaller, and JPEG keeps full colour detail (no chroma subsampling).
 */
export async function processImage(input: Buffer): Promise<ProcessedImage> {
  const originalType = sniffImageType(input.subarray(0, 32));
  if (!originalType) throw unreadable();
  if (originalType === 'image/heic') {
    throw new AppError(
      415,
      'UNSUPPORTED_IMAGE',
      'HEIC photos cannot be read here. Save or share the image as JPEG or PNG and try again.',
    );
  }
  let meta: Metadata;
  try {
    meta = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' }).metadata();
  } catch {
    throw unreadable();
  }
  if (!meta.width || !meta.height || !['jpeg', 'png', 'webp', 'heif'].includes(meta.format ?? '')) throw unreadable();

  try {
    const base = () =>
      sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
        .rotate()
        .resize({ width: ATTACHMENT_MAX_EDGE, height: ATTACHMENT_MAX_EDGE, fit: 'inside', withoutEnlargement: true });

    const jpeg = await base()
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 86, chromaSubsampling: '4:4:4', mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    let chosen: { data: Buffer; info: OutputInfo; mimeType: 'image/jpeg' | 'image/png' } = {
      ...jpeg,
      mimeType: 'image/jpeg',
    };
    if (originalType === 'image/png') {
      const png = await base()
        .png({ compressionLevel: 9, adaptiveFiltering: true })
        .toBuffer({ resolveWithObject: true });
      if (png.data.length <= jpeg.data.length) chosen = { ...png, mimeType: 'image/png' };
    }

    const thumb = await sharp(chosen.data)
      .resize({ width: ATTACHMENT_THUMB_EDGE, height: ATTACHMENT_THUMB_EDGE, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 80, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });

    return {
      image: chosen.data,
      thumb: thumb.data,
      mimeType: chosen.mimeType,
      width: chosen.info.width,
      height: chosen.info.height,
      thumbWidth: thumb.info.width,
      thumbHeight: thumb.info.height,
      sha256: createHash('sha256').update(chosen.data).digest('hex'),
      originalType,
      originalBytes: input.length,
    };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw unreadable();
  }
}
