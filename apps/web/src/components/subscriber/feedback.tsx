'use client';

import {
  ATTACHMENT_MIME_TYPES,
  FEEDBACK_CATEGORIES,
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_STATUS_LABELS,
  type FeedbackCategory,
  type FeedbackSubmitted,
  formatBytes,
  type MyFeedbackItem,
} from '@signaldesk/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { CheckCircle2, ImagePlus, MessageSquareHeart, RotateCw, Star, X } from 'lucide-react';
import { type FormEvent, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Badge, Button, Card, CardHeader, Dialog, Field, FormError, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

const SCREENSHOT_MAX = 12 * 1024 * 1024;
const MESSAGE_MIN = 5;
const MESSAGE_MAX = 2000;

function uploadScreenshot(feedbackId: string, file: File): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', `/api/v1/me/feedback/${feedbackId}/screenshot`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', file.type);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      let message = 'The screenshot did not upload.';
      try {
        message = JSON.parse(xhr.responseText).error?.message ?? message;
      } catch {
        // Keep the general message.
      }
      reject(new Error(message));
    };
    xhr.onerror = () => reject(new Error('Could not reach the server. Check the connection and retry.'));
    xhr.timeout = 120_000;
    xhr.send(file);
  });
}

function Stars({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-[13px] font-medium text-muted">Rating (optional)</legend>
      <div className="flex items-center gap-1">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            aria-label={`${n} of 5`}
            aria-pressed={value === n}
            onClick={() => onChange(value === n ? null : n)}
            className="grid size-11 place-items-center rounded-lg hover:bg-neutral-soft sm:size-10"
          >
            <Star
              className={clsx('size-6', value !== null && n <= value ? 'fill-gold text-gold' : 'text-subtle')}
              aria-hidden
            />
          </button>
        ))}
        {value !== null && (
          <button
            type="button"
            onClick={() => onChange(null)}
            className="ml-1 min-h-11 px-1 text-xs text-muted underline sm:min-h-0"
          >
            Clear
          </button>
        )}
      </div>
    </fieldset>
  );
}

function FeedbackDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const client = useQueryClient();
  const [category, setCategory] = useState<FeedbackCategory | null>(null);
  const [rating, setRating] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const [file, setFile] = useState<{ file: File; url: string } | null>(null);
  // Same key until it is sent: a double press or a retry after a lost answer sends it once.
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [sent, setSent] = useState<{ id: string; screenshot: 'none' | 'uploading' | 'failed' | 'done' } | null>(null);
  const [screenshotError, setScreenshotError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const formId = useId();
  /** Show what is missing only once they tried to send, or left the message. */
  const [tried, setTried] = useState(false);
  const [messageTouched, setMessageTouched] = useState(false);

  const reset = () => {
    if (file) URL.revokeObjectURL(file.url);
    setCategory(null);
    setRating(null);
    setMessage('');
    setFile(null);
    setSent(null);
    setScreenshotError(null);
    setTried(false);
    setMessageTouched(false);
    setKey(crypto.randomUUID());
  };

  const attach = async (id: string, f: File) => {
    setSent({ id, screenshot: 'uploading' });
    setScreenshotError(null);
    try {
      await uploadScreenshot(id, f);
      setSent({ id, screenshot: 'done' });
    } catch (e) {
      setScreenshotError((e as Error).message);
      setSent({ id, screenshot: 'failed' });
    }
  };

  const submit = useMutation({
    mutationFn: () =>
      api.post<FeedbackSubmitted>('/me/feedback', {
        category,
        rating,
        message: message.trim(),
        idempotencyKey: key,
        platform: 'web',
      }),
    onSuccess: async (result) => {
      void client.invalidateQueries({ queryKey: ['my-feedback'] });
      if (file) await attach(result.id, file.file);
      else setSent({ id: result.id, screenshot: 'none' });
    },
  });

  const length = message.trim().length;
  const valid = category !== null && length >= MESSAGE_MIN && length <= MESSAGE_MAX;
  const categoryError = tried && category === null ? 'Choose what it is about.' : null;
  const messageError =
    (tried || messageTouched) && length < MESSAGE_MIN
      ? length === 0
        ? 'Write a few words.'
        : `A little more, please: at least ${MESSAGE_MIN} characters.`
      : null;
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (valid && !submit.isPending) submit.mutate();
  };

  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next && sent) reset();
  };

  return (
    <Dialog
      open={open}
      sheet
      onOpenChange={close}
      title={sent ? 'Thank you' : 'Send feedback'}
      description={
        sent
          ? undefined
          : 'Private: only the SignalEx team reads it. Other members never see it. Your name and account come with it, so there is nothing else to fill in.'
      }
      footer={
        sent ? (
          <Button variant="primary" size="lg" className="w-full" onClick={() => close(false)}>
            Done
          </Button>
        ) : (
          <div className="flex w-full flex-col gap-2">
            <FormError error={submit.error} />
            <Button
              type="submit"
              form={formId}
              variant="primary"
              size="lg"
              className="w-full"
              loading={submit.isPending}
            >
              Send feedback
            </Button>
          </div>
        )
      }
    >
      {sent ? (
        <div className="flex flex-col gap-3" role="status">
          <CheckCircle2 className="size-9 text-success" aria-hidden />
          <p className="text-sm">
            Your feedback reached the team. You can see where it stands under Account: New, then Reviewed, then
            Resolved.
          </p>
          {sent.screenshot === 'uploading' && <p className="text-sm text-muted">Adding your screenshot…</p>}
          {sent.screenshot === 'failed' && file && (
            <div className="rounded-lg bg-stop-soft p-3 text-sm text-stop">
              <p>{screenshotError}</p>
              <p className="mt-0.5 text-text">Your message itself was sent.</p>
              <Button size="sm" className="mt-2" onClick={() => void attach(sent.id, file.file)}>
                <RotateCw className="size-3.5" aria-hidden /> Retry screenshot
              </Button>
            </div>
          )}
        </div>
      ) : (
        <form id={formId} onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
          <fieldset aria-describedby={categoryError ? `${formId}-category-error` : undefined}>
            <legend className="mb-1.5 text-[13px] font-medium text-muted">What is it about?</legend>
            <div className="flex flex-wrap gap-1.5">
              {FEEDBACK_CATEGORIES.map((c) => (
                <label
                  key={c}
                  className={clsx(
                    'relative inline-flex min-h-11 cursor-pointer select-none items-center rounded-full border px-3.5 text-[13px] transition-colors has-focus-visible:outline-2 has-focus-visible:outline-text sm:min-h-9',
                    category === c
                      ? 'border-gold/60 bg-gold-soft font-medium text-text'
                      : 'border-line text-muted hover:border-line-strong hover:text-text',
                  )}
                >
                  <input
                    type="radio"
                    name={`${formId}-category`}
                    className="sr-only"
                    checked={category === c}
                    onChange={() => setCategory(c)}
                  />
                  {FEEDBACK_CATEGORY_LABELS[c]}
                </label>
              ))}
            </div>
            {categoryError && (
              <p id={`${formId}-category-error`} className="mt-1.5 text-[13px] text-stop" role="alert">
                {categoryError}
              </p>
            )}
          </fieldset>
          <Stars value={rating} onChange={setRating} />
          <Field label="Your message" error={messageError} hint={`${length} / ${MESSAGE_MAX}`}>
            {(c) => (
              <Textarea
                {...c}
                rows={5}
                maxLength={MESSAGE_MAX}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                onBlur={() => setMessageTouched(true)}
                placeholder="What works, what does not, what you would like to see…"
              />
            )}
          </Field>
          <div>
            <input
              ref={input}
              type="file"
              accept={ATTACHMENT_MIME_TYPES.join(',')}
              className="sr-only"
              tabIndex={-1}
              aria-hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (!f) return;
                if (!(ATTACHMENT_MIME_TYPES as readonly string[]).includes(f.type)) {
                  toast.error('Use a JPEG, PNG or WebP image.');
                  return;
                }
                if (f.size > SCREENSHOT_MAX) {
                  toast.error(`That image is ${formatBytes(f.size)}; the limit is ${formatBytes(SCREENSHOT_MAX)}.`);
                  return;
                }
                if (file) URL.revokeObjectURL(file.url);
                setFile({ file: f, url: URL.createObjectURL(f) });
              }}
            />
            {file ? (
              <div className="flex items-center gap-3">
                <img src={file.url} alt="" className="size-16 rounded-lg border border-line object-cover" />
                <span className="min-w-0 flex-1 truncate text-[13px] text-muted">{file.file.name}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    URL.revokeObjectURL(file.url);
                    setFile(null);
                  }}
                >
                  <X className="size-4" aria-hidden /> Remove
                </Button>
              </div>
            ) : (
              <Button type="button" className="max-md:min-h-11" onClick={() => input.current?.click()}>
                <ImagePlus className="size-4" aria-hidden /> Add a screenshot (optional)
              </Button>
            )}
          </div>
        </form>
      )}
    </Dialog>
  );
}

/** On the Account page: send private feedback, and see what happened to what was sent. */
export function FeedbackCard() {
  const [open, setOpen] = useState(false);
  const mine = useQuery({
    queryKey: ['my-feedback'],
    queryFn: () => api.get<{ items: MyFeedbackItem[] }>('/me/feedback'),
  });
  const items = mine.data?.items ?? [];
  return (
    <Card>
      <CardHeader
        title="Feedback"
        description="Ideas, problems, anything about SignalEx. Private to the team."
        action={
          <Button onClick={() => setOpen(true)}>
            <MessageSquareHeart className="size-4" aria-hidden /> Send feedback
          </Button>
        }
      />
      {items.length > 0 && (
        <ul className="border-t border-line">
          {items.slice(0, 5).map((f) => (
            // The message has a line of its own, so it stays readable on a phone.
            <li key={f.id} className="border-b border-line px-4 py-2.5 last:border-b-0 sm:px-5">
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-medium">{FEEDBACK_CATEGORY_LABELS[f.category]}</span>
                <Badge tone={f.status === 'RESOLVED' ? 'success' : f.status === 'REVIEWED' ? 'buy' : 'neutral'}>
                  {FEEDBACK_STATUS_LABELS[f.status]}
                </Badge>
                <time dateTime={f.createdAt} className="ml-auto shrink-0 text-xs text-subtle">
                  {formatDateTime(f.createdAt)}
                </time>
              </div>
              <p className="mt-0.5 line-clamp-2 text-[13px] text-muted">{f.message}</p>
            </li>
          ))}
        </ul>
      )}
      <FeedbackDialog open={open} onOpenChange={setOpen} />
    </Card>
  );
}
