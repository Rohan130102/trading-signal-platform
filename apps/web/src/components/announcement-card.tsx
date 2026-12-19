'use client';

import { ANNOUNCEMENT_CATEGORY_LABELS, type AnnouncementCategory, type Priority } from '@signaldesk/domain';
import { clsx } from 'clsx';
import { ExternalLink, Pin } from 'lucide-react';
import type { ReactNode } from 'react';
import { buttonClass } from '@/components/styles';
import { Badge, Card } from '@/components/ui';
import { formatDateTime, formatRelative } from '@/lib/format';

export interface AnnouncementContent {
  title: string;
  body: string;
  category: AnnouncementCategory;
  priority: Priority;
  pinned: boolean;
  linkUrl: string | null;
  linkLabel: string | null;
  /** Null for a preview that has not gone out. */
  publishedAt: string | null;
  editedAt?: string | null;
}

/** Urgent and priority announcements stand out in the update colour; everything else stays quiet. */
export function announcementTone(a: Pick<AnnouncementContent, 'category' | 'priority'>): 'update' | 'neutral' {
  return a.category === 'URGENT' || a.priority === 'PRIORITY' ? 'update' : 'neutral';
}

/**
 * One announcement as subscribers read it on the News tab: category, title, message, an optional link and when it
 * was sent. The admin composer previews with the same card, so what is previewed is what is shown.
 */
export function AnnouncementCard({
  item,
  action,
  headingLevel = 2,
}: {
  item: AnnouncementContent;
  action?: ReactNode;
  headingLevel?: 2 | 3;
}) {
  const loud = announcementTone(item) === 'update';
  const Heading = headingLevel === 2 ? 'h2' : 'h3';
  return (
    <Card className={clsx('p-4 sm:p-5', loud && 'border-update/40')}>
      <article>
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-h-8 flex-wrap items-center gap-1.5">
            <Badge tone={loud ? 'update' : 'neutral'}>{ANNOUNCEMENT_CATEGORY_LABELS[item.category]}</Badge>
            {item.priority === 'PRIORITY' && item.category !== 'URGENT' && <Badge tone="update">Priority</Badge>}
            {item.pinned && (
              <span className="inline-flex items-center gap-1 text-xs text-muted">
                <Pin className="size-3" aria-hidden /> Pinned
              </span>
            )}
          </div>
          {action}
        </div>
        <Heading className="mt-2 text-[15px] font-semibold leading-snug [overflow-wrap:anywhere]">
          {item.title || 'Title'}
        </Heading>
        <p className="mt-1.5 whitespace-pre-line text-sm leading-relaxed text-muted [overflow-wrap:anywhere]">
          {item.body || 'Your message appears here.'}
        </p>
        {item.linkUrl && (
          <a
            href={item.linkUrl}
            target="_blank"
            rel="noreferrer"
            className={buttonClass('secondary', 'sm', 'mt-3 max-md:min-h-11')}
          >
            {item.linkLabel || 'Open link'} <ExternalLink className="size-3.5" aria-hidden />
          </a>
        )}
        <p className="mt-3 text-xs text-subtle">
          {item.publishedAt ? (
            <time dateTime={item.publishedAt} title={formatDateTime(item.publishedAt)}>
              {formatRelative(item.publishedAt)} · {formatDateTime(item.publishedAt)}
            </time>
          ) : (
            'Preview'
          )}
          {item.editedAt && ' · edited'}
        </p>
      </article>
    </Card>
  );
}
