'use client';

import { type PublicTradeRecord, signedPoints, STATUS_LABELS } from '@signaldesk/domain';
import { Search } from 'lucide-react';
import { useState } from 'react';
import { DirectionBadge } from '@/components/trade';
import { TradeTypeBadge } from '@/components/trade-extras';
import { Button, Input, Segmented } from '@/components/ui';
import { Swatch } from './record-charts';
import { When } from './when';

type View = 'ALL' | 'WIN' | 'LOSS' | 'BREAKEVEN' | 'OTHER';

const FILL: Record<string, string> = {
  WIN: 'var(--chart-win)',
  LOSS: 'var(--chart-loss)',
  BREAKEVEN: 'var(--chart-even)',
};
const WORD: Record<string, string> = { WIN: 'Win', LOSS: 'Loss', BREAKEVEN: 'Breakeven' };

function viewOf(r: PublicTradeRecord): View {
  if (r.status === 'CLOSED' && r.outcome) return r.outcome as View;
  return 'OTHER';
}

function Result({ record }: { record: PublicTradeRecord }) {
  if (record.status !== 'CLOSED') {
    return <span className="text-muted">{STATUS_LABELS[record.status]}, not entered</span>;
  }
  if (record.weightedPoints === null || !record.outcome) return <span className="text-muted">Closed, no result</span>;
  return (
    <span className="inline-flex items-center gap-1.5">
      <Swatch fill={FILL[record.outcome] ?? 'var(--chart-even)'} />
      <span className="sr-only">{WORD[record.outcome]}:</span>
      <span className="num font-semibold">{signedPoints(record.weightedPoints)}</span>
    </span>
  );
}

const PAGE = 25;

/**
 * Every finished signal in the current filters, newest first. The outcome buttons and the search only narrow this
 * list; the figures above always count every signal in the filters.
 */
export function RecordList({ records, unlisted }: { records: PublicTradeRecord[]; unlisted: number }) {
  const [view, setView] = useState<View>('ALL');
  const [term, setTerm] = useState('');
  const [shown, setShown] = useState(PAGE);
  const count = (v: View) => records.filter((r) => viewOf(r) === v).length;
  const q = term.trim().toLowerCase();
  const visible = records.filter(
    (r) =>
      (view === 'ALL' || viewOf(r) === view) &&
      (!q || (r.ref ?? '').toLowerCase().includes(q) || r.symbol.toLowerCase().includes(q)),
  );
  const options: { value: View; label: string }[] = [
    { value: 'ALL', label: `All ${records.length}` },
    { value: 'WIN', label: `Wins ${count('WIN')}` },
    { value: 'LOSS', label: `Losses ${count('LOSS')}` },
    { value: 'BREAKEVEN', label: `Breakeven ${count('BREAKEVEN')}` },
    { value: 'OTHER', label: `Not entered ${count('OTHER')}` },
  ];

  return (
    <div className="rounded-xl border border-line bg-surface">
      <div className="flex flex-col gap-3 px-4 pb-3 pt-4 sm:px-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">Every completed signal</h3>
            <p className="mt-0.5 text-[13px] text-muted">Newest first, wins and losses alike.</p>
          </div>
          <label className="relative w-full sm:w-56">
            <span className="sr-only">Find a signal by reference or instrument</span>
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-subtle"
              aria-hidden
            />
            <Input
              type="search"
              value={term}
              onChange={(e) => {
                setTerm(e.target.value);
                setShown(PAGE);
              }}
              placeholder="Find a signal"
              className="pl-9"
            />
          </label>
        </div>
        <div className="-mx-1 overflow-x-auto px-1 pb-1">
          <Segmented<View>
            label="Show in the list"
            value={view}
            onChange={(v) => {
              setView(v);
              setShown(PAGE);
            }}
            options={options}
            className="min-w-[520px]"
          />
        </div>
        {view !== 'ALL' && (
          <p className="text-[13px] text-muted" data-testid="list-view-note">
            Only the list is narrowed. Every figure above still counts every signal.
          </p>
        )}
      </div>

      {visible.length === 0 ? (
        <p className="border-t border-line px-4 py-6 text-sm text-muted sm:px-5">No signals in the list match.</p>
      ) : (
        <>
          {/* Phones: one card per signal. */}
          <ul className="border-t border-line sm:hidden" aria-label="Completed signals">
            {visible.slice(0, shown).map((r) => (
              <li
                key={`${r.ref}-${r.publishedAt}`}
                className="flex flex-col gap-1.5 border-b border-line px-4 py-3 last:border-b-0"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-semibold">{r.symbol}</span>
                    {r.direction && <DirectionBadge direction={r.direction} />}
                  </span>
                  <Result record={r} />
                </div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                  <span className="num">{r.ref}</span>
                  {r.tradeType && <TradeTypeBadge type={r.tradeType} />}
                  {r.corrected && <span className="rounded bg-bg px-1.5 py-0.5 font-medium">Corrected</span>}
                  <span className="num ml-auto">
                    <When iso={r.finishedAt} />
                  </span>
                </div>
              </li>
            ))}
          </ul>
          {/* Wider screens: a table. */}
          <div
            className="hidden overflow-x-auto border-t border-line sm:block"
            role="region"
            aria-label="Completed signals"
            tabIndex={0}
          >
            <table className="w-full whitespace-nowrap text-left text-sm">
              <caption className="sr-only">Completed signals, newest first</caption>
              <thead className="text-xs text-muted">
                <tr>
                  {['Signal', 'Instrument', 'Side', 'Type', 'Result', 'Finished'].map((h) => (
                    <th key={h} scope="col" className="px-4 py-2.5 font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visible.slice(0, shown).map((r) => (
                  <tr key={`${r.ref}-${r.publishedAt}`} className="border-t border-line">
                    <td className="num px-4 py-2">
                      {r.ref}
                      {r.corrected && (
                        <span className="ml-2 rounded bg-bg px-1.5 py-0.5 font-sans text-[11px] font-medium text-muted">
                          Corrected
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2 font-medium">{r.symbol}</td>
                    <td className="px-4 py-2">
                      {r.direction ? (
                        <DirectionBadge direction={r.direction} />
                      ) : (
                        <span className="text-subtle">–</span>
                      )}
                    </td>
                    <td className="px-4 py-2">
                      {r.tradeType ? <TradeTypeBadge type={r.tradeType} /> : <span className="text-subtle">–</span>}
                    </td>
                    <td className="px-4 py-2">
                      <Result record={r} />
                    </td>
                    <td className="num px-4 py-2 text-muted">
                      <When iso={r.finishedAt} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {visible.length > shown && (
        <div className="border-t border-line p-3 text-center">
          <Button size="sm" onClick={() => setShown((n) => n + PAGE)}>
            Show more ({visible.length - shown} left)
          </Button>
        </div>
      )}
      {unlisted > 0 && (
        <p data-testid="unlisted-note" className="border-t border-line px-4 py-3 text-[13px] text-muted sm:px-5">
          {unlisted === 1
            ? '1 more finished signal is counted in every figure above but is not listed here.'
            : `${unlisted} more finished signals are counted in every figure above but are not listed here.`}
        </p>
      )}
    </div>
  );
}
