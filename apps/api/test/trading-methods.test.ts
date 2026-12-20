import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { act, admin, instrumentId, newSubscriber, nextEntry, publish, withDb } from './helpers.js';

/*
 * Trading methods: one instrument (BTC/USD) with regular and options trading switched on independently, the options
 * setup kept apart from the regular leverage and brokerage, the method checked on the server, symbols with digits,
 * spaces and punctuation, and the Regular/Options filters. All through the real API and database.
 */

function isoDaysAhead(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

async function instrumentRow(id: string) {
  const res = await admin().get('/admin/instruments');
  return res.body.instruments.find((i: { id: string }) => i.id === id);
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

async function storedTrade(tradeId: string) {
  return withDb(async (c) => {
    const { rows } = await c.query(
      'SELECT instrument_spec, financial_terms, option_right, option_strike, direction FROM trades WHERE id = $1',
      [tradeId],
    );
    return rows[0] as {
      instrument_spec: Record<string, unknown>;
      financial_terms: Record<string, unknown> | null;
      option_right: string | null;
      option_strike: string | null;
      direction: string;
    };
  });
}

/** An instrument as an admin app sends it back, with changes. */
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
    'regularEnabled',
    'optionsEnabled',
    'options',
  ];
  return { ...Object.fromEntries(keys.map((k) => [k, row[k] ?? null])), ...changes };
}

function newInstrument(symbol: string, extra: Record<string, unknown> = {}) {
  return {
    symbol,
    displayName: `${symbol} test instrument`,
    assetClass: 'CRYPTO',
    quoteCurrency: 'USD',
    pricePrecision: 2,
    tickSize: '0.01',
    pointSize: '1',
    defaultTargetPoints: '100',
    defaultStopPoints: '100',
    unitLabel: 'unit',
    active: true,
    sortOrder: 500,
    ...extra,
  };
}

const premiumOptions = {
  exchange: 'TESTVENUE',
  labels: 'CALL_PUT',
  pricePrecision: 2,
  tickSize: '0.5',
  pointSize: '1',
};

describe('BTC/USD: one instrument, regular and options', () => {
  const expiry = isoDaysAhead(11);

  it('has both methods on, options set up apart from its 170x leverage and 0.07% brokerage', async () => {
    const btc = await instrumentRow(await instrumentId('BTC/USD'));
    expect(btc).toMatchObject({
      symbol: 'BTC/USD',
      assetClass: 'CRYPTO',
      regularEnabled: true,
      optionsEnabled: true,
      roiModel: 'LEVERAGED_PRICE_MOVE',
      leverage: '170',
      brokerageRoundTripPct: '0.07',
      options: {
        labels: 'CALL_PUT',
        pricePrecision: 2,
        tickSize: '0.01',
        lotSize: null,
        brokerageModel: null,
        brokerageRoundTripPct: null,
        referenceMargin: null,
      },
    });
    // No second instrument for the options.
    const all = (await admin().get('/admin/instruments')).body.instruments as { symbol: string }[];
    expect(all.filter((i) => i.symbol.toUpperCase().startsWith('BTC/USD'))).toHaveLength(1);
  });

  it('publishes Buy Call, Buy Put, Sell Call and Sell Put, each a contract with the CALL/PUT naming', async () => {
    const id = await instrumentId('BTC/USD');
    const combos = [
      ['BUY', 'CE', 'CALL', '100000'],
      ['BUY', 'PE', 'PUT', '95000'],
      ['SELL', 'CE', 'CALL', '110000'],
      ['SELL', 'PE', 'PUT', '90000'],
    ] as const;
    for (const [direction, right, word, strike] of combos) {
      const premium = 1200 + Math.floor(Math.random() * 500);
      const up = direction === 'BUY' ? 1 : -1;
      const trade = await publish({
        instrumentId: id,
        tradingMethod: 'OPTIONS',
        direction,
        entry: premium,
        targets: [String(premium + up * 200)],
        stopLoss: String(premium - up * 150),
        option: { expiry, strike, right },
      });
      expect(trade).toMatchObject({ tradingMethod: 'OPTIONS', option: { strike, right, labels: 'CALL_PUT' } });
      const alert = await lastAlert(trade.id);
      expect(alert.title).toContain(`OPTIONS ${direction}`);
      expect(alert.body.split('\n')[0]).toBe(`BTC/USD ${strike} ${word}`);
      const row = await storedTrade(trade.id);
      // Side and call/put are stored apart.
      expect(row.direction).toBe(direction);
      expect(row.option_right).toBe(right);
      expect(row.instrument_spec).toMatchObject({
        tradingMethod: 'OPTIONS',
        optionLabels: 'CALL_PUT',
        symbol: 'BTC/USD',
      });
      // Never the regular 170x or 0.07%: options terms, with nothing configured yet.
      expect(row.financial_terms).toMatchObject({
        roiModel: 'OPTION_PREMIUM',
        leverage: null,
        brokerageModel: null,
        brokerageRoundTripPct: null,
        lotSize: null,
        referenceMargin: null,
      });
    }
  });

  it('a regular BTC/USD trade still uses 170x and 0.07%', async () => {
    const trade = await publish({ instrumentId: await instrumentId('BTC/USD'), tradingMethod: 'REGULAR' });
    expect(trade.tradingMethod).toBe('REGULAR');
    expect(trade.option).toBeNull();
    const row = await storedTrade(trade.id);
    expect(row.financial_terms).toMatchObject({
      roiModel: 'LEVERAGED_PRICE_MOVE',
      leverage: '170',
      brokerageRoundTripPct: '0.07',
    });
    expect(row.instrument_spec).toMatchObject({ tradingMethod: 'REGULAR' });
  });

  it('an options return without options charges or margin is unavailable, never zero and never leveraged', async () => {
    const id = await instrumentId('BTC/USD');
    const premium = 2000 + Math.floor(Math.random() * 500);
    const bought = await publish({
      instrumentId: id,
      tradingMethod: 'OPTIONS',
      direction: 'BUY',
      entry: premium,
      targets: [String(premium + 400)],
      stopLoss: String(premium - 300),
      option: { expiry, strike: '101000', right: 'CE' },
    });
    const activated = await act(bought, 'ACTIVATE');
    const closed = await act(activated.body.trade, 'CLOSE', {
      exitPrice: String(premium + 400),
      basis: 'HYPOTHETICAL_OUTCOME',
      reason: 'MANUAL',
      confirm: true,
    });
    expect(closed.status).toBe(201);
    const detail = await admin().get(`/admin/trades/${bought.id}`);
    expect(detail.body.returns).toMatchObject({ model: 'OPTION_PREMIUM', leverage: null, netRoiPct: null });
    expect(detail.body.returns.gap).toBe('BROKERAGE_MISSING');
  });

  it('refuses a method the instrument does not support, and a contract on a regular trade', async () => {
    const gold = await instrumentId('XAU/USD');
    const btc = await instrumentId('BTC/USD');
    const option = { expiry, strike: '100000', right: 'CE' };
    await expect(publish({ instrumentId: gold, tradingMethod: 'OPTIONS', option })).rejects.toThrow(
      /not set up for options trading/,
    );
    await expect(publish({ instrumentId: btc, tradingMethod: 'REGULAR', option })).rejects.toThrow(
      /regular trade takes no option contract/,
    );
    await expect(publish({ instrumentId: btc, tradingMethod: 'OPTIONS' })).rejects.toThrow(/expiry, the strike/);
    // The strike is a price of the underlying: two decimals on BTC/USD.
    await expect(
      publish({ instrumentId: btc, tradingMethod: 'OPTIONS', option: { ...option, strike: '100000.125' } }),
    ).rejects.toThrow(/decimal/i);
  });

  it('a retried publish with the same key gives the same options trade', async () => {
    const body = {
      instrumentId: await instrumentId('BTC/USD'),
      tradingMethod: 'OPTIONS',
      direction: 'SELL',
      entryType: 'SINGLE',
      entryLow: '1500',
      entryHigh: '1500',
      targets: ['1300'],
      stopLoss: '1650',
      option: { expiry, strike: '120000', right: 'PE' },
      idempotencyKey: randomUUID(),
      activateOnPublish: false,
      confirmDuplicate: true,
    };
    const first = await admin().post('/admin/signals', body);
    const second = await admin().post('/admin/signals', body);
    expect(first.status).toBe(201);
    expect(second.body.trade.id).toBe(first.body.trade.id);
    expect(second.body.replayed).toBe(true);
  });

  it('lists the expiries already used, for the composer, and filters trades by method', async () => {
    const btc = await instrumentRow(await instrumentId('BTC/USD'));
    expect(btc.optionExpiries).toContain(expiry);
    const options = await admin().get('/admin/trades?method=OPTIONS&symbol=BTC%2FUSD&pageSize=100');
    expect(options.status).toBe(200);
    expect(options.body.trades.length).toBeGreaterThan(0);
    expect(options.body.trades.every((t: { option: unknown }) => t.option !== null)).toBe(true);
    const regular = await admin().get('/admin/trades?method=REGULAR&symbol=BTC%2FUSD&pageSize=100');
    expect(regular.body.trades.every((t: { option: unknown }) => t.option === null)).toBe(true);
  });
});

describe('switching methods on and off', () => {
  const symbol = `TM${randomBytes(2).toString('hex').toUpperCase()}/USD`;
  let id = '';
  const expiry = isoDaysAhead(5);

  it('an instrument gets options with their own charges; the regular settings are untouched', async () => {
    const created = await admin().post(
      '/admin/instruments',
      newInstrument(symbol, {
        roiModel: 'LEVERAGED_PRICE_MOVE',
        leverage: '50',
        brokerageModel: 'PERCENT',
        brokerageRoundTripPct: '0.05',
        optionsEnabled: true,
        options: { ...premiumOptions, brokerageModel: 'PERCENT', brokerageRoundTripPct: '1', lotSize: '1' },
      }),
    );
    expect(created.status).toBe(201);
    id = created.body.id;
    expect(created.body).toMatchObject({
      regularEnabled: true,
      optionsEnabled: true,
      leverage: '50',
      brokerageRoundTripPct: '0.05',
      options: { exchange: 'TESTVENUE', brokerageRoundTripPct: '1', lotSize: '1' },
    });
    const version = created.body.financialConfigVersion;
    // Changing the options charges moves the version once and leaves the regular charges as they were.
    const changed = await admin().req(
      'PUT',
      `/admin/instruments/${id}`,
      editable(created.body, { options: { ...created.body.options, brokerageRoundTripPct: '2' } }),
    );
    expect(changed.status).toBe(200);
    expect(changed.body.financialConfigVersion).toBe(version + 1);
    expect(changed.body).toMatchObject({ leverage: '50', brokerageRoundTripPct: '0.05' });
    expect(changed.body.options.brokerageRoundTripPct).toBe('2');
  });

  it('an options trade keeps its terms; switching options off stops new ones but not the open trade', async () => {
    const trade = await publish({
      instrumentId: id,
      tradingMethod: 'OPTIONS',
      direction: 'BUY',
      entry: 100,
      targets: ['120'],
      stopLoss: '90',
      option: { expiry, strike: '5000', right: 'CE' },
    });
    expect((await storedTrade(trade.id)).financial_terms).toMatchObject({
      roiModel: 'OPTION_PREMIUM',
      brokerageRoundTripPct: '2',
      leverage: null,
    });
    const row = await instrumentRow(id);
    const off = await admin().req('PUT', `/admin/instruments/${id}`, editable(row, { optionsEnabled: false }));
    expect(off.status).toBe(200);
    expect(off.body.optionsEnabled).toBe(false);
    // The setup is kept for switching back on.
    expect(off.body.options.brokerageRoundTripPct).toBe('2');
    await expect(
      publish({
        instrumentId: id,
        tradingMethod: 'OPTIONS',
        entry: 100,
        targets: ['120'],
        stopLoss: '90',
        option: { expiry, strike: '5100', right: 'CE' },
      }),
    ).rejects.toThrow(/not set up for options trading/);
    // The open trade carries on, with the terms it was published with.
    const activated = await act(trade, 'ACTIVATE');
    const closed = await act(activated.body.trade, 'CLOSE', {
      exitPrice: '120',
      basis: 'HYPOTHETICAL_OUTCOME',
      reason: 'MANUAL',
      confirm: true,
    });
    expect(closed.status).toBe(201);
    const detail = await admin().get(`/admin/trades/${trade.id}`);
    expect(detail.body.returns).toMatchObject({ model: 'OPTION_PREMIUM', grossRoiPct: '20', netRoiPct: '18' });
  });

  it('an active instrument keeps at least one method, and options need a premium setup', async () => {
    const row = await instrumentRow(id);
    const none = await admin().req(
      'PUT',
      `/admin/instruments/${id}`,
      editable(row, { regularEnabled: false, optionsEnabled: false }),
    );
    expect(none.status).toBe(422);
    expect(none.body.error.message).toMatch(/regular or options/);
    const noSetup = await admin().post(
      '/admin/instruments',
      newInstrument(`NS${randomBytes(2).toString('hex').toUpperCase()}`, { optionsEnabled: true }),
    );
    expect(noSetup.status).toBe(422);
    // Options-only: no regular levels needed.
    const optionsOnly = await admin().post(
      '/admin/instruments',
      newInstrument(`OO${randomBytes(2).toString('hex').toUpperCase()}`, {
        defaultTargetPoints: null,
        defaultStopPoints: null,
        regularEnabled: false,
        optionsEnabled: true,
        options: premiumOptions,
      }),
    );
    expect(optionsOnly.status).toBe(201);
    await expect(publish({ instrumentId: optionsOnly.body.id, tradingMethod: 'REGULAR' })).rejects.toThrow(
      /not set up for regular trading/,
    );
    // Regular trading needs its levels.
    const noLevels = await admin().post(
      '/admin/instruments',
      newInstrument(`NL${randomBytes(2).toString('hex').toUpperCase()}`, {
        defaultTargetPoints: null,
        defaultStopPoints: null,
      }),
    );
    expect(noLevels.status).toBe(422);
  });

  it('takes back the row it returned, upcoming expiries included, and still refuses unknown fields', async () => {
    const row = (await admin().get('/admin/instruments')).body.instruments.find(
      (i: { id: string }) => i.id === id,
    ) as Record<string, unknown>;
    expect(Array.isArray(row.optionExpiries)).toBe(true);
    const { id: _i, archivedAt: _a, tradeCount: _t, financialConfigVersion: _v, ...asReturned } = row;
    const saved = await admin().req('PUT', `/admin/instruments/${id}`, asReturned);
    expect(saved.status).toBe(200);
    const unknown = await admin().req('PUT', `/admin/instruments/${id}`, { ...asReturned, colour: 'red' });
    expect(unknown.status).toBe(422);
  });

  it('the database refuses an active instrument with no method, whatever the app did', async () => {
    await withDb(async (c) => {
      await expect(
        c.query('UPDATE instruments SET regular_enabled = false, options_enabled = false WHERE id = $1', [id]),
      ).rejects.toThrow(/instruments_method_enabled/);
    });
  });
});

describe('symbols with digits, spaces and punctuation', () => {
  const tag = randomBytes(2).toString('hex').toUpperCase();
  const symbols = [
    `NIFTY 50 ${tag}`,
    `S&P 500 ${tag}`,
    `BRK.B${tag}`,
    `BTC-USDT${tag}`,
    `BTC_USDT${tag}`,
    `1000PEPE${tag}`,
    `US30.${tag}`,
    `NAS100-${tag}`,
  ];
  const created: Record<string, string> = {};

  it('are accepted and kept exactly as typed', async () => {
    for (const symbol of symbols) {
      const res = await admin().post('/admin/instruments', newInstrument(symbol));
      expect(res.status, `${symbol}: ${JSON.stringify(res.body)}`).toBe(201);
      expect(res.body.symbol).toBe(symbol);
      created[symbol] = res.body.id;
    }
    // Spaces at the ends and doubled inside are tidied, nothing else.
    const tidy = await admin().post('/admin/instruments', newInstrument(`  US  100 ${tag} `));
    expect(tidy.status).toBe(201);
    expect(tidy.body.symbol).toBe(`US 100 ${tag}`);
  });

  it('a duplicate in another case or spacing is refused, naming the existing instrument', async () => {
    const res = await admin().post('/admin/instruments', newInstrument(`nifty  50 ${tag.toLowerCase()}`));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SYMBOL_EXISTS');
    expect(res.body.error.message).toContain(`NIFTY 50 ${tag}`);
    // The database enforces the same, so two requests at once cannot both get through.
    await withDb(async (c) => {
      await expect(
        c.query('UPDATE instruments SET symbol = $1 WHERE id = $2', [`s&p 500 ${tag}`, created[`BRK.B${tag}`]]),
      ).rejects.toThrow(/instruments_symbol_normalized_key/);
    });
  });

  it('control and invisible characters are refused, in the symbol and the name', async () => {
    expect((await admin().post('/admin/instruments', newInstrument(`AB\u0007${tag}`))).status).toBe(422);
    expect((await admin().post('/admin/instruments', newInstrument(`AB<${tag}>`))).status).toBe(422);
    const hidden = await admin().post('/admin/instruments', {
      ...newInstrument(`ZW${tag}`),
      displayName: `Zero\u200Bwidth`,
    });
    expect(hidden.status).toBe(422);
    await withDb(async (c) => {
      await expect(
        c.query("UPDATE instruments SET display_name = E'bad\\x01name' WHERE id = $1", [created[`BRK.B${tag}`]]),
      ).rejects.toThrow(/instruments_display_name_safe/);
    });
  });

  it('trades on them can be filtered and searched, with the symbol safely in the address', async () => {
    const symbol = `S&P 500 ${tag}`;
    const member = await newSubscriber(30);
    const trade = await publish({ instrumentId: created[symbol], entry: nextEntry() });
    expect(trade.symbol).toBe(symbol);
    const bySymbol = await member.client.get(`/trades/history?symbols=${encodeURIComponent(symbol)}&pageSize=50`);
    expect(bySymbol.status).toBe(200);
    expect(bySymbol.body.trades.map((t: { id: string }) => t.id)).toContain(trade.id);
    // Searching by letters and digits only finds it too.
    const search = await admin().get(`/admin/trades?q=${encodeURIComponent(`sp500${tag.toLowerCase()}`)}&pageSize=50`);
    expect(search.body.trades.map((t: { id: string }) => t.id)).toContain(trade.id);
    const signals = await member.client.get(`/signals?symbols=${encodeURIComponent(symbol)}`);
    expect(signals.status).toBe(200);
  });
});

describe('options trials stay with administrators', () => {
  it('a trial Buy Call is not shown to subscribers and is in no record', async () => {
    const member = await newSubscriber(30);
    const trial = await publish({
      instrumentId: await instrumentId('BTC/USD'),
      tradingMethod: 'OPTIONS',
      publishMode: 'TRIAL',
      entry: 900,
      targets: ['1000'],
      stopLoss: '850',
      option: { expiry: isoDaysAhead(6), strike: '99000', right: 'CE' },
    });
    expect((await member.client.get(`/trades/${trial.id}`)).status).toBe(404);
    const listed = await member.client.get('/trades/history?method=OPTIONS&pageSize=100');
    expect(listed.body.trades.map((t: { id: string }) => t.id)).not.toContain(trial.id);
  });
});
