import { describe, expect, it } from 'vitest';
import {
  alertPrefix,
  composeSignal,
  fillTargetOffsets,
  followEntryCorrection,
  POSITIONAL_RISK_NOTE,
  POSITIONAL_TRADE_DISCLAIMER,
  previewSignalEvent,
  publishSignalSchema,
  signalFieldsSchema,
  STANDARD_TRADE_DISCLAIMER,
  TRADE_DISCLAIMER_VERSION,
  targetOffset,
  targetOffsets,
  targetsForEntry,
  tradeDisclaimer,
  withAlertPrefix,
  withDefaultTargets,
  type Direction,
  type InstrumentSpec,
  type ManualTargets,
} from '../src/index.js';
import { FICTIONAL, XAU } from './fixtures.js';

/** What the composer does on each keystroke in the entry field, when the levels were typed by hand. */
function typeEntry(
  state: { entry: string; targets: string[]; offsets: (string | null)[] },
  entry: string,
): { entry: string; targets: string[]; offsets: (string | null)[] } {
  return { ...state, entry, targets: targetsForEntry(entry, state.targets, state.offsets) };
}

describe('targets follow a manually entered entry price', () => {
  it('the acceptance example: entry 100 → 110 moves 130, 160 and 200 to 140, 170 and 210', () => {
    const targets = ['130', '160', '200'];
    const offsets = targetOffsets('100', targets);
    expect(offsets).toEqual(['30', '60', '100']);
    expect(targetsForEntry('110', targets, offsets)).toEqual(['140', '170', '210']);
  });

  it('works for a SELL: targets below the entry keep their (negative) distance', () => {
    const targets = ['1980', '1950'];
    const offsets = targetOffsets('2000', targets);
    expect(offsets).toEqual(['-20', '-50']);
    expect(targetsForEntry('1990', targets, offsets)).toEqual(['1970', '1940']);
    expect(targetsForEntry('2012.5', targets, offsets)).toEqual(['1992.5', '1962.5']);
  });

  it('moves down as well as up', () => {
    const offsets = targetOffsets('110', ['140', '170']);
    expect(targetsForEntry('95', ['140', '170'], offsets)).toEqual(['125', '155']);
  });

  it('is exact with decimals: no floating-point residue', () => {
    const offsets = targetOffsets('0.1', ['0.3']);
    expect(offsets).toEqual(['0.2']);
    expect(targetsForEntry('0.2', ['0.3'], offsets)).toEqual(['0.4']);
    const gold = targetOffsets('3301.25', ['3310.75', '3290.05']);
    expect(targetsForEntry('3299.99', ['3310.75', '3290.05'], gold)).toEqual(['3309.49', '3288.79']);
  });

  it('keeps the precision that was typed', () => {
    const offsets = targetOffsets('100.00', ['130.50']);
    expect(targetsForEntry('110.00', ['130.50'], offsets)).toEqual(['140.50']);
  });

  it('never drifts, however many times the entry changes', () => {
    let state = { entry: '100', targets: ['130', '160', '200'], offsets: targetOffsets('100', ['130', '160', '200']) };
    for (let i = 0; i < 500; i++) {
      for (const keystroke of ['1', '11', '110', '110.', '110.3', '110.33', '']) state = typeEntry(state, keystroke);
      state = typeEntry(state, i % 2 === 0 ? '99.99' : '100');
    }
    expect(typeEntry(state, '100').targets).toEqual(['130', '160', '200']);
    expect(typeEntry(state, '110').targets).toEqual(['140', '170', '210']);
  });

  it('a target typed by hand gets a new distance, measured from what was typed', () => {
    let state = { entry: '100', targets: ['130', '160', '200'], offsets: targetOffsets('100', ['130', '160', '200']) };
    state = typeEntry(state, '110');
    // The administrator moves target 2 to 175 while the entry reads 110.
    state.targets[1] = '175';
    state.offsets[1] = targetOffset('110', '175');
    expect(state.offsets[1]).toBe('65');
    state = typeEntry(state, '100');
    expect(state.targets).toEqual(['130', '165', '200']);
  });

  it('leaves targets alone while the entry is empty or half typed, and empty targets stay empty', () => {
    const targets = ['130', '', '200'];
    const offsets = targetOffsets('100', targets);
    expect(offsets).toEqual(['30', null, '100']);
    for (const entry of ['', ' ', '-', '110.', '.5', 'abc', '1e3', '1,10']) {
      expect(targetsForEntry(entry, targets, offsets)).toEqual(targets);
    }
    expect(targetsForEntry('110', targets, offsets)).toEqual(['140', '', '210']);
  });

  it('targets typed before the entry are tied to it once the entry is settled, not on each keystroke', () => {
    const targets = ['130', '160', ''];
    let offsets = targetOffsets('', targets);
    expect(offsets).toEqual([null, null, null]);
    // Typing "100" one key at a time moves nothing: there is no distance yet.
    for (const entry of ['1', '10', '100']) expect(targetsForEntry(entry, targets, offsets)).toEqual(targets);
    offsets = fillTargetOffsets('100', targets, offsets);
    expect(offsets).toEqual(['30', '60', null]);
    expect(targetsForEntry('110', targets, offsets)).toEqual(['140', '170', '']);
    // A distance that already exists is kept, not measured again from a moved target.
    expect(fillTargetOffsets('110', ['140', '170', ''], offsets)).toEqual(['30', '60', null]);
  });

  it('never touches the stop-loss: it is not an input, and the composed signal keeps it as typed', () => {
    const targets = targetsForEntry('3310', ['3330', '3360'], targetOffsets('3300', ['3330', '3360']));
    const composed = composeSignal(
      {
        direction: 'BUY',
        entryType: 'SINGLE',
        entryLow: '3310',
        entryHigh: '',
        custom: true,
        targets,
        stopLoss: '3280',
      },
      XAU,
    );
    expect(composed.targets).toEqual(['3340', '3370']);
    expect(composed.stopLoss).toBe('3280');
  });

  it('moved targets on a coarse tick stay on the tick when the entry is on it, and off-tick entries are flagged', () => {
    const offsets = targetOffsets('100', ['101.5', '103']);
    const onTick = targetsForEntry('102.5', ['101.5', '103'], offsets);
    expect(onTick).toEqual(['104.0', '105.5']);
    const ok = composeSignal(
      {
        direction: 'BUY',
        entryType: 'SINGLE',
        entryLow: '102.5',
        entryHigh: '',
        custom: true,
        targets: onTick,
        stopLoss: '100',
      },
      FICTIONAL,
    );
    expect(ok.issues).toEqual([]);
    const off = composeSignal(
      {
        direction: 'BUY',
        entryType: 'SINGLE',
        entryLow: '102.3',
        entryHigh: '',
        custom: true,
        targets: targetsForEntry('102.3', ['101.5', '103'], offsets),
        stopLoss: '100',
      },
      FICTIONAL,
    );
    expect(off.issues.length).toBeGreaterThan(0);
  });
});

describe('manual targets start from the instrument defaults', () => {
  /** Two default targets, as BTC/USD has: 150 and 220 points, 1 point = 1 USD. */
  const TWO: InstrumentSpec = { ...XAU, symbol: 'BTC/USD', defaultTarget2Points: '220' };
  type State = ManualTargets & { entry: string };
  const blank: State = { entry: '', targets: ['', '', ''], offsets: [null, null, null], sources: [null, null, null] };

  /** What the composer does on each keystroke in the entry field, in manual mode. */
  function typeEntry(s: State, entry: string, spec: InstrumentSpec = TWO, direction: Direction = 'BUY'): State {
    const moved = targetsForEntry(entry, s.targets, s.offsets);
    const next = withDefaultTargets({ spec, direction, entry, targets: moved, offsets: s.offsets, sources: s.sources });
    return { entry, ...(next ?? { targets: moved, offsets: s.offsets, sources: s.sources }) };
  }
  /** What the composer does when a target is typed. */
  function typeTarget(s: State, i: number, value: string): State {
    const targets = [...s.targets];
    const offsets = [...s.offsets];
    const sources = [...s.sources];
    targets[i] = value;
    offsets[i] = targetOffset(s.entry, value);
    sources[i] = 'typed';
    return { ...s, targets, offsets, sources };
  }

  it('fills Target 1 and Target 2 from the entry, and leaves a target with no default empty', () => {
    const s = typeEntry(blank, '3300');
    expect(s.targets).toEqual(['3450', '3520', '']);
    expect(s.sources).toEqual(['default', 'default', null]);
    expect(s.offsets).toEqual(['150', '220', null]);
  });

  it('keeps up with every keystroke of the entry, with nothing left over from the way there', () => {
    let s = blank;
    for (const entry of ['3', '33', '330', '3300']) s = typeEntry(s, entry);
    expect(s.targets).toEqual(['3450', '3520', '']);
    s = typeEntry(s, '');
    expect(s.targets).toEqual(['3450', '3520', '']);
    s = typeEntry(s, '3310');
    expect(s.targets).toEqual(['3460', '3530', '']);
  });

  it('a SELL fills below the entry, and changing the direction moves targets not typed by hand', () => {
    const sell = typeEntry(blank, '3300', TWO, 'SELL');
    expect(sell.targets).toEqual(['3150', '3080', '']);
    const buy = typeEntry(sell, '3300', TWO, 'BUY');
    expect(buy.targets).toEqual(['3450', '3520', '']);
  });

  it('is exact with decimals and keeps the precision that was typed', () => {
    expect(typeEntry(blank, '3300.50').targets).toEqual(['3450.50', '3520.50', '']);
    // One point is ten quote units: 15 points below 2000.5 is 1850.5.
    expect(typeEntry(blank, '2000.5', FICTIONAL, 'SELL').targets).toEqual(['1850.5', '', '']);
  });

  it('a target typed over keeps its own distance; the others keep the default', () => {
    let s = typeEntry(blank, '3300');
    s = typeTarget(s, 1, '3600');
    s = typeEntry(s, '3310');
    expect(s.targets).toEqual(['3460', '3610', '']);
    expect(s.sources).toEqual(['default', 'typed', null]);
    // Changing the direction moves only what was not typed by hand.
    expect(typeEntry(s, '3310', TWO, 'SELL').targets).toEqual(['3160', '3610', '']);
  });

  it('a target emptied on purpose stays empty', () => {
    let s = typeEntry(blank, '3300');
    s = typeTarget(s, 1, '');
    s = typeEntry(s, '3310');
    expect(s.targets).toEqual(['3460', '', '']);
  });

  it('never fills over a price that is already there, such as one saved before this existed', () => {
    const saved: State = {
      entry: '',
      targets: ['3500', '', ''],
      offsets: [null, null, null],
      sources: [null, null, null],
    };
    expect(typeEntry(saved, '3300').targets).toEqual(['3500', '3520', '']);
  });

  it('switching to an instrument without a Target 2 default empties the filled-in Target 2', () => {
    const s = typeEntry(typeEntry(blank, '3300'), '3300', XAU);
    expect(s.targets).toEqual(['3450', '', '']);
    expect(s.sources).toEqual(['default', null, null]);
  });

  it('waits for an instrument, a direction and a plain number', () => {
    const base = { targets: ['', '', ''], offsets: [null, null, null], sources: [null, null, null] };
    expect(withDefaultTargets({ ...base, spec: undefined, direction: 'BUY', entry: '3300' })).toBeNull();
    expect(withDefaultTargets({ ...base, spec: TWO, direction: null, entry: '3300' })).toBeNull();
    expect(withDefaultTargets({ ...base, spec: TWO, direction: 'BUY', entry: '3300.' })).toBeNull();
    // Nothing changes on a second pass, so the form settles.
    const once = typeEntry(blank, '3300');
    expect(withDefaultTargets({ ...once, spec: TWO, direction: 'BUY' })).toBeNull();
  });

  it('the filled-in levels are the same as the automatic ones, so they pass the same checks', () => {
    const s = typeEntry(blank, '3300');
    const manual = composeSignal(
      {
        direction: 'BUY',
        entryType: 'SINGLE',
        entryLow: '3300',
        entryHigh: '',
        custom: true,
        targets: s.targets,
        stopLoss: '3120',
      },
      TWO,
    );
    const auto = composeSignal(
      {
        direction: 'BUY',
        entryType: 'SINGLE',
        entryLow: '3300',
        entryHigh: '',
        custom: false,
        targets: [],
        stopLoss: '',
      },
      TWO,
    );
    expect(manual.issues).toEqual([]);
    expect(manual.targets).toEqual(auto.targets);
  });
});

describe('correcting the entry of a trade that is waiting for it', () => {
  const trade = {
    entryLow: '100',
    targets: [
      { index: 1, price: '130' },
      { index: 2, price: '160' },
      { index: 3, price: '200' },
    ],
  };
  const offsets = targetOffsets(
    '100',
    trade.targets.map((t) => t.price),
  );

  it('fills the target corrections in for the new entry', () => {
    expect(followEntryCorrection(trade, '110', {}, offsets)).toEqual({ 1: '140', 2: '170', 3: '210' });
  });

  it('clearing the entry correction clears the target corrections too: nothing unchanged is sent', () => {
    const moved = followEntryCorrection(trade, '110', {}, offsets);
    expect(followEntryCorrection(trade, '', moved, offsets)).toEqual({ 1: '', 2: '', 3: '' });
    expect(followEntryCorrection(trade, '100', moved, offsets)).toEqual({ 1: '', 2: '', 3: '' });
  });

  it('a target corrected by hand keeps its own distance', () => {
    const own = [offsets[0] ?? null, targetOffset('100', '165'), offsets[2] ?? null];
    expect(followEntryCorrection(trade, '110', { 2: '165' }, own)).toEqual({ 1: '140', 2: '175', 3: '210' });
  });
});

describe('alert labels for positional and trial trades', () => {
  it('says the trade type first for a regular trade', () => {
    expect(alertPrefix({ tradeType: 'SWING' })).toBe('SWING · ');
    expect(withAlertPrefix('BUY GOLD', { tradeType: 'SCALPING', category: 'REGULAR' })).toBe('SCALPING · BUY GOLD');
  });

  it('labels a positional trade POSITIONAL, and never adds priority by itself', () => {
    expect(withAlertPrefix('BUY GOLD', { tradeType: 'SWING', category: 'POSITIONAL' })).toBe('POSITIONAL · BUY GOLD');
    expect(alertPrefix({ category: 'POSITIONAL' })).not.toMatch(/PRIORITY/);
  });

  it('marks trials TRIAL first, and applying the label twice changes nothing', () => {
    const trade = { tradeType: 'INTRADAY' as const, category: 'POSITIONAL' as const, publishMode: 'TRIAL' as const };
    const once = withAlertPrefix('SELL XAU/USD', trade);
    expect(once).toBe('TRIAL · POSITIONAL · SELL XAU/USD');
    expect(withAlertPrefix(once, trade)).toBe(once);
    expect(alertPrefix({ tradeType: 'INTRADAY', publishMode: 'LIVE' })).toBe('INTRADAY · ');
  });

  it('the composer preview carries the same label and marks the card', () => {
    const composed = composeSignal(
      {
        direction: 'BUY',
        entryType: 'SINGLE',
        entryLow: '3300',
        entryHigh: '',
        custom: false,
        targets: [],
        stopLoss: '',
      },
      XAU,
    );
    const event = previewSignalEvent({
      spec: XAU,
      direction: 'BUY',
      composed,
      priority: 'NORMAL',
      commentary: '',
      template: { title: 'BUY {{instrument}}', body: 'Entry {{entry}}' },
      tradeType: 'SWING',
      category: 'POSITIONAL',
      publishMode: 'TRIAL',
    });
    expect(event?.title).toBe('TRIAL · POSITIONAL · BUY XAU/USD');
    expect(event?.payload.tradeCategory).toBe('POSITIONAL');
    expect(event?.payload.trial).toBe(true);
    expect(event?.priority).toBe('NORMAL');
  });
});

describe('the trade disclaimer', () => {
  it('is the standard text for a regular trade, and the standard plus the positional text for a positional one', () => {
    expect(tradeDisclaimer('REGULAR').paragraphs).toEqual([STANDARD_TRADE_DISCLAIMER]);
    expect(tradeDisclaimer(undefined).paragraphs).toEqual([STANDARD_TRADE_DISCLAIMER]);
    expect(tradeDisclaimer('POSITIONAL').paragraphs).toEqual([STANDARD_TRADE_DISCLAIMER, POSITIONAL_TRADE_DISCLAIMER]);
  });

  it('carries its version, so a support conversation can say which wording someone saw', () => {
    expect(tradeDisclaimer('POSITIONAL').version).toBe(TRADE_DISCLAIMER_VERSION);
    expect(TRADE_DISCLAIMER_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('makes no claim about regulatory status', () => {
    const all = [STANDARD_TRADE_DISCLAIMER, POSITIONAL_TRADE_DISCLAIMER, POSITIONAL_RISK_NOTE].join(' ');
    expect(all).not.toMatch(/regulat|licen[cs]ed|registered|approved|authori[sz]ed|SEBI|\bSEC\b|FCA|verified/i);
  });
});

describe('the publishing contract', () => {
  const base = {
    instrumentId: '6b1f0a52-4f55-4b8e-9d10-222222222222',
    direction: 'BUY',
    entryType: 'SINGLE',
    entryLow: '3300',
    entryHigh: '3300',
    targets: ['3330'],
    stopLoss: '3280',
  };

  it('defaults to a regular, live trade: an older app that sends neither publishes exactly as before', () => {
    const parsed = signalFieldsSchema.parse(base);
    expect(parsed.category).toBe('REGULAR');
    expect(parsed.publishMode).toBe('LIVE');
    expect(parsed.priority).toBe('NORMAL');
  });

  it('keeps the three classifications independent', () => {
    const parsed = signalFieldsSchema.parse({
      ...base,
      category: 'POSITIONAL',
      priority: 'PRIORITY',
      publishMode: 'TRIAL',
    });
    expect([parsed.category, parsed.priority, parsed.publishMode, parsed.tradeType]).toEqual([
      'POSITIONAL',
      'PRIORITY',
      'TRIAL',
      'INTRADAY',
    ]);
  });

  it('has no other category or mode: nothing like "verified" can be published', () => {
    expect(signalFieldsSchema.safeParse({ ...base, category: 'VERIFIED' }).success).toBe(false);
    expect(signalFieldsSchema.safeParse({ ...base, publishMode: 'HYPOTHETICAL' }).success).toBe(false);
  });

  it('accepts the trial a live trade is based on only as an id', () => {
    const key = '6b1f0a52-4f55-4b8e-9d10-333333333333';
    expect(publishSignalSchema.safeParse({ ...base, idempotencyKey: key, basedOnTrialId: 'TT-0001' }).success).toBe(
      false,
    );
    expect(publishSignalSchema.safeParse({ ...base, idempotencyKey: key, basedOnTrialId: key }).success).toBe(true);
  });
});
