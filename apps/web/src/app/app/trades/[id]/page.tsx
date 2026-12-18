'use client';

import type { TradeDetail } from '@signaldesk/domain';
import {
  POSITIONAL_RISK_NOTE,
  STATUS_LABELS,
  TRADE_UNAVAILABLE_MESSAGE,
  TRADE_UNAVAILABLE_TITLE,
  tradeName,
} from '@signaldesk/domain';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { OptionLine } from '@/components/returns';
import { DirectionBadge, Levels, OutcomeSummary, StatusBadge, Timeline } from '@/components/trade';
import {
  PositionalBadge,
  ScreenshotStrip,
  StopPanel,
  TradeDisclaimer,
  TradeTypeBadge,
} from '@/components/trade-extras';
import { Badge, Card, ErrorState, Loading } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { BackToList } from '@/lib/back';
import { formatDateTime } from '@/lib/format';

const STATE_HELP: Record<string, string> = {
  PUBLISHED: 'This signal is waiting for its entry. It is not active until an update says so.',
  ACTIVE: 'This trade is active. Follow the current stop-loss below.',
  PARTIALLY_CLOSED: 'Part of this trade has been closed. The rest is still open.',
  CLOSED: 'This trade is finished. No further action is needed.',
  CANCELLED: 'This signal was cancelled before entry. Do not enter it.',
  EXPIRED: 'The entry was not reached in time. Do not enter it.',
};

export default function TradePage() {
  const { id } = useParams<{ id: string }>();
  const trade = useQuery({ queryKey: ['trade', id], queryFn: () => api.get<TradeDetail>(`/trades/${id}`) });
  const back = <BackToList />;
  if (trade.isPending) return <Loading rows={2} label="Loading trade" />;
  if (trade.isError) {
    return (
      <>
        {back}
        <ErrorState
          error={trade.error}
          onRetry={() => void trade.refetch()}
          {...(trade.error instanceof ApiError && trade.error.status === 404
            ? { title: TRADE_UNAVAILABLE_TITLE, message: TRADE_UNAVAILABLE_MESSAGE }
            : {})}
        />
      </>
    );
  }
  const t = trade.data;
  const finished = t.status === 'CLOSED' || t.status === 'CANCELLED' || t.status === 'EXPIRED';
  return (
    <>
      {back}
      <header className="mt-2">
        <div className="flex flex-wrap items-center gap-2">
          <DirectionBadge direction={t.direction} large />
          <h1 className="text-[22px] font-semibold tracking-tight">{tradeName(t)}</h1>
          <TradeTypeBadge type={t.tradeType} />
          <PositionalBadge category={t.category} />
          <StatusBadge status={t.status} />
          {t.priority === 'PRIORITY' && <Badge tone="update">Priority</Badge>}
        </div>
        <p className="mt-1 text-[13px] text-muted">
          <span className="num">{t.ref}</span> · Published {formatDateTime(t.publishedAt)}
        </p>
        <OptionLine direction={t.direction} option={t.option} className="mt-0.5" />
        {t.category === 'POSITIONAL' && <p className="mt-1.5 text-[13px] text-gold">{POSITIONAL_RISK_NOTE}</p>}
      </header>

      <Card className="mt-4 p-4 sm:p-5">
        <p className="mb-3 text-sm text-muted">{STATE_HELP[t.status] ?? STATUS_LABELS[t.status]}</p>
        {/* A finished trade leads with how it went; its levels are history, so the stop-loss is one of them. */}
        {finished && t.outcome && (
          <div className="mb-4">
            <OutcomeSummary outcome={t.outcome} precision={t.pricePrecision} currency={t.quoteCurrency} />
          </div>
        )}
        <Levels
          precision={t.pricePrecision}
          entryLow={t.entryLow}
          entryHigh={t.entryHigh}
          entryType={t.entryType}
          targets={t.targets}
          stopLoss={t.stopLoss}
          originalStopLoss={finished ? t.originalStopLoss : undefined}
          hideStop={!finished}
          currency={t.option ? t.quoteCurrency : undefined}
        />
        {!finished && t.stopLoss !== null && (
          <div className="mt-4">
            <StopPanel
              stopLoss={t.stopLoss}
              originalStopLoss={t.originalStopLoss}
              stopUpdatedAt={t.stopUpdatedAt}
              latestInstruction={t.latestInstruction}
              precision={t.pricePrecision}
              quoteCurrency={t.quoteCurrency}
              events={t.events}
            />
          </div>
        )}
        {t.entryExpiresAt && t.status === 'PUBLISHED' && (
          <p className="mt-3 text-[13px] text-muted">Entry valid until {formatDateTime(t.entryExpiresAt)}.</p>
        )}
        {!finished && t.outcome && (
          <div className="mt-4">
            <OutcomeSummary outcome={t.outcome} precision={t.pricePrecision} currency={t.quoteCurrency} />
          </div>
        )}
      </Card>

      {t.attachments.length > 0 && (
        <div className="mt-6">
          <ScreenshotStrip attachments={t.attachments} />
        </div>
      )}

      <section aria-labelledby="timeline" className="mt-6">
        <h2 id="timeline" className="mb-3 text-[13px] font-semibold text-muted">
          What happened, in order
        </h2>
        <Timeline events={t.events} />
      </section>
      <TradeDisclaimer category={t.category} className="mt-8" />
      <p className="mt-3 text-xs leading-relaxed text-subtle">
        General information, not personal advice. You decide whether to act on it. Prices can move before you read this.{' '}
        <Link href="/disclosures" className="underline">
          Risk disclosure
        </Link>
      </p>
    </>
  );
}
