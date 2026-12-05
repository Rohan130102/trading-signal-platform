import {
  ATTACHMENT_MIME_TYPES,
  type AttachmentLimits,
  DEFAULT_ATTACHMENT_MAX_COUNT,
  DEFAULT_ATTACHMENT_MAX_MB,
  formatBytes,
  type TradeAttachmentView,
} from '@signaldesk/domain';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as ImagePicker from 'expo-image-picker';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type LocalImage, uploadImage } from './api';
import { newKey } from './ids';

/** A screenshot chosen on this phone, before or while it uploads. */
export interface PendingShot extends LocalImage {
  /** Also the upload's id: a retry sends the same id, so it can never be stored twice. */
  id: string;
  caption: string;
  bytes: number | null;
  status: 'waiting' | 'uploading' | 'done' | 'failed';
  progress: number;
  error?: string;
}

const FALLBACK_LIMITS: AttachmentLimits = {
  maxCount: DEFAULT_ATTACHMENT_MAX_COUNT,
  maxBytes: DEFAULT_ATTACHMENT_MAX_MB * 1024 * 1024,
  mimeTypes: ATTACHMENT_MIME_TYPES,
};

export function useAttachmentLimits(): AttachmentLimits {
  const limits = useQuery({
    queryKey: ['admin', 'attachment-limits'],
    queryFn: () => api.get<AttachmentLimits>('/admin/attachments/limits'),
    staleTime: 600_000,
  });
  return limits.data ?? FALLBACK_LIMITS;
}

const BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
};

/** The picker usually says what the file is; when it does not, the name does. The server checks the content. */
export function imageType(asset: Pick<ImagePicker.ImagePickerAsset, 'mimeType' | 'fileName' | 'uri'>): string {
  if (asset.mimeType) return asset.mimeType.toLowerCase();
  const name = (asset.fileName ?? asset.uri).split('?')[0] ?? '';
  return BY_EXTENSION[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';
}

/** Checks picked images against the server's own limits before anything is sent. */
export function admitImages(
  assets: Pick<ImagePicker.ImagePickerAsset, 'mimeType' | 'fileName' | 'uri' | 'fileSize'>[],
  room: number,
  limits: AttachmentLimits,
): { ok: (LocalImage & { bytes: number | null })[]; problems: string[] } {
  const problems: string[] = [];
  const ok: (LocalImage & { bytes: number | null })[] = [];
  for (const asset of assets) {
    const type = imageType(asset);
    const label = asset.fileName ?? 'An image';
    if (type === 'image/heic' || type === 'image/heif') {
      problems.push(`${label}: HEIC photos cannot be read. Save it as JPEG or PNG and try again.`);
    } else if (!limits.mimeTypes.includes(type)) {
      problems.push(`${label}: use a JPEG, PNG or WebP image.`);
    } else if (asset.fileSize && asset.fileSize > limits.maxBytes) {
      problems.push(`${label} is ${formatBytes(asset.fileSize)}; the limit is ${formatBytes(limits.maxBytes)}.`);
    } else if (ok.length >= room) {
      problems.push(`Only ${limits.maxCount} screenshots per trade. The rest were left out.`);
      break;
    } else {
      ok.push({ uri: asset.uri, mimeType: type, bytes: asset.fileSize ?? null });
    }
  }
  return { ok, problems };
}

/**
 * Opens the system photo picker (no storage permission needed). Screenshots come back as JPEG or PNG: iPhone
 * photos are converted from HEIC to the most compatible format, and nothing about location is read.
 */
export async function pickImages(limit: number): Promise<ImagePicker.ImagePickerAsset[]> {
  if (limit <= 0) return [];
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: limit > 1,
    selectionLimit: limit,
    quality: 0.92,
    exif: false,
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
  });
  return result.canceled ? [] : result.assets;
}

export function newShot(image: LocalImage & { bytes?: number | null }, caption = ''): PendingShot {
  return {
    id: newKey(),
    uri: image.uri,
    mimeType: image.mimeType,
    bytes: image.bytes ?? null,
    caption,
    status: 'waiting',
    progress: 0,
  };
}

export function uploadShot(tradeId: string, shot: PendingShot, onProgress: (fraction: number) => void) {
  const caption = shot.caption.trim();
  return uploadImage<{ attachment: TradeAttachmentView }>(`/admin/trades/${tradeId}/attachments/${shot.id}`, shot, {
    headers: caption ? { 'x-attachment-caption': encodeURIComponent(caption) } : undefined,
    onProgress,
  });
}

/**
 * Uploads screenshots for a trade that is already published, one at a time, each with its own progress and
 * retry. The alert has already gone out; nothing here can hold it back.
 */
export function useScreenshotQueue(tradeId: string | null, initial: PendingShot[] = []) {
  const [shots, setShots] = useState<PendingShot[]>(initial);
  const running = useRef(false);
  const client = useQueryClient();

  const patch = useCallback((id: string, change: Partial<PendingShot>) => {
    setShots((all) => all.map((s) => (s.id === id ? { ...s, ...change } : s)));
  }, []);

  useEffect(() => {
    if (!tradeId || running.current) return;
    const next = shots.find((s) => s.status === 'waiting');
    if (!next) return;
    running.current = true;
    patch(next.id, { status: 'uploading', progress: 0, error: undefined });
    uploadShot(tradeId, next, (progress) => patch(next.id, { progress }))
      .then(() => {
        patch(next.id, { status: 'done', progress: 1 });
        void client.invalidateQueries({ queryKey: ['admin', 'trade', tradeId] });
      })
      .catch((error: Error) => patch(next.id, { status: 'failed', error: error.message }))
      .finally(() => {
        running.current = false;
        // Wake the effect for the next one.
        setShots((all) => [...all]);
      });
  }, [client, patch, shots, tradeId]);

  return {
    shots,
    add: (images: (LocalImage & { bytes?: number | null })[]) =>
      setShots((all) => [...all, ...images.map((i) => newShot(i))]),
    retry: (id: string) => patch(id, { status: 'waiting', error: undefined }),
    dismiss: (id: string) => setShots((all) => all.filter((s) => s.id !== id)),
  };
}
