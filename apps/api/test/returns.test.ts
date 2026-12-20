import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { formatExpiry, toDec } from '@signaldesk/domain';
import { describe, expect, it } from 'vitest';
import { act, admin, Client, ctx, instrumentId, newSubscriber, publish, withDb } from './helpers.js';

/*
 * Percentage returns, instrument financial settings, options contracts, and the "trade will not open" fixes, each
 * through the real API and database the apps use.
 */

const apiDir = resolve(import.meta.dirname, '..');

/** Publishes at an exact entry (the desk's worked examples use round prices), activates it, and closes it. */
async function closedTrade(
  symbol: string,
  direction: 'BUY' | 'SELL',
  entry: string,
  exit: string,
  extra: Record<string, unknown> = {},
) {
  const up = direction === 'BUY' ? 1 : -1;
  const e = Number(entry);
  const distance = Math.max(1, Math.round(e * 0.004));
  const trade = await publish({
    instrumentId: (extra.instrumentId as string | undefined) ?? (await instrumentId(symbol)),
    direction,
    entry: e,
    targets: [String(e + up * distance)],
    stopLoss: String(e - up * distance),
    confirmDuplicate: true,
    ...extra,
  });
  const activated = await act(trade, 'ACTIVATE');
  expect(activated.status).toBe(201);
  const closed = await act(activated.body.trade, 'CLOSE', {
    exitPrice: exit,
    basis: 'HYPOTHETICAL_OUTCOME',
    reason: 'MANUAL',
    confirm: true,
  });
  expect(closed.status).toBe(201);
  return closed.body.trade as { id: string; ref: string };
}

async function lastAlert(tradeId: string): Promise<{ title: string; body: string }> {
  return withDb(async (c) => {
    const { rows } = await c.query(
      'SELECT title, body FROM signal_events WHERE trade_id = $1 AND broadcast ORDER BY seq DESC LIMIT 1',
      [tradeId],
    );
    return rows[0];
  });
}

async function instrumentRow(symbol: string) {
  const res = await admin().get('/admin/instruments');
  return res.body.instruments.find((i: { symbol: string }) => i.symbol === symbol);
}

/** The editable fields of an instrument, as the admin apps send them back. */
function editable(row: Record<string, unknown>, changes: Record<string, unknown> = {}) {
  const keys = [
    'symbol',
    'displayName',
    'assetClass',
    'quoteCurrency',
    'pricePrecision',
    'tickSize',
    'pointSize',
    'defaultTargetPoints',
    'defaultStopPoints',
    'defaultTarget2Points',
    'defaultTarget3Points',
    'contractMultiplier',
    'unitLabel',
    'active',
    'sortOrder',
    'exchange',
    'roiModel',
    'leverage',
    'brokerageModel',
    'brokerageRoundTripPct',
    'brokerageEntryPct',
    'brokerageExitPct',
    'brokerageFixed',
    'lotSize',
    'referenceMargin',
  ];
  return { ...Object.fromEntries(keys.map((k) => [k, row[k] ?? null])), ...changes };
}

function isoDaysAhead(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

describe('instrument financial settings', () => {
  it('BTC/USD and XAU/USD carry the reference settings, entered as percentages', async () => {
    const btc = await instrumentRow('BTC/USD');
    expect(btc).toMatchObject({
      roiModel: 'LEVERAGED_PRICE_MOVE',
      leverage: '170',
      brokerageModel: 'PERCENT',
      brokerageRoundTripPct: '0.07',
    });
    expect(btc.financialConfigVersion).toBeGreaterThanOrEqual(1);
    expect(await instrumentRow('XAU/USD')).toMatchObject({ leverage: '100', brokerageRoundTripPct: '0.02' });
  });

  it('refuses negative, out-of-range and mismatched values on the server', async () => {
    const btc = await instrumentRow('BTC/USD');
    const put = (changes: Record<string, unknown>) =>
      admin().req('PUT', `/admin/instruments/${btc.id}`, editable(btc, changes));
    expect((await put({ leverage: '-5' })).status).toBe(422);
    expect((await put({ leverage: '0' })).status).toBe(422);
    expect((await put({ brokerageRoundTripPct: '100' })).status).toBe(422);
    expect((await put({ brokerageEntryPct: '0.03', brokerageExitPct: '0.04' })).status).toBe(422);
    expect((await put({ roiModel: 'OPTION_PREMIUM' })).status).toBe(422);
    // An admin app from before these settings sends none of them: they are kept, not cleared.
    const legacy = Object.fromEntries(
      Object.entries(editable(btc)).filter(
        ([k]) =>
          ![
            'roiModel',
            'leverage',
            'brokerageModel',
            'brokerageRoundTripPct',
            'brokerageEntryPct',
            'brokerageExitPct',
            'brokerageFixed',
            'lotSize',
            'referenceMargin',
          ].includes(k),
      ),
    );
    const kept = await admin().req('PUT', `/admin/instruments/${btc.id}`, legacy);
    expect(kept.status).toBe(200);
    expect(kept.body).toMatchObject({ leverage: '170', brokerageRoundTripPct: '0.07' });
    expect(kept.body.financialConfigVersion).toBe(btc.financialConfigVersion);
  });
});

describe('returns of closed trades (the desk worked examples, through the API)', () => {
  const cases: [string, 'BUY' | 'SELL', string, string, string, string][] = [
    ['BTC/USD', 'BUY', '50000', '50200', '200', '56.1'],
    ['BTC/USD', 'BUY', '50000', '49800', '-200', '-79.9'],
    ['BTC/USD', 'SELL', '50000', '49800', '200', '56.1'],
    ['BTC/USD', 'SELL', '50000', '50200', '-200', '-79.9'],
    ['BTC/USD', 'BUY', '50000', '50000', '0', '-11.9'],
    ['XAU/USD', 'BUY', '2000', '2010', '10', '48'],
    ['XAU/USD', 'SELL', '2000', '1990', '10', '48'],
  ];
  for (const [symbol, direction, entry, exit, move, net] of cases) {
    it(`${symbol} ${direction} ${entry} to ${exit}: ${move} and ${net}% net`, async () => {
      const trade = await closedTrade(symbol, direction, entry, exit);
      const member = await newSubscriber(30);
      // A member who joined after the trade closed cannot open it; an administrator can, and so can the record.
      const detail = await admin().get(`/admin/trades/${trade.id}`);
      expect(detail.status).toBe(200);
      const returns = detail.body.returns;
      expect(returns).toMatchObject({ status: 'AVAILABLE', priceMove: move, netRoiPct: net, source: 'PUBLICATION' });
      expect((await member.client.get(`/trades/${trade.id}`)).status).toBe(404);
    });
  }

  it('scenario A: a member opens the closed BTC trade and sees the same result on the trade and in history', async () => {
    const member = await newSubscriber(30);
    const trade = await closedTrade('BTC/USD', 'BUY', '50000', '50200');
    const seen = await member.client.get(`/trades/${trade.id}`);
    expect(seen.status).toBe(200);
    expect(seen.body.outcome).toMatchObject({ weightedPoints: '200' });
    expect(seen.body.outcome.returns).toMatchObject({
      grossRoiPct: '68',
      brokerageImpactPct: '11.9',
      netRoiPct: '56.1',
      leverage: '170',
      brokeragePct: '0.07',
    });
    const history = await member.client.get('/trades/history');
    expect(history.status).toBe(200);
    const row = history.body.trades.find((t: { id: string }) => t.id === trade.id);
    expect(row.outcome.returns.netRoiPct).toBe('56.1');
  });

  it('scenario B: GOLD SELL 2000 to 1990 is 50% gross, 2% brokerage, 48% net', async () => {
    const trade = await closedTrade('XAU/USD', 'SELL', '2000', '1990');
    const detail = await admin().get(`/admin/trades/${trade.id}`);
    expect(detail.body.returns).toMatchObject({
      priceMove: '10',
      grossRoiPct: '50',
      brokerageImpactPct: '2',
      netRoiPct: '48',
    });
  });

  it('the closing alert carries points and net return, in its text and for the closing card', async () => {
    const trade = await closedTrade('BTC/USD', 'BUY', '50000', '50200');
    expect((await lastAlert(trade.id)).body).toContain('+200 points | +56.10% net ROI');
    const payload = await withDb(
      async (c) =>
        (
          await c.query(
            "SELECT payload FROM signal_events WHERE trade_id = $1 AND type = 'TRADE_CLOSED' ORDER BY seq DESC LIMIT 1",
            [trade.id],
          )
        ).rows[0].payload,
    );
    expect(payload).toMatchObject({ tradeResultPoints: '200', tradeNetRoiPct: '56.1' });
  });

  it('a loss is shown in full, beyond -100%: BTC sell 51,000 to 51,300 is -111.90%', async () => {
    const trade = await closedTrade('BTC/USD', 'SELL', '51000', '51300');
    const detail = await admin().get(`/admin/trades/${trade.id}`);
    expect(detail.body.returns).toMatchObject({ priceMove: '-300', netRoiPct: '-111.9', outcomeAfterCharges: 'LOSS' });
    expect((await lastAlert(trade.id)).body).toContain('−300 points | −111.90% net ROI');
    // The admin lists show the percentage beside the points too.
    const list = await admin().get('/admin/trades?status=CLOSED&pageSize=100');
    const row = list.body.trades.find((t: { id: string }) => t.id === trade.id);
    expect(row.returns).toMatchObject({ netRoiPct: '-111.9' });
    expect(row.aggregate.weightedPoints).toBe('-300');
  });

  it('changing leverage later leaves earlier trades alone (scenario E), and is audited with before and after', async () => {
    const first = await closedTrade('BTC/USD', 'BUY', '50000', '50200');
    const btc = await instrumentRow('BTC/USD');
    const changed = await admin().req('PUT', `/admin/instruments/${btc.id}`, editable(btc, { leverage: '100' }));
    expect(changed.status).toBe(200);
    expect(changed.body.financialConfigVersion).toBe(btc.financialConfigVersion + 1);
    try {
      const second = await closedTrade('BTC/USD', 'BUY', '50000', '50200');
      const a = await admin().get(`/admin/trades/${first.id}`);
      const b = await admin().get(`/admin/trades/${second.id}`);
      expect(a.body.returns.netRoiPct).toBe('56.1');
      // 0.4% x 100 - 0.07% x 100
      expect(b.body.returns.netRoiPct).toBe('33');
      const audit = await withDb(
        async (c) =>
          (
            await c.query(
              "SELECT metadata FROM audit_logs WHERE action = 'INSTRUMENT_FINANCIALS_UPDATED' AND target_id = $1 ORDER BY id DESC LIMIT 1",
              [btc.id],
            )
          ).rows[0].metadata,
      );
      expect(audit.before.leverage).toBe('170');
      expect(audit.after.leverage).toBe('100');
    } finally {
      const back = await admin().req('PUT', `/admin/instruments/${btc.id}`, editable(btc, { leverage: '170' }));
      expect(back.status).toBe(200);
    }
  });

  it('the database refuses to change recorded terms or a published contract', async () => {
    const trade = await closedTrade('BTC/USD', 'BUY', '50000', '50200');
    await withDb(async (c) => {
      await expect(
        c.query(`UPDATE trades SET financial_terms = '{}'::jsonb WHERE id = $1`, [trade.id]),
      ).rejects.toThrow(/cannot change/);
      await expect(c.query('UPDATE trades SET financial_terms = NULL WHERE id = $1', [trade.id])).rejects.toThrow(
        /cannot change/,
      );
    });
  });
});

describe('About Us: total net ROI, month by month and week by week', () => {
  it('adds the net returns up, and the months, the weeks and the running total all agree with the total', async () => {
    const win = await closedTrade('BTC/USD', 'BUY', '50000', '50200');
    const loss = await closedTrade('BTC/USD', 'BUY', '50000', '49800');
    const approval = await admin().post('/admin/compliance/public-performance/approvals', {
      jurisdiction: 'Test jurisdiction',
      scope: 'Automated test only',
      reviewerName: 'Test Reviewer',
      documentReference: 'TEST-DOC-ROI',
      effectiveFrom: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(approval.status).toBe(201);
    try {
      const body = (await new Client(null, ctx().gatedApi).get('/public/performance')).body;
      const records = body.records as { ref: string; returns: { netRoiPct: string | null } | null }[];
      expect(records.find((r) => r.ref === win.ref)?.returns?.netRoiPct).toBe('56.1');
      expect(records.find((r) => r.ref === loss.ref)?.returns?.netRoiPct).toBe('-79.9');

      // Decimal sums, the way the figures are added: never through floating point.
      const { returns, monthlyReturns, weeklyReturns } = body as {
        returns: { withNetReturn: number; totalNetRoiPct: string };
        monthlyReturns: { trades: number; totalNetRoiPct: string; runningTotalNetRoiPct: string }[];
        weeklyReturns: { week: string; trades: number; totalNetRoiPct: string; runningTotalNetRoiPct: string }[];
      };
      const listed = records.filter((r) => r.returns?.netRoiPct != null);
      expect(returns.withNetReturn).toBeGreaterThanOrEqual(listed.length);
      for (const periods of [monthlyReturns, weeklyReturns]) {
        expect(periods.reduce((n, p) => n + p.trades, 0)).toBe(returns.withNetReturn);
        const sum = periods.reduce((n, p) => n.plus(toDec(p.totalNetRoiPct)), toDec('0'));
        expect(sum.equals(toDec(returns.totalNetRoiPct))).toBe(true);
        expect(toDec(periods.at(-1)?.runningTotalNetRoiPct ?? '0').equals(sum)).toBe(true);
      }
      // Weeks start on Monday and come oldest first.
      for (const w of weeklyReturns) expect(new Date(`${w.week}T00:00:00Z`).getUTCDay()).toBe(1);
      expect([...weeklyReturns].map((w) => w.week).sort()).toEqual(weeklyReturns.map((w) => w.week));
      expect(JSON.stringify(body)).not.toMatch(/basis|HYPOTHETICAL|DECLARED|verified/i);
    } finally {
      await admin().post(`/admin/compliance/public-performance/approvals/${approval.body.id}/revoke`);
    }
  });
});

describe('options', () => {
  const symbol = `NIFTY${randomBytes(2).toString('hex').toUpperCase()}`;
  let optionInstrument = '';
  const expiry = isoDaysAhead(9);

  it('an older admin app adds index options as before: an index with options only, its charges the options charges', async () => {
    const res = await admin().post('/admin/instruments', {
      symbol,
      displayName: 'Nifty 50 index options',
      assetClass: 'INDEX_OPTION',
      quoteCurrency: 'INR',
      pricePrecision: 2,
      tickSize: '0.05',
      pointSize: '1',
      defaultTargetPoints: '20',
      defaultStopPoints: '20',
      contractMultiplier: '75',
      unitLabel: 'lot',
      active: true,
      sortOrder: 90,
      exchange: 'NSE',
      roiModel: 'OPTION_PREMIUM',
      brokerageModel: 'PERCENT',
      brokerageRoundTripPct: '0.1',
      lotSize: '75',
    });
    expect(res.status).toBe(201);
    optionInstrument = res.body.id;
    expect(res.body).toMatchObject({
      assetClass: 'INDEX',
      regularEnabled: false,
      optionsEnabled: true,
      roiModel: null,
      lotSize: null,
      options: { labels: 'CE_PE', pricePrecision: 2, tickSize: '0.05', lotSize: '75', brokerageRoundTripPct: '0.1' },
    });
    // Leverage never applies to options: the options setup has no such setting.
    const withLeverage = editable(res.body, { options: { ...res.body.options, leverage: '170' } });
    expect((await admin().req('PUT', `/admin/instruments/${optionInstrument}`, withLeverage)).status).toBe(422);
  });

  const option = (over: Record<string, unknown> = {}) => ({ expiry, strike: '24500', right: 'CE', ...over });

  it('needs a valid contract, and a non-option instrument refuses one', async () => {
    const base = { instrumentId: optionInstrument, entry: 100, targets: ['120'], stopLoss: '80' };
    await expect(publish(base)).rejects.toThrow(/expiry, the strike/);
    await expect(publish({ ...base, option: option({ expiry: '2020-01-02' }) })).rejects.toThrow(/expired/);
    await expect(publish({ ...base, option: option({ strike: '0' }) })).rejects.toThrow(/greater than zero/);
    await expect(publish({ option: option() })).rejects.toThrow(/not set up for options trading/);
  });

  it('publishes BUY CE in the options alert format, and names the contract everywhere', async () => {
    const member = await newSubscriber(30);
    const trade = await publish({
      instrumentId: optionInstrument,
      entry: 100,
      targets: ['120'],
      stopLoss: '80',
      priority: 'PRIORITY',
      option: option(),
    });
    const alert = await lastAlert(trade.id);
    // Every alert names the trade's type first (INTRADAY unless chosen), then the desk's options format.
    expect(alert.title).toBe('INTRADAY · PRIORITY · OPTIONS BUY');
    expect(alert.body.split('\n').slice(0, 3)).toEqual([
      `${symbol} 24500 CE`,
      `Expiry: ${formatExpiry(expiry)}`,
      'Entry: ₹100.00 | SL: ₹80.00',
    ]);
    const seen = await member.client.get(`/trades/${trade.id}`);
    expect(seen.status).toBe(200);
    expect(seen.body).toMatchObject({
      assetClass: 'INDEX',
      exchange: 'NSE',
      tradingMethod: 'OPTIONS',
      option: { expiry, strike: '24500', right: 'CE', labels: 'CE_PE' },
    });
    // Another strike at the same premium is a different contract, not a duplicate.
    await expect(
      publish({
        instrumentId: optionInstrument,
        entry: 100,
        targets: ['120'],
        stopLoss: '80',
        option: option({ strike: '24600' }),
      }),
    ).resolves.toBeTruthy();
    // The contract cannot change once published.
    await withDb(async (c) => {
      await expect(c.query('UPDATE trades SET option_strike = 1 WHERE id = $1', [trade.id])).rejects.toThrow(
        /contract/,
      );
    });
  });

  it('BUY is measured on the premium, without leverage; SELL without a margin keeps its points but has no return', async () => {
    const bought = await closedTrade(symbol, 'BUY', '100', '120', {
      instrumentId: optionInstrument,
      option: option({ strike: '24700' }),
    });
    const b = await admin().get(`/admin/trades/${bought.id}`);
    expect(b.body.returns).toMatchObject({
      model: 'OPTION_PREMIUM',
      leverage: null,
      grossRoiPct: '20',
      netRoiPct: '19.9',
    });

    const sold = await closedTrade(symbol, 'SELL', '200', '160', {
      instrumentId: optionInstrument,
      option: option({ right: 'PE', strike: '24300' }),
    });
    const s = await admin().get(`/admin/trades/${sold.id}`);
    expect(s.body.returns).toMatchObject({ priceMove: '40', gap: 'MARGIN_MISSING', netRoiPct: null });
    expect((await lastAlert(sold.id)).body).toContain('+40 points');
    expect((await lastAlert(sold.id)).body).not.toContain('net ROI');
  });
});

describe('opening a trade from the Signals list ("No trades available")', () => {
  it('lists only open trades the member may open, so every listed trade opens', async () => {
    const before = await newSubscriber(30);
    const trade = await publish({ activateOnPublish: true });
    const after = await newSubscriber(30);

    const earlier = await before.client.get('/trades/active');
    expect(earlier.body.trades.map((t: { id: string }) => t.id)).toContain(trade.id);
    expect((await before.client.get(`/trades/${trade.id}`)).status).toBe(200);

    // Joined after it was published: it was listed before this fix, and then would not open.
    const later = await after.client.get('/trades/active');
    expect(later.status).toBe(200);
    expect(later.body.trades.map((t: { id: string }) => t.id)).not.toContain(trade.id);
    for (const listed of later.body.trades as { id: string }[]) {
      expect((await after.client.get(`/trades/${listed.id}`)).status).toBe(200);
    }
  });

  it('a phone re-registering for alerts in a loop no longer blocks its own trade pages', async () => {
    // The limited API allows 20 requests a minute per session.
    const { client } = await newSubscriber(30);
    const cookie = client.cookie as string;
    const headers = { cookie, origin: ctx().origin, 'x-forwarded-for': '203.0.113.77' };
    const base = ctx().limitedApi;
    expect((await fetch(`${base}/auth/me`, { headers })).status).toBe(200);
    const statuses: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      const res = await fetch(`${base}/push/devices`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ token: `ExponentPushToken[loop${i}]`, platform: 'android', deviceLabel: 'Loop test' }),
      });
      statuses.push(res.status);
    }
    expect(statuses).toContain(429);
    // Everything else this session asks for still works.
    expect((await fetch(`${base}/trades/active`, { headers })).status).toBe(200);
    expect((await fetch(`${base}/signals?limit=5`, { headers })).status).toBe(200);
  }, 60_000);
});

describe('reference terms for trades published before this release', () => {
  function backfill(args: string[]) {
    const result = spawnSync('node', ['dist/scripts/backfill-financial-terms.js', ...args], {
      cwd: apiDir,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        DATABASE_URL: ctx().databaseUrl,
        APP_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
        PUBLIC_PERFORMANCE_ENABLED: 'false',
      },
      encoding: 'utf8',
    });
    return { status: result.status, out: `${result.stdout}${result.stderr}` };
  }

  it('dry-runs by default, needs a backup to apply, marks the terms as reference, and runs once', async () => {
    const trade = await closedTrade('BTC/USD', 'BUY', '50000', '50200');
    const cancelled = await publish({ instrumentId: await instrumentId('BTC/USD'), confirmDuplicate: true });
    await act(cancelled, 'CANCEL', { comment: 'Never triggered' });
    // Stand-ins for trades published before instruments had settings.
    await withDb(async (c) => {
      await c.query('BEGIN');
      await c.query('ALTER TABLE trades DISABLE TRIGGER trades_financial_terms_fixed');
      await c.query('UPDATE trades SET financial_terms = NULL WHERE id = ANY($1::uuid[])', [[trade.id, cancelled.id]]);
      await c.query('ALTER TABLE trades ENABLE TRIGGER trades_financial_terms_fixed');
      await c.query('COMMIT');
    });
    const before = await admin().get(`/admin/trades/${trade.id}`);
    expect(before.body.returns).toMatchObject({ gap: 'NO_TERMS', netRoiPct: null, priceMove: '200' });

    const dry = backfill([]);
    expect(dry.status).toBe(0);
    expect(dry.out).toContain('DRY RUN');
    expect((await admin().get(`/admin/trades/${trade.id}`)).body.returns.gap).toBe('NO_TERMS');

    expect(backfill(['--apply']).status).toBe(1);
    const events = async () =>
      withDb(async (c) => Number((await c.query('SELECT count(*)::int AS n FROM signal_events')).rows[0].n));
    const eventsBefore = await events();
    const applied = backfill(['--apply', '--backup-taken']);
    expect(applied.status).toBe(0);
    expect(applied.out).toMatch(/Updated [1-9]\d* trade/);
    expect(await events()).toBe(eventsBefore);

    const after = await admin().get(`/admin/trades/${trade.id}`);
    expect(after.body.returns).toMatchObject({ netRoiPct: '56.1', source: 'REFERENCE_BACKFILL' });
    const terms = await withDb(
      async (c) =>
        (await c.query('SELECT id, financial_terms FROM trades WHERE id = ANY($1::uuid[])', [[trade.id, cancelled.id]]))
          .rows,
    );
    expect(terms.find((r) => r.id === cancelled.id).financial_terms).toBeNull();

    const again = backfill(['--apply', '--backup-taken']);
    expect(again.out).not.toMatch(/Updated [1-9]/);
    const audit = await withDb(async (c) =>
      Number(
        (await c.query("SELECT count(*)::int AS n FROM audit_logs WHERE action = 'FINANCIAL_TERMS_BACKFILLED'")).rows[0]
          .n,
      ),
    );
    expect(audit).toBeGreaterThanOrEqual(1);
  }, 60_000);
  it('leaves trades named with --skip without terms, records them, and refuses a reference that matches no trade', async () => {
    const kept = await closedTrade('BTC/USD', 'BUY', '50000', '50200');
    const left = await closedTrade('BTC/USD', 'SELL', '50000', '49800');
    await withDb(async (c) => {
      await c.query('BEGIN');
      await c.query('ALTER TABLE trades DISABLE TRIGGER trades_financial_terms_fixed');
      await c.query('UPDATE trades SET financial_terms = NULL WHERE id = ANY($1::uuid[])', [[kept.id, left.id]]);
      await c.query('ALTER TABLE trades ENABLE TRIGGER trades_financial_terms_fixed');
      await c.query('COMMIT');
    });

    // A mistyped reference changes nothing, even with --apply.
    const typo = backfill(['--apply', '--backup-taken', '--skip', 'T-99999']);
    expect(typo.status).toBe(1);
    expect(typo.out).toContain('--skip names no published trade: T-99999');
    expect((await admin().get(`/admin/trades/${kept.id}`)).body.returns.gap).toBe('NO_TERMS');
    expect(backfill(['--skip']).status).toBe(1);

    const applied = backfill(['--apply', '--backup-taken', '--skip', String(left.ref).toLowerCase()]);
    expect(applied.status).toBe(0);
    expect(applied.out).toContain(`Skipped on request, left without terms: ${left.ref}`);
    expect((await admin().get(`/admin/trades/${kept.id}`)).body.returns).toMatchObject({
      netRoiPct: '56.1',
      source: 'REFERENCE_BACKFILL',
    });
    expect((await admin().get(`/admin/trades/${left.id}`)).body.returns).toMatchObject({
      gap: 'NO_TERMS',
      netRoiPct: null,
    });
    const audit = await withDb(
      async (c) =>
        (
          await c.query(
            "SELECT metadata FROM audit_logs WHERE action = 'FINANCIAL_TERMS_BACKFILLED' ORDER BY created_at DESC LIMIT 1",
          )
        ).rows[0].metadata,
    );
    expect(audit.skippedOnRequest).toEqual([left.ref]);
    expect(audit.refs).toContain(kept.ref);
    expect(audit.refs).not.toContain(left.ref);
  }, 60_000);
});
