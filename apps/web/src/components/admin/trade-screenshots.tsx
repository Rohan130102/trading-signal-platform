'use client';

import {
  ATTACHMENT_CAPTION_MAX,
  ATTACHMENT_MIME_TYPES,
  type AttachmentLimits,
  DEFAULT_ATTACHMENT_MAX_COUNT,
  DEFAULT_ATTACHMENT_MAX_MB,
  formatBytes,
  type TradeAttachmentView,
} from '@signaldesk/domain';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { AlertTriangle, Check, ImagePlus, Loader2, Pencil, RotateCw, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ScreenshotViewer } from '@/components/trade-extras';
import { Button, Input } from '@/components/ui';
import { api } from '@/lib/api';

/** A screenshot chosen in this browser, before or while it uploads. */
export interface PendingShot {
  /** Also the upload's id: a retry sends the same id, so it can never be stored twice. */
  id: string;
  file: File;
  previewUrl: string;
  caption: string;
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

/** Checks files before anything is sent, with the server's own limits. The server checks again, by content. */
function admit(files: File[], room: number, limits: AttachmentLimits): { ok: File[]; problems: string[] } {
  const problems: string[] = [];
  const ok: File[] = [];
  for (const file of files) {
    if (!limits.mimeTypes.includes(file.type)) {
      problems.push(`${file.name}: use a JPEG, PNG or WebP image.`);
    } else if (file.size > limits.maxBytes) {
      problems.push(`${file.name} is ${formatBytes(file.size)}; the limit is ${formatBytes(limits.maxBytes)}.`);
    } else if (ok.length >= room) {
      problems.push(`${file.name}: a trade can have up to ${limits.maxCount} screenshots.`);
    } else {
      ok.push(file);
    }
  }
  return { ok, problems };
}

function newShot(file: File): PendingShot {
  return {
    id: crypto.randomUUID(),
    file,
    previewUrl: URL.createObjectURL(file),
    caption: '',
    status: 'waiting',
    progress: 0,
  };
}

function uploadOne(
  tradeId: string,
  shot: PendingShot,
  onProgress: (fraction: number) => void,
): Promise<TradeAttachmentView> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', `/api/v1/admin/trades/${tradeId}/attachments/${shot.id}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', shot.file.type);
    const caption = shot.caption.trim();
    if (caption) xhr.setRequestHeader('X-Attachment-Caption', encodeURIComponent(caption));
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      let body: { attachment?: TradeAttachmentView; error?: { message?: string } } | null = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // Handled below.
      }
      if (xhr.status >= 200 && xhr.status < 300 && body?.attachment) resolve(body.attachment);
      else reject(new Error(body?.error?.message ?? `Upload failed (${xhr.status || 'no response'}).`));
    };
    xhr.onerror = () => reject(new Error('Could not reach the server. Check the connection and retry.'));
    xhr.ontimeout = () => reject(new Error('The upload took too long. Retry.'));
    xhr.timeout = 120_000;
    xhr.send(shot.file);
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
    uploadOne(tradeId, next, (progress) => patch(next.id, { progress }))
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

  useEffect(
    () => () => {
      for (const s of shots) URL.revokeObjectURL(s.previewUrl);
    },
    // Only on unmount: previews stay valid while the list changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  return {
    shots,
    add: (files: File[]) => setShots((all) => [...all, ...files.map(newShot)]),
    retry: (id: string) => patch(id, { status: 'waiting', error: undefined }),
    dismiss: (id: string) =>
      setShots((all) => {
        const gone = all.find((s) => s.id === id);
        if (gone) URL.revokeObjectURL(gone.previewUrl);
        return all.filter((s) => s.id !== id);
      }),
  };
}

function PickButton({
  disabled,
  onPick,
  label = 'Add screenshots',
}: {
  disabled?: boolean;
  onPick: (files: File[]) => void;
  label?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept={ATTACHMENT_MIME_TYPES.join(',')}
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          if (files.length > 0) onPick(files);
        }}
      />
      <Button type="button" disabled={disabled} onClick={() => input.current?.click()}>
        <ImagePlus className="size-4" aria-hidden /> {label}
      </Button>
    </>
  );
}

/**
 * For the composer: screenshots chosen before publishing stay in this browser. They upload right after the
 * signal is published, so they never delay it.
 */
export function ScreenshotPicker({
  shots,
  onChange,
}: {
  shots: { id: string; file: File; previewUrl: string; caption: string }[];
  onChange: (shots: { id: string; file: File; previewUrl: string; caption: string }[]) => void;
}) {
  const limits = useAttachmentLimits();
  const pick = (files: File[]) => {
    const { ok, problems } = admit(files, limits.maxCount - shots.length, limits);
    for (const p of problems) toast.error(p);
    onChange([
      ...shots,
      ...ok.map((file) => ({ id: crypto.randomUUID(), file, previewUrl: URL.createObjectURL(file), caption: '' })),
    ]);
  };
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-[13px] font-medium text-muted">Screenshots (optional)</p>
          <p className="text-xs text-subtle">
            Uploaded right after publishing, so they never hold up the alert. Up to {limits.maxCount}, each up to{' '}
            {formatBytes(limits.maxBytes)}.
          </p>
        </div>
        <PickButton disabled={shots.length >= limits.maxCount} onPick={pick} />
      </div>
      {shots.length > 0 && (
        <ul className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {shots.map((s) => (
            <li key={s.id} className="overflow-hidden rounded-lg border border-line bg-bg">
              <div className="relative aspect-video">
                <img src={s.previewUrl} alt="" className="size-full object-cover" />
                <button
                  type="button"
                  aria-label={`Remove ${s.file.name}`}
                  onClick={() => {
                    URL.revokeObjectURL(s.previewUrl);
                    onChange(shots.filter((x) => x.id !== s.id));
                  }}
                  className="absolute right-1 top-1 grid size-8 place-items-center rounded-full bg-black/60 text-white hover:bg-black/80"
                >
                  <X className="size-4" aria-hidden />
                </button>
              </div>
              <Input
                aria-label={`Caption for ${s.file.name}`}
                placeholder="Caption (optional)"
                maxLength={ATTACHMENT_CAPTION_MAX}
                value={s.caption}
                onChange={(e) => onChange(shots.map((x) => (x.id === s.id ? { ...x, caption: e.target.value } : x)))}
                className="rounded-none border-0 border-t border-line text-[13px]"
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function QueueRow({ shot, onRetry, onDismiss }: { shot: PendingShot; onRetry: () => void; onDismiss: () => void }) {
  return (
    <li className="flex items-center gap-3 rounded-lg border border-line bg-bg p-2">
      <img src={shot.previewUrl} alt="" className="size-12 shrink-0 rounded object-cover" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium">{shot.caption.trim() || shot.file.name}</p>
        {shot.status === 'uploading' || shot.status === 'waiting' ? (
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-neutral-soft" aria-hidden>
            <div
              className="h-full rounded-full bg-gold transition-[width]"
              style={{ width: `${Math.round(shot.progress * 100)}%` }}
            />
          </div>
        ) : (
          <p className={clsx('text-xs', shot.status === 'failed' ? 'text-stop' : 'text-success')}>
            {shot.status === 'failed' ? shot.error : 'Attached'}
          </p>
        )}
      </div>
      <span role="status" className="sr-only">
        {shot.status === 'uploading'
          ? `Uploading, ${Math.round(shot.progress * 100)} percent`
          : shot.status === 'failed'
            ? `Failed: ${shot.error}`
            : shot.status === 'done'
              ? 'Attached'
              : 'Waiting'}
      </span>
      {shot.status === 'uploading' && <Loader2 className="size-4 animate-spin text-muted" aria-hidden />}
      {shot.status === 'done' && <Check className="size-4 text-success" aria-hidden />}
      {shot.status === 'failed' && (
        <>
          <Button size="sm" onClick={onRetry}>
            <RotateCw className="size-3.5" aria-hidden /> Retry
          </Button>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={onDismiss}
            className="grid size-9 place-items-center rounded-lg text-muted hover:bg-neutral-soft hover:text-text"
          >
            <X className="size-4" aria-hidden />
          </button>
        </>
      )}
    </li>
  );
}

/** The upload list shown after publishing, and on the trade page. */
export function UploadQueue({
  shots,
  onRetry,
  onDismiss,
}: {
  shots: PendingShot[];
  onRetry: (id: string) => void;
  onDismiss: (id: string) => void;
}) {
  if (shots.length === 0) return null;
  const failed = shots.filter((s) => s.status === 'failed').length;
  return (
    <div>
      {failed > 0 && (
        <p className="mb-2 flex items-center gap-1.5 text-[13px] text-stop" role="alert">
          <AlertTriangle className="size-4" aria-hidden />
          {failed === 1 ? 'One screenshot did not upload.' : `${failed} screenshots did not upload.`} The signal itself
          is published.
        </p>
      )}
      <ul className="flex flex-col gap-2">
        {shots.map((s) => (
          <QueueRow key={s.id} shot={s} onRetry={() => onRetry(s.id)} onDismiss={() => onDismiss(s.id)} />
        ))}
      </ul>
    </div>
  );
}

/** The trade page's screenshot manager: what is attached, captions, removal, and adding more. */
export function AdminScreenshots({ tradeId, attachments }: { tradeId: string; attachments: TradeAttachmentView[] }) {
  const limits = useAttachmentLimits();
  const queue = useScreenshotQueue(tradeId);
  const client = useQueryClient();
  const [viewing, setViewing] = useState<number | null>(null);
  const [editing, setEditing] = useState<{ id: string; caption: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const inFlight = queue.shots.filter((s) => s.status !== 'done').length;
  const room = limits.maxCount - attachments.length - inFlight;
  const refresh = () => client.invalidateQueries({ queryKey: ['admin', 'trade', tradeId] });

  const saveCaption = async () => {
    if (!editing) return;
    setBusy(editing.id);
    try {
      await api.patch(`/admin/trades/${tradeId}/attachments/${editing.id}`, {
        caption: editing.caption.trim() || null,
      });
      setEditing(null);
      await refresh();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const remove = async (a: TradeAttachmentView) => {
    if (!window.confirm('Remove this screenshot from the trade? Members will no longer see it.')) return;
    setBusy(a.id);
    try {
      await api.delete(`/admin/trades/${tradeId}/attachments/${a.id}`);
      await refresh();
      toast.success('Screenshot removed');
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-subtle">
          {attachments.length} of {limits.maxCount} · JPEG, PNG or WebP up to {formatBytes(limits.maxBytes)}
        </p>
        <PickButton
          disabled={room <= 0}
          onPick={(files) => {
            const { ok, problems } = admit(files, room, limits);
            for (const p of problems) toast.error(p);
            if (ok.length > 0) queue.add(ok);
          }}
        />
      </div>
      {attachments.length > 0 && (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {attachments.map((a, i) => (
            <li
              key={a.id}
              // The caption editor gets the full row on a phone, so the text being typed stays readable.
              className={clsx(
                'overflow-hidden rounded-lg border border-line bg-bg',
                editing?.id === a.id && 'col-span-2 sm:col-span-1',
              )}
            >
              <button
                type="button"
                onClick={() => setViewing(i)}
                className="block w-full"
                style={{ aspectRatio: `${a.thumbWidth} / ${a.thumbHeight}` }}
                aria-label={`Open screenshot ${i + 1}`}
              >
                <img
                  src={`/api/v1${a.thumbUrl}`}
                  alt=""
                  loading="lazy"
                  className="size-full object-cover"
                  draggable={false}
                />
              </button>
              {editing?.id === a.id ? (
                <div className="flex items-center gap-1 border-t border-line p-1">
                  <Input
                    autoFocus
                    aria-label="Caption"
                    maxLength={ATTACHMENT_CAPTION_MAX}
                    value={editing.caption}
                    onChange={(e) => setEditing({ id: a.id, caption: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void saveCaption();
                      if (e.key === 'Escape') setEditing(null);
                    }}
                    className="h-9 text-[13px]"
                  />
                  <Button size="sm" loading={busy === a.id} onClick={() => void saveCaption()}>
                    Save
                  </Button>
                </div>
              ) : (
                <div className="flex items-center gap-1 border-t border-line px-2 py-1">
                  <p className={clsx('min-w-0 flex-1 truncate text-[13px]', !a.caption && 'text-subtle')}>
                    {a.caption ?? 'No caption'}
                  </p>
                  <button
                    type="button"
                    aria-label={`Edit the caption of screenshot ${i + 1}`}
                    onClick={() => setEditing({ id: a.id, caption: a.caption ?? '' })}
                    className="grid size-8 place-items-center rounded text-muted hover:bg-neutral-soft hover:text-text max-md:size-10"
                  >
                    <Pencil className="size-3.5" aria-hidden />
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove screenshot ${i + 1}`}
                    disabled={busy === a.id}
                    onClick={() => void remove(a)}
                    className="grid size-8 place-items-center rounded text-muted hover:bg-stop-soft hover:text-stop max-md:size-10"
                  >
                    <Trash2 className="size-3.5" aria-hidden />
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <UploadQueue shots={queue.shots} onRetry={queue.retry} onDismiss={queue.dismiss} />
      <ScreenshotViewer attachments={attachments} index={viewing} onIndexChange={setViewing} />
    </div>
  );
}
