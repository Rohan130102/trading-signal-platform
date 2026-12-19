'use client';

import {
  type AdminAnnouncement,
  type AdminAnnouncementsPage,
  type AdminAnnouncementView,
  ANNOUNCEMENT_CATEGORIES,
  ANNOUNCEMENT_CATEGORY_LABELS,
  type AnnouncementCategory,
  announcementCreateSchema,
  type AnnouncementTemplate,
  announcementUpdateSchema,
  unfilledPlaceholders,
} from '@signaldesk/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { ChevronDown, Megaphone, Pin, Plus, Search } from 'lucide-react';
import { type FormEvent, useId, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  FormError,
  Input,
  Loading,
  PageHeader,
  Segmented,
  Select,
  Switch,
  Textarea,
} from '@/components/ui';
import { AnnouncementCard, announcementTone } from '@/components/announcement-card';
import { api } from '@/lib/api';
import { formatDateTime, newKey } from '@/lib/format';

const VIEWS: { value: AdminAnnouncementView; label: string; count: keyof AdminAnnouncementsPage['counts'] }[] = [
  { value: 'LIVE', label: 'Live', count: 'LIVE' },
  { value: 'SCHEDULED', label: 'Scheduled', count: 'SCHEDULED' },
  { value: 'DRAFT', label: 'Drafts', count: 'DRAFT' },
  { value: 'ARCHIVED', label: 'Archived', count: 'ARCHIVED' },
  { value: 'BIN', label: 'Bin', count: 'BIN' },
];

function statusLine(a: AdminAnnouncement): string {
  if (a.deleted) return `In the bin since ${formatDateTime(a.deletedAt as string)}`;
  if (a.status === 'SCHEDULED') return `Goes out ${formatDateTime(a.publishAt as string)}`;
  if (a.status === 'DRAFT') return `Draft, edited ${formatDateTime(a.updatedAt)}`;
  if (a.status === 'ARCHIVED') return `Archived ${formatDateTime(a.archivedAt as string)}`;
  return `Sent ${formatDateTime(a.publishedAt as string)}${a.editedAt ? ', edited since' : ''}`;
}

/** `datetime-local` values are in the browser's time zone; the API takes an instant. */
const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function Counter({ value, max }: { value: string; max: number }) {
  const left = max - value.length;
  return (
    <span className={clsx('num text-xs', left < 20 ? 'text-update' : 'text-subtle')} aria-hidden>
      {value.length}/{max}
    </span>
  );
}

function Composer({ editing, onClose }: { editing: AdminAnnouncement | null; onClose: () => void }) {
  const client = useQueryClient();
  const formId = useId();
  const [key] = useState(newKey);
  const [title, setTitle] = useState(editing?.title ?? '');
  const [body, setBody] = useState(editing?.body ?? '');
  const [category, setCategory] = useState<AnnouncementCategory>(editing?.category ?? 'GENERAL');
  const [priority, setPriority] = useState(editing?.priority === 'PRIORITY');
  const [pinned, setPinned] = useState(editing?.pinned ?? false);
  const [linkUrl, setLinkUrl] = useState(editing?.linkUrl ?? '');
  const [linkLabel, setLinkLabel] = useState(editing?.linkLabel ?? '');
  const [mode, setMode] = useState<'PUBLISH' | 'SCHEDULE' | 'DRAFT'>('PUBLISH');
  const [publishAt, setPublishAt] = useState(
    editing?.publishAt ? toLocalInput(editing.publishAt) : toLocalInput(new Date(Date.now() + 3_600_000).toISOString()),
  );
  const [expiresAt, setExpiresAt] = useState(editing?.expiresAt ? toLocalInput(editing.expiresAt) : '');
  const [moreOpen, setMoreOpen] = useState(Boolean(editing?.linkUrl || editing?.expiresAt));
  const [errors, setErrors] = useState<Record<string, string>>({});
  /** Checked and ready to send or schedule, waiting for the second, deliberate click. */
  const [confirming, setConfirming] = useState<unknown>(null);
  const templates = useQuery({
    queryKey: ['admin', 'announcement-templates'],
    queryFn: () => api.get<{ templates: AnnouncementTemplate[] }>('/admin/announcement-templates'),
    enabled: !editing,
  });
  const urgent = category === 'URGENT';
  const placeholders = unfilledPlaceholders(`${title}\n${body}`);

  const save = useMutation({
    mutationFn: (payload: unknown) =>
      editing
        ? api.put(`/admin/announcements/${editing.id}`, payload)
        : api.post<AdminAnnouncement>('/admin/announcements', payload),
    onSuccess: (result) => {
      void client.invalidateQueries({ queryKey: ['admin', 'announcements'] });
      const status = (result as AdminAnnouncement | undefined)?.status;
      toast.success(
        editing
          ? 'Changes saved'
          : status === 'PUBLISHED'
            ? 'Sent to subscribers'
            : status === 'SCHEDULED'
              ? 'Scheduled'
              : 'Draft saved',
      );
      onClose();
    },
    onError: () => setConfirming(null),
  });

  /** What a template replaced, so one click puts it back. Kept in the sheet: a toast would sit behind it. */
  const [replaced, setReplaced] = useState<{
    name: string;
    title: string;
    body: string;
    category: AnnouncementCategory;
  } | null>(null);
  const applyTemplate = (t: AnnouncementTemplate) => {
    setReplaced(title.trim() || body.trim() ? { name: t.name, title, body, category } : null);
    setTitle(t.title);
    setBody(t.body);
    setCategory(t.category);
    setConfirming(null);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const content = {
      title,
      body,
      category,
      priority: priority || urgent ? 'PRIORITY' : 'NORMAL',
      pinned,
      linkUrl: linkUrl.trim() || null,
      linkLabel: linkUrl.trim() && linkLabel.trim() ? linkLabel.trim() : null,
      expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
    };
    const parsed = editing
      ? announcementUpdateSchema.safeParse({
          ...content,
          publishAt: editing.status === 'SCHEDULED' ? new Date(publishAt).toISOString() : null,
          expectedVersion: editing.version,
        })
      : announcementCreateSchema.safeParse({
          ...content,
          mode,
          publishAt: mode === 'SCHEDULE' ? new Date(publishAt).toISOString() : null,
          idempotencyKey: key,
        });
    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) next[String(issue.path[0])] ??= issue.message;
      setErrors(next);
      if (next.linkUrl || next.expiresAt) setMoreOpen(true);
      return;
    }
    setErrors({});
    // Sending and scheduling take a second, deliberate click; drafts and edits save straight away.
    if (!editing && mode !== 'DRAFT') {
      setConfirming(parsed.data);
      return;
    }
    save.mutate(parsed.data);
  };

  const edited = () => setConfirming(null);
  const preview = {
    title,
    body,
    category,
    priority: priority || urgent ? ('PRIORITY' as const) : ('NORMAL' as const),
    pinned,
    linkUrl: linkUrl.trim() || null,
    linkLabel: linkLabel.trim() || null,
    publishedAt: null,
  };
  const submitLabel = editing
    ? 'Save changes'
    : mode === 'PUBLISH'
      ? 'Send to subscribers'
      : mode === 'SCHEDULE'
        ? 'Schedule'
        : 'Save draft';

  return (
    <Dialog
      open
      wide
      sheet
      onOpenChange={(o) => !o && onClose()}
      title={editing ? 'Edit announcement' : 'New announcement'}
      description={
        editing?.everPublished
          ? 'Already sent. Edits change what the News tab shows; the alert that went out stays as it was.'
          : 'Plain text. Goes to every subscriber with access, as an alert and on the News tab.'
      }
      footer={
        <div className="flex w-full flex-col gap-2">
          <FormError error={save.error} />
          {confirming !== null ? (
            <div role="alert" className="flex flex-col gap-2 rounded-lg border border-update/40 bg-update-soft p-3">
              <p className="text-sm font-semibold text-update">
                {mode === 'PUBLISH'
                  ? 'Send it now to every subscriber with access?'
                  : `Schedule it for ${formatDateTime(new Date(publishAt).toISOString())}?`}
              </p>
              <p className="text-[13px] text-text">
                {placeholders.length > 0 && `It still contains ${placeholders.join(', ')}. `}
                It goes out as an alert and on the News tab. An alert cannot be called back once sent.
              </p>
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button size="lg" onClick={() => setConfirming(null)}>
                  Back to editing
                </Button>
                <Button size="lg" variant="primary" loading={save.isPending} onClick={() => save.mutate(confirming)}>
                  {mode === 'PUBLISH' ? 'Yes, send now' : 'Yes, schedule'}
                </Button>
              </div>
            </div>
          ) : (
            <Button type="submit" form={formId} variant="primary" size="lg" className="w-full" loading={save.isPending}>
              {submitLabel}
            </Button>
          )}
        </div>
      }
    >
      <form id={formId} onSubmit={submit} onChange={edited} className="flex flex-col gap-4" noValidate>
        {!editing && (templates.data?.templates.filter((t) => t.active).length ?? 0) > 0 && (
          <div>
            <p className="mb-1.5 text-[13px] font-medium text-muted" id={`${formId}-templates`}>
              Start from a template
            </p>
            <div className="flex flex-wrap gap-2" role="group" aria-labelledby={`${formId}-templates`}>
              {templates.data?.templates
                .filter((t) => t.active)
                .map((t) => (
                  <Button key={t.id} size="sm" className="max-md:min-h-11" onClick={() => applyTemplate(t)}>
                    {t.name}
                  </Button>
                ))}
            </div>
            {replaced && (
              <p className="mt-2 flex flex-wrap items-center gap-x-2 text-[13px] text-muted" role="status">
                Started from “{replaced.name}”; your earlier text was replaced.
                <button
                  type="button"
                  className="min-h-11 font-semibold text-text underline underline-offset-2 md:min-h-0"
                  onClick={() => {
                    setTitle(replaced.title);
                    setBody(replaced.body);
                    setCategory(replaced.category);
                    setReplaced(null);
                  }}
                >
                  Undo
                </button>
              </p>
            )}
          </div>
        )}
        <Field label="Title" required error={errors.title} hint={<Counter value={title} max={120} />}>
          {(c) => (
            <Input
              {...c}
              maxLength={120}
              autoFocus={!editing}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          )}
        </Field>
        <Field label="Message" required error={errors.body} hint={<Counter value={body} max={2000} />}>
          {(c) => <Textarea {...c} rows={5} maxLength={2000} value={body} onChange={(e) => setBody(e.target.value)} />}
        </Field>
        {placeholders.length > 0 && (
          <p className="rounded-lg bg-update-soft px-3 py-2 text-sm text-update" role="alert">
            Replace {placeholders.join(', ')} before sending.
          </p>
        )}
        <Field label="Category">
          {(c) => (
            <Select
              {...c}
              value={category}
              onChange={(e) => {
                setCategory(e.target.value as AnnouncementCategory);
                edited();
              }}
            >
              {ANNOUNCEMENT_CATEGORIES.map((v) => (
                <option key={v} value={v}>
                  {ANNOUNCEMENT_CATEGORY_LABELS[v]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div className="rounded-lg border border-line px-3">
          <Switch
            label="Priority alert"
            description={
              urgent ? 'Urgent announcements are always priority alerts.' : 'Louder alert, highlighted on the News tab.'
            }
            checked={priority || urgent}
            disabled={urgent}
            onChange={(v) => {
              setPriority(v);
              edited();
            }}
          />
          <Switch
            label="Pin to the top"
            description="Stays above newer announcements until unpinned."
            checked={pinned}
            onChange={(v) => {
              setPinned(v);
              edited();
            }}
          />
        </div>
        <div className="border-t border-line pt-3">
          <button
            type="button"
            aria-expanded={moreOpen}
            aria-controls={`${formId}-more`}
            onClick={() => setMoreOpen((v) => !v)}
            className="-mx-1 flex min-h-11 w-[calc(100%+0.5rem)] items-center justify-between gap-2 rounded px-1 text-left text-[13px] font-medium text-muted hover:text-text"
          >
            <span>
              Link and removal date
              {!moreOpen && (linkUrl.trim() || expiresAt) && <span className="ml-1.5 text-text">· set</span>}
            </span>
            <ChevronDown className={clsx('size-4 transition-transform', moreOpen && 'rotate-180')} aria-hidden />
          </button>
          {moreOpen && (
            <div id={`${formId}-more`} className="mt-2 flex flex-col gap-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Link" hint="Optional. Must start with https://" error={errors.linkUrl}>
                  {(c) => (
                    <Input
                      {...c}
                      type="url"
                      inputMode="url"
                      placeholder="https://"
                      value={linkUrl}
                      onChange={(e) => setLinkUrl(e.target.value)}
                    />
                  )}
                </Field>
                <Field label="Button text" hint="Optional, such as Read more.">
                  {(c) => (
                    <Input {...c} maxLength={40} value={linkLabel} onChange={(e) => setLinkLabel(e.target.value)} />
                  )}
                </Field>
              </div>
              <Field label="Remove from the News tab after" hint="Optional." error={errors.expiresAt}>
                {(c) => (
                  <Input
                    {...c}
                    type="datetime-local"
                    value={expiresAt}
                    onChange={(e) => setExpiresAt(e.target.value)}
                  />
                )}
              </Field>
            </div>
          )}
        </div>
        {!editing && (
          <Segmented<'PUBLISH' | 'SCHEDULE' | 'DRAFT'>
            label="When"
            value={mode}
            onChange={(v) => {
              setMode(v);
              edited();
            }}
            options={[
              { value: 'PUBLISH', label: 'Send now' },
              { value: 'SCHEDULE', label: 'Schedule' },
              { value: 'DRAFT', label: 'Draft' },
            ]}
          />
        )}
        {(mode === 'SCHEDULE' || editing?.status === 'SCHEDULED') && (
          <Field label="Publish at (your local time)" error={errors.publishAt}>
            {(c) => (
              <Input {...c} type="datetime-local" value={publishAt} onChange={(e) => setPublishAt(e.target.value)} />
            )}
          </Field>
        )}
        <section aria-label="Preview" className="flex flex-col gap-2 border-t border-line pt-4">
          <p className="text-[13px] font-medium text-muted">What subscribers will see</p>
          <AnnouncementCard item={preview} headingLevel={3} />
        </section>
      </form>
    </Dialog>
  );
}

type Pending =
  | { kind: 'publish'; a: AdminAnnouncement }
  | { kind: 'purge'; a: AdminAnnouncement }
  | { kind: 'bulk'; action: 'ARCHIVE' | 'RESTORE' | 'DELETE'; count: number };

/** A deliberate second step for anything that sends, or removes for good. */
function ConfirmSheet({
  pending,
  busy,
  onCancel,
  onConfirm,
}: {
  pending: Pending | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [typed, setTyped] = useState('');
  const words =
    pending?.kind === 'bulk'
      ? { ARCHIVE: 'Archive', RESTORE: 'Restore', DELETE: 'Move to the bin' }[pending.action]
      : '';
  const title =
    pending?.kind === 'publish'
      ? 'Send it now?'
      : pending?.kind === 'purge'
        ? 'Delete it permanently?'
        : pending
          ? `${words}: ${pending.count} announcement${pending.count === 1 ? '' : 's'}?`
          : '';
  const description =
    pending?.kind === 'publish'
      ? `“${pending.a.title}” goes to every subscriber with access, as an alert and on the News tab.`
      : pending?.kind === 'purge'
        ? 'It was never sent, so it can be removed completely. This cannot be undone.'
        : pending?.kind === 'bulk' && pending.action === 'DELETE'
          ? 'They move to the bin, where they can be restored.'
          : undefined;
  const needsWord = pending?.kind === 'purge';
  return (
    <Dialog
      open={pending !== null}
      sheet
      onOpenChange={(o) => {
        if (!o) {
          setTyped('');
          onCancel();
        }
      }}
      title={title}
      description={description}
      footer={
        <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            size="lg"
            onClick={() => {
              setTyped('');
              onCancel();
            }}
          >
            Keep as it is
          </Button>
          <Button
            size="lg"
            variant={pending?.kind === 'publish' ? 'primary' : pending?.kind === 'purge' ? 'danger' : 'secondary'}
            loading={busy}
            disabled={needsWord && typed.trim().toUpperCase() !== 'DELETE'}
            onClick={() => {
              setTyped('');
              onConfirm();
            }}
          >
            {pending?.kind === 'publish' ? 'Send now' : pending?.kind === 'purge' ? 'Delete permanently' : words}
          </Button>
        </div>
      }
    >
      {needsWord ? (
        <Field label="Type DELETE to confirm">
          {(c) => (
            <Input
              {...c}
              autoComplete="off"
              autoCapitalize="characters"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          )}
        </Field>
      ) : (
        <span />
      )}
    </Dialog>
  );
}

export default function AnnouncementsPage() {
  const client = useQueryClient();
  const [view, setView] = useState<AdminAnnouncementView>('LIVE');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [composing, setComposing] = useState<AdminAnnouncement | 'new' | null>(null);
  const list = useQuery({
    queryKey: ['admin', 'announcements', view, query.trim()],
    queryFn: () =>
      api.get<AdminAnnouncementsPage>(
        `/admin/announcements?view=${view}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ''}`,
      ),
  });
  const rows = useMemo(() => list.data?.announcements ?? [], [list.data]);
  const chosen = rows.filter((r) => selected.has(r.id));
  const bulkOptions = (['ARCHIVE', 'RESTORE', 'DELETE'] as const).filter(
    (a) => chosen.length > 0 && chosen.every((r) => r.allowedActions.includes(a)),
  );
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['admin', 'announcements'] });
    setSelected(new Set());
  };
  const act = useMutation({
    mutationFn: ({ a, action }: { a: AdminAnnouncement; action: string }) => {
      const body = { expectedVersion: a.version };
      if (action === 'delete') return api.delete(`/admin/announcements/${a.id}`, body);
      if (action === 'purge')
        return api.post(`/admin/announcements/${a.id}/purge`, { ...body, confirm: 'PERMANENTLY_DELETE' });
      return api.post(`/admin/announcements/${a.id}/${action}`, body);
    },
    onSuccess: () => {
      toast.success('Done');
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const bulk = useMutation({
    mutationFn: (action: 'ARCHIVE' | 'RESTORE' | 'DELETE') =>
      api.post<{ changed: number }>('/admin/announcements/bulk', {
        ids: chosen.map((r) => r.id),
        action,
        expectedCount: chosen.length,
      }),
    onSuccess: (r) => {
      toast.success(`${r.changed} updated`);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const [pending, setPending] = useState<Pending | null>(null);
  const confirm = () => {
    if (!pending) return;
    if (pending.kind === 'bulk') bulk.mutate(pending.action, { onSettled: () => setPending(null) });
    else act.mutate({ a: pending.a, action: pending.kind }, { onSettled: () => setPending(null) });
  };

  return (
    <>
      <PageHeader
        title="Announcements"
        description="Drafts, schedules and everything sent. Sent announcements stay in the record even after they are archived."
        action={
          <Button variant="primary" onClick={() => setComposing('new')}>
            <Plus className="size-4" aria-hidden /> New announcement
          </Button>
        }
      />
      <div className="mb-3 flex flex-col gap-2 md:flex-row md:items-center">
        <div
          className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-1 md:mx-0 md:px-0 md:pb-0"
          role="tablist"
          aria-label="Show"
        >
          {VIEWS.map((v) => {
            const on = view === v.value;
            return (
              <button
                key={v.value}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => {
                  setView(v.value);
                  setSelected(new Set());
                }}
                className={clsx(
                  'inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-[13px] font-medium transition-colors max-md:min-h-11',
                  on ? 'border-text bg-raised text-text' : 'border-line text-muted hover:text-text',
                )}
              >
                {v.label}
                <span className="num text-xs text-subtle">{list.data?.counts[v.count] ?? ''}</span>
              </button>
            );
          })}
        </div>
        <div className="relative md:ml-auto md:w-72">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted"
            aria-hidden
          />
          <Input
            aria-label="Search announcements"
            type="search"
            placeholder="Search titles and messages"
            className="pl-9"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>
      {chosen.length > 0 && (
        <div
          className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2"
          role="region"
          aria-label="Bulk actions"
        >
          <span className="text-sm font-semibold">{chosen.length} selected</span>
          {bulkOptions.length === 0 && <span className="text-sm text-muted">No action applies to all of them.</span>}
          {bulkOptions.map((a) => (
            <Button
              key={a}
              size="sm"
              variant={a === 'DELETE' ? 'danger' : 'secondary'}
              loading={bulk.isPending}
              onClick={() => setPending({ kind: 'bulk', action: a, count: chosen.length })}
            >
              {{ ARCHIVE: 'Archive', RESTORE: 'Restore', DELETE: 'Move to bin' }[a]}
            </Button>
          ))}
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear
          </Button>
        </div>
      )}
      {list.isPending && <Loading rows={3} label="Loading announcements" />}
      {list.isError && <ErrorState error={list.error} onRetry={() => void list.refetch()} />}
      {list.data && rows.length === 0 && (
        <EmptyState
          icon={<Megaphone className="size-5" aria-hidden />}
          title={query.trim() ? 'Nothing matches' : 'Nothing here'}
        >
          {query.trim() ? 'Try other words.' : 'Create one with New announcement.'}
        </EmptyState>
      )}
      {rows.length > 0 && (
        <Card className="divide-y divide-line">
          {rows.map((a) => (
            <div key={a.id} className="flex flex-wrap items-start gap-3 px-4 py-3.5">
              <input
                type="checkbox"
                className="mt-1 size-5 shrink-0"
                aria-label={`Select ${a.title}`}
                checked={selected.has(a.id)}
                onChange={(e) =>
                  setSelected((s) => {
                    const next = new Set(s);
                    if (e.target.checked) next.add(a.id);
                    else next.delete(a.id);
                    return next;
                  })
                }
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={announcementTone(a)}>{ANNOUNCEMENT_CATEGORY_LABELS[a.category]}</Badge>
                  {a.priority === 'PRIORITY' && a.category !== 'URGENT' && <Badge tone="update">Priority</Badge>}
                  {a.pinned && (
                    <span className="inline-flex items-center gap-1 text-xs text-muted">
                      <Pin className="size-3" aria-hidden /> Pinned
                    </span>
                  )}
                </div>
                <p className="mt-1 font-semibold [overflow-wrap:anywhere]">{a.title}</p>
                <p className="mt-0.5 line-clamp-2 text-[13px] text-muted [overflow-wrap:anywhere]">{a.body}</p>
                <p className="mt-1 text-xs text-subtle">
                  {statusLine(a)}
                  {a.createdByName ? ` · ${a.createdByName}` : ''}
                </p>
              </div>
              <div className="flex w-full flex-wrap gap-1.5 pl-8 md:w-auto md:max-w-xs md:justify-end md:pl-0">
                {a.allowedActions.includes('EDIT') && (
                  <Button size="sm" onClick={() => setComposing(a)}>
                    Edit
                  </Button>
                )}
                {a.allowedActions.includes('PUBLISH') && (
                  <Button size="sm" variant="primary" onClick={() => setPending({ kind: 'publish', a })}>
                    Send now
                  </Button>
                )}
                {a.allowedActions.includes('UNSCHEDULE') && (
                  <Button size="sm" onClick={() => act.mutate({ a, action: 'unschedule' })}>
                    Cancel schedule
                  </Button>
                )}
                {a.allowedActions.includes('ARCHIVE') && (
                  <Button size="sm" onClick={() => act.mutate({ a, action: 'archive' })}>
                    Archive
                  </Button>
                )}
                {a.allowedActions.includes('RESTORE') && (
                  <Button size="sm" onClick={() => act.mutate({ a, action: 'restore' })}>
                    Restore
                  </Button>
                )}
                {a.allowedActions.includes('DELETE') && (
                  <Button size="sm" variant="ghost" onClick={() => act.mutate({ a, action: 'delete' })}>
                    Move to bin
                  </Button>
                )}
                {a.allowedActions.includes('PURGE') && (
                  <Button size="sm" variant="danger" onClick={() => setPending({ kind: 'purge', a })}>
                    Delete permanently
                  </Button>
                )}
              </div>
            </div>
          ))}
        </Card>
      )}
      {composing && <Composer editing={composing === 'new' ? null : composing} onClose={() => setComposing(null)} />}
      <ConfirmSheet
        pending={pending}
        busy={act.isPending || bulk.isPending}
        onCancel={() => setPending(null)}
        onConfirm={confirm}
      />
    </>
  );
}
