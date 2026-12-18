import { writeFileSync } from 'node:fs';
import {
  computeTradeReturns,
  type Direction,
  EMPTY_FINANCIAL_CONFIG,
  type FinancialTerms,
  formatRoi,
  ROI_CALCULATION_VERSION,
  toDec,
} from '@signaldesk/domain';
import { createAdapter, str } from '../db/prisma.service.js';
import { PrismaClient } from '../generated/prisma/client.js';

/**
 * Adds reference financial terms to trades published before instruments had leverage and brokerage settings, so
 * their percentage returns can be shown. These are reference assumptions the desk chose, not a record of the
 * leverage or charges anyone actually had; every result built on them says so.
 *
 *   npm run data:backfill-terms                       dry run: changes nothing, prints what it would do
 *   npm run data:backfill-terms -- --report out.json   also writes the full reconciliation report
 *   npm run data:backfill-terms -- --apply --backup-taken
 *   npm run data:backfill-terms -- --skip T-0056,T-0057   leaves the named trades without terms (dry run or apply)
 *
 * Safe to run again: it only touches trades that have no terms, and the database refuses to change terms once set.
 * Only real (not trial), regular or positional, published trades of the instruments below. Cancelled and expired
 * signals were never entered, so they get none. Nothing else on a trade changes, no event is written and no alert
 * is sent. One audit entry records the run, including any trades skipped on request. To undo it:
 * prisma/rollback/backfill-financial-terms.down.sql.
 */
type Reference = { leverage: string; brokerageRoundTripPct: string };
const REFERENCE: Record<string, Reference> = {
  'BTC/USD': { leverage: '170', brokerageRoundTripPct: '0.07' },
  // GOLD, XAU/USD and XAUT/USD are gold priced in US dollars, listed under three symbols over time.
  GOLD: { leverage: '100', brokerageRoundTripPct: '0.02' },
  'XAU/USD': { leverage: '100', brokerageRoundTripPct: '0.02' },
  'XAUT/USD': { leverage: '100', brokerageRoundTripPct: '0.02' },
};

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const backupTaken = args.includes('--backup-taken');
const reportIndex = args.indexOf('--report');
const reportPath = reportIndex >= 0 ? args[reportIndex + 1] : undefined;
// Trades the desk asked to leave out, by reference: they keep their points and show no percentage.
const skipRefs = new Set<string>();
for (let i = 0; i < args.length; i += 1) {
  if (args[i] !== '--skip') continue;
  const value = args[i + 1];
  if (!value || value.startsWith('--')) {
    console.error('--skip needs trade references, e.g. --skip T-0056,T-0057');
    process.exit(1);
  }
  for (const ref of value.split(',')) if (ref.trim()) skipRefs.add(ref.trim().toUpperCase());
}

if (apply && !backupTaken) {
  console.error('Take a database backup first, then run again with --apply --backup-taken.');
  process.exit(1);
}

const prisma = new PrismaClient({ adapter: createAdapter(2) });

interface Discrepancy {
  ref: string | null;
  issue: string;
}

function referenceTerms(symbol: string, assetClass: string, currency: string, at: Date): FinancialTerms {
  const ref = REFERENCE[symbol] as Reference;
  return {
    ...EMPTY_FINANCIAL_CONFIG,
    roiModel: 'LEVERAGED_PRICE_MOVE',
    leverage: ref.leverage,
    brokerageModel: 'PERCENT',
    brokerageRoundTripPct: ref.brokerageRoundTripPct,
    source: 'REFERENCE_BACKFILL',
    symbol,
    instrumentType: assetClass,
    currency,
    configVersion: 0,
    calculationVersion: ROI_CALCULATION_VERSION,
    recordedAt: at.toISOString(),
  };
}

async function main(): Promise<void> {
  const now = new Date();
  const rows = await prisma.trade.findMany({
    where: { status: { not: 'DRAFT' } },
    include: { closures: true },
    orderBy: { publishedAt: 'asc' },
  });

  const counts = {
    published: rows.length,
    alreadyHaveTerms: 0,
    skippedOnRequest: 0,
    trialsSkipped: 0,
    cancelledOrExpiredSkipped: 0,
    otherInstrumentsSkipped: 0,
    toBackfill: 0,
    closedWithNetReturn: 0,
    closedWithoutResult: 0,
    stillOpen: 0,
  };
  const skippedInstruments = new Map<string, number>();
  const discrepancies: Discrepancy[] = [];
  const planned: { id: string; ref: string | null; terms: FinancialTerms }[] = [];
  const reconciliation: Record<string, unknown>[] = [];
  const skipped: string[] = [];

  for (const row of rows) {
    const spec = row.instrumentSpec as unknown as {
      symbol: string;
      assetClass: string;
      quoteCurrency: string;
      pointSize: string;
    };
    if (row.financialTerms !== null) {
      counts.alreadyHaveTerms += 1;
      continue;
    }
    if (row.ref && skipRefs.has(row.ref.toUpperCase())) {
      counts.skippedOnRequest += 1;
      skipped.push(row.ref);
      continue;
    }
    if (row.publishMode === 'TRIAL') {
      counts.trialsSkipped += 1;
      continue;
    }
    if (row.status === 'CANCELLED' || row.status === 'EXPIRED') {
      counts.cancelledOrExpiredSkipped += 1;
      continue;
    }
    if (!REFERENCE[spec.symbol]) {
      counts.otherInstrumentsSkipped += 1;
      skippedInstruments.set(spec.symbol, (skippedInstruments.get(spec.symbol) ?? 0) + 1);
      continue;
    }
    const terms = referenceTerms(spec.symbol, spec.assetClass, spec.quoteCurrency, now);
    planned.push({ id: row.id, ref: row.ref, terms });
    counts.toBackfill += 1;

    if (row.status !== 'CLOSED') {
      counts.stillOpen += 1;
      continue;
    }
    // Reconciliation: recompute from the recorded closures and check them against each other.
    const current = row.closures.filter((c) => c.supersededByEventId === null);
    const sign = row.direction === 'BUY' ? 1 : -1;
    const shares = current.reduce((sum, c) => sum.plus(toDec(str(c.fraction) as string)), toDec('0'));
    if (current.length === 0) discrepancies.push({ ref: row.ref, issue: 'Closed with no recorded exit.' });
    else if (!shares.equals(1)) {
      discrepancies.push({ ref: row.ref, issue: `Recorded exits close ${shares.times(100).toFixed()}%, not 100%.` });
    }
    for (const c of current) {
      const entry = str(c.entryPriceUsed);
      if (entry === null) {
        discrepancies.push({ ref: row.ref, issue: 'An exit has no measurable entry, so the trade has no return.' });
        continue;
      }
      const move = toDec(str(c.exitPrice) as string)
        .minus(toDec(entry))
        .times(sign);
      const stored = str(c.priceMove);
      if (stored !== null && !toDec(stored).equals(move)) {
        discrepancies.push({
          ref: row.ref,
          issue: `Stored price move ${stored} differs from exit minus entry ${move}.`,
        });
      }
      const points = str(c.points);
      if (points !== null && stored !== null && !toDec(points).times(toDec(spec.pointSize)).equals(toDec(stored))) {
        discrepancies.push({ ref: row.ref, issue: `Stored points ${points} do not match the price move ${stored}.` });
      }
    }
    const returns = computeTradeReturns({
      terms,
      direction: row.direction as Direction,
      fullyClosed: true,
      closures: current.map((c) => ({
        fraction: str(c.fraction) as string,
        exitPrice: str(c.exitPrice) as string,
        entryPrice: str(c.entryPriceUsed),
      })),
    });
    if (returns.netRoiPct !== null) counts.closedWithNetReturn += 1;
    else counts.closedWithoutResult += 1;
    reconciliation.push({
      ref: row.ref,
      symbol: spec.symbol,
      category: row.category,
      direction: row.direction,
      entry: returns.entryPrice,
      exit: returns.exitPrice,
      priceMove: returns.priceMove,
      grossRoiPct: returns.grossRoiPct,
      brokerageImpactPct: returns.brokerageImpactPct,
      netRoiPct: returns.netRoiPct,
      netRoi: formatRoi(returns.netRoiPct),
      unavailableBecause: returns.gap,
    });
  }

  // A reference that matches no published trade is most likely a typo: nothing is done until it is fixed.
  const known = new Set(rows.map((r) => (r.ref ?? '').toUpperCase()));
  const unknown = [...skipRefs].filter((ref) => !known.has(ref));
  if (unknown.length > 0) {
    console.error(`--skip names no published trade: ${unknown.join(', ')}. Nothing was changed.`);
    process.exitCode = 1;
    return;
  }

  console.log(apply ? 'APPLYING reference financial terms' : 'DRY RUN: nothing will change');
  console.table(counts);
  if (skipped.length > 0) console.log(`Skipped on request, left without terms: ${skipped.join(', ')}`);
  if (skippedInstruments.size > 0) {
    console.log('Instruments without reference assumptions (their returns stay unavailable):');
    for (const [symbol, n] of skippedInstruments) console.log(`  ${symbol}: ${n} trade(s)`);
  }
  console.log(`Discrepancies found: ${discrepancies.length}`);
  for (const d of discrepancies) console.log(`  ${d.ref ?? '(no ref)'}: ${d.issue}`);
  if (reportPath) {
    writeFileSync(
      reportPath,
      JSON.stringify(
        { generatedAt: now.toISOString(), apply, counts, skipped, discrepancies, reconciliation },
        null,
        2,
      ),
    );
    console.log(`Reconciliation report written to ${reportPath}`);
  }

  if (!apply || planned.length === 0) return;
  const updated = await prisma.$transaction(async (tx) => {
    let n = 0;
    for (const p of planned) {
      // Only where still empty: a second run, or a trade given terms meanwhile, is left alone.
      n += await tx.$executeRaw`
        UPDATE trades SET financial_terms = ${JSON.stringify(p.terms)}::jsonb
        WHERE id = ${p.id}::uuid AND financial_terms IS NULL`;
    }
    await tx.auditLog.create({
      data: {
        actorId: null,
        action: 'FINANCIAL_TERMS_BACKFILLED',
        targetType: 'trade',
        metadata: {
          updated: n,
          refs: planned.map((p) => p.ref),
          reference: REFERENCE,
          source: 'REFERENCE_BACKFILL',
          calculationVersion: ROI_CALCULATION_VERSION,
          discrepancies: discrepancies.length,
          skippedOnRequest: skipped,
        },
      },
    });
    return n;
  });
  console.log(`Updated ${updated} trade(s). Nothing else changed and no alerts were sent.`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
