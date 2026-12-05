'use client';

import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_STATUS_LABELS,
  FEEDBACK_STATUSES,
  type FeedbackPage,
  type FeedbackRow,
  type FeedbackStatus,
} from '@signaldesk/domain';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { MessageSquareHeart, Search, Star } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  ErrorState,
  Input,
  Loading,
  PageHeader,
  Pagination,
  Select,
} from '@/components/ui';
import { api, queryString } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

const STATUS_TONE: Record<FeedbackStatus, 'update' | 'buy' | 'success'> = {
  NEW: 'update',
  REVIEWED: 'buy',
  RESOLVED: 'success',
};

function Rating({ value }: { value: number | null }) {
  if (value === null) return null;
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={`Rated ${value} of 5`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          className={clsx('size-3.5', n <= value ? 'fill-gold text-gold' : 'text-line-strong')}
          aria-hidden
        />
      ))}
    </span>
  );
}

function Detail({ item, onClose }: { item: FeedbackRow; onClose: () => void }) {
  const client = useQueryClient();
  const [zoom, setZoom] = useState(false);
  const setStatus = useMutation({
    mutationFn: (status: FeedbackStatus) =>
      api.put<{ status: FeedbackStatus; newCount: number }>(`/admin/feedback/${item.id}/status`, { status }),
    onSuccess: (r) => {
      toast.success(`Marked ${FEEDBACK_STATUS_LABELS[r.status].toLowerCase()}`);
      void client.invalidateQueries({ queryKey: ['admin', 'feedback'] });
      void client.invalidateQueries({ queryKey: ['admin', 'inbox'] });
      onClose();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const contact = [item.member.email, item.member.phone].filter(Boolean).join(' · ');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={FEEDBACK_CATEGORY_LABELS[item.category]} wide>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <Badge tone={STATUS_TONE[item.status]}>{FEEDBACK_STATUS_LABELS[item.status]}</Badge>
          <Rating value={item.rating} />
          <span className="text-muted">{formatDateTime(item.createdAt)}</span>
          {item.platform && <span className="text-subtle">· {item.platform}</span>}
          {item.appVersion && <span className="text-subtle">· app {item.appVersion}</span>}
        </div>
        <p className="whitespace-pre-line text-[15px] leading-relaxed">{item.message}</p>
        {item.screenshot && (
          <button
            type="button"
            onClick={() => setZoom((z) => !z)}
            className={clsx(
              'overflow-hidden rounded-lg border border-line',
              zoom ? 'cursor-zoom-out' : 'cursor-zoom-in',
            )}
            aria-label={zoom ? 'Show smaller' : 'Show larger'}
          >
            <img
              src={`/api/v1${zoom ? item.screenshot.url : item.screenshot.thumbUrl}`}
              alt="Screenshot sent with this feedback"
              className={clsx('w-full object-contain', zoom ? 'max-h-[70vh]' : 'max-h-64')}
            />
          </button>
        )}
        <div className="rounded-lg bg-bg p-3 text-[13px]">
          <p className="font-medium">{item.member.name}</p>
          <p className="text-muted">
            <span className="num">{item.member.loginId}</span>
            {contact && ` · ${contact}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {item.status !== 'REVIEWED' && item.status !== 'RESOLVED' && (
            <Button loading={setStatus.isPending} onClick={() => setStatus.mutate('REVIEWED')}>
              Mark reviewed
            </Button>
          )}
          {item.status !== 'RESOLVED' && (
            <Button variant="primary" loading={setStatus.isPending} onClick={() => setStatus.mutate('RESOLVED')}>
              Mark resolved
            </Button>
          )}
          {item.status !== 'NEW' && (
            <Button variant="ghost" loading={setStatus.isPending} onClick={() => setStatus.mutate('NEW')}>
              Reopen
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/** Private feedback from members. Only administrators see this page. */
export default function FeedbackInboxPage() {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<FeedbackStatus | ''>('');
  const [category, setCategory] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<FeedbackRow | null>(null);
  const list = useQuery({
    queryKey: ['admin', 'feedback', q, status, category, page],
    queryFn: () =>
      api.get<FeedbackPage>(`/admin/feedback${queryString({ q: q.trim(), status, category, page, pageSize: 25 })}`),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });
  const reset = (fn: () => void) => {
    fn();
    setPage(1);
  };
  const filtered = Boolean(q.trim() || status || category);
  return (
    <>
      <PageHeader
        title="Feedback"
        description={list.data ? `${list.data.newCount} new · private to administrators` : 'Private to administrators'}
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-subtle"
            aria-hidden
          />
          <Input
            aria-label="Search messages and members"
            placeholder="Message, name or login ID"
            className="pl-9"
            value={q}
            onChange={(e) => reset(() => setQ(e.target.value))}
          />
        </div>
        <div className="w-full sm:w-40">
          <Select
            aria-label="Status"
            value={status}
            onChange={(e) => reset(() => setStatus(e.target.value as FeedbackStatus | ''))}
          >
            <option value="">Any status</option>
            {FEEDBACK_STATUSES.map((s) => (
              <option key={s} value={s}>
                {FEEDBACK_STATUS_LABELS[s]}
              </option>
            ))}
          </Select>
        </div>
        <div className="w-full sm:w-56">
          <Select aria-label="Category" value={category} onChange={(e) => reset(() => setCategory(e.target.value))}>
            <option value="">Any category</option>
            {FEEDBACK_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {FEEDBACK_CATEGORY_LABELS[c]}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {list.isPending && <Loading rows={4} label="Loading feedback" />}
      {list.isError && <ErrorState error={list.error} onRetry={() => void list.refetch()} />}
      {list.isSuccess && list.data.items.length === 0 && (
        <EmptyState
          icon={<MessageSquareHeart className="size-5" aria-hidden />}
          title={filtered ? 'Nothing matches those filters' : 'No feedback yet'}
        >
          {filtered ? 'Try fewer filters.' : 'What members send from their Account page appears here.'}
        </EmptyState>
      )}
      {list.isSuccess && list.data.items.length > 0 && (
        <>
          <Card className="overflow-hidden">
            <ul>
              {list.data.items.map((item) => (
                <li key={item.id} className="border-b border-line last:border-b-0">
                  <button
                    type="button"
                    onClick={() => setOpen(item)}
                    className="flex w-full flex-col gap-1 px-4 py-3 text-left hover:bg-neutral-soft sm:px-5"
                  >
                    <span className="flex flex-wrap items-center gap-2">
                      {item.status === 'NEW' && <span className="size-2 rounded-full bg-gold" aria-label="New" />}
                      <span className={clsx('text-sm', item.status === 'NEW' ? 'font-semibold' : 'font-medium')}>
                        {FEEDBACK_CATEGORY_LABELS[item.category]}
                      </span>
                      <Badge tone={STATUS_TONE[item.status]}>{FEEDBACK_STATUS_LABELS[item.status]}</Badge>
                      <Rating value={item.rating} />
                      {item.screenshot && <Badge>Screenshot</Badge>}
                      <span className="ml-auto text-xs text-subtle">{formatDateTime(item.createdAt)}</span>
                    </span>
                    <span className="line-clamp-2 text-[13px] text-muted">{item.message}</span>
                    <span className="text-xs text-subtle">
                      {item.member.name} · <span className="num">{item.member.loginId}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </Card>
          <Pagination page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onChange={setPage} />
        </>
      )}
      {open && <Detail item={open} onClose={() => setOpen(null)} />}
    </>
  );
}
