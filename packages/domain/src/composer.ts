import { canon, type Dec, type DecimalString, isDecimalLiteral, toDec } from './decimal.js';
import type { AdminTradeDetail, FeedEvent } from './dto.js';
import {
  hasDefaultLevels,
  type InstrumentSpec,
  isOptionsSpec,
  type Issue,
  pointsToPriceDistance,
} from './instrument.js';
import { entryMoneyLabel, moneyLabel } from './lifecycle.js';
import { type CalculationBasis, type ClosureResult, computeClosureResult } from './pnl.js';
import {
  type CalculatedLevels,
  calculateLevels,
  type Direction,
  type EntryLevels,
  type EntryType,
  rangeEntry,
  type RiskSummary,
  riskSummary,
  singleEntry,
  validateEntryAndTargets,
  validateSignalLevels,
} from './signal.js';
import type { Priority } from './status.js';
import {
  canonicalContract,
  type OptionContract,
  optionInstrumentLabel,
  type OptionRight,
  optionSignalAlert,
  validateOptionContract,
} from './options.js';
import { renderTemplateText, type TemplateKind } from './templates.js';
import { type PublishMode, type TradeCategory, type TradeType, withAlertPrefix } from './trade-type.js';

/**
 * What an administrator sees before anything is sent. Every client uses this, so the web and the phone
 * cannot disagree about a level. The server recalculates and has the final say.
 */

export interface ComposerFields {
  direction: Direction | null;
  entryType: EntryType;
  entryLow: string;
  entryHigh: string;
  /** False uses the instrument's configured distances. */
  custom: boolean;
  targets: readonly string[];
  stopLoss: string;
  /**
   * A range announced ahead: no target or stop-loss now; they are set when the trade is activated. Ignored for a
   * single price, which always carries its levels.
   */
  levelsLater?: boolean;
  /**
   * Options trades only: the contract. Call or put is chosen with the side (Buy Call, Sell Put...), the expiry and
   * strike after it. Typed as text; checked here and again on the server.
   */
  option?: { expiry: string; strike: string; right: OptionRight | null } | null;
}

export interface ComposedSignal {
  entry: EntryLevels | null;
  auto: CalculatedLevels | null;
  targets: string[];
  stopLoss: string;
  issues: Issue[];
  risk: RiskSummary | null;
  /** True for an upcoming range trade: published with its entry zone only. */
  upcoming: boolean;
  /** The contract to publish, for an options trade whose contract is complete and valid. */
  option: OptionContract | null;
  /** True when the levels are the ones typed: chosen by hand, or a setup without default distances. */
  manual: boolean;
}

/** Levels are typed by hand when chosen so, and always on a setup with no default distances. */
export function levelsAreManual(form: Pick<ComposerFields, 'custom'>, spec: InstrumentSpec | undefined): boolean {
  return form.custom || (spec !== undefined && !hasDefaultLevels(spec));
}

/**
 * The first field still to fill in, in the order the composer shows them: the side, then for options the expiry and
 * the strike, then the entry and the levels. Used to guide the cursor without ever skipping one.
 */
export function firstIncompleteField(
  form: ComposerFields,
  spec: InstrumentSpec | undefined,
  composed: ComposedSignal,
): string | null {
  if (!spec) return 'instrument';
  const options = isOptionsSpec(spec);
  if (!form.direction || (options && !form.option?.right)) return 'direction';
  const issues = composed.issues;
  const blocked = (field: string) => issues.some((i) => i.field === field);
  if (options) {
    if (!form.option?.expiry.trim() || blocked('option.expiry')) return 'option.expiry';
    if (!form.option?.strike.trim() || blocked('option.strike')) return 'option.strike';
  }
  if (!form.entryLow.trim() || blocked('entryLow')) return 'entryLow';
  if (form.entryType === 'RANGE' && (!form.entryHigh.trim() || blocked('entryHigh'))) return 'entryHigh';
  if (composed.upcoming) return null;
  if (composed.manual) {
    if (!form.stopLoss.trim() || blocked('stopLoss')) return 'stopLoss';
    const firstTarget = form.targets.findIndex((t) => t.trim() === '');
    const badTarget = issues.find((i) => i.field.startsWith('targets.'))?.field;
    if (badTarget) return badTarget;
    if (firstTarget === 0) return 'targets.0';
  }
  return issues[0]?.field ?? null;
}

/**
 * What to say about the first field still to fill in, in one short sentence: the field's own problem when it has one
 * ("Enter a plain number…"), otherwise what it needs. Shown when publishing is tried too early, on the web and phone.
 */
export function incompleteFieldMessage(
  field: string | null,
  spec: InstrumentSpec | undefined,
  composed: ComposedSignal,
): string {
  const issue = field ? composed.issues.find((i) => i.field === field) : undefined;
  if (issue) return issue.message;
  const options = spec !== undefined && isOptionsSpec(spec);
  const messages: Record<string, string> = {
    instrument: 'Choose an instrument.',
    direction: options ? 'Choose Buy Call, Buy Put, Sell Call or Sell Put.' : 'Choose BUY or SELL.',
    'option.expiry': 'Choose the expiry date.',
    'option.strike': 'Enter the strike.',
    entryLow: options ? 'Enter the entry premium.' : 'Enter the entry price.',
    entryHigh: 'Enter the upper price of the range.',
    stopLoss: 'Enter the stop-loss.',
    'targets.0': 'Enter Target 1.',
  };
  return messages[field ?? ''] ?? 'Check the highlighted field.';
}

/**
 * The contract of an options signal as typed, checked on this device (the server checks again in the desk's time
 * zone). Null for any other instrument.
 */
function composeOption(
  form: ComposerFields,
  spec: InstrumentSpec | undefined,
  now: Date,
): { option: OptionContract | null; issues: Issue[] } {
  if (!spec || !isOptionsSpec(spec)) return { option: null, issues: [] };
  const typed = form.option ?? { expiry: '', strike: '', right: null };
  const issues: Issue[] = [];
  if (!typed.right) {
    issues.push({
      field: 'option.right',
      code: 'REQUIRED',
      message: 'Choose Buy Call, Buy Put, Sell Call or Sell Put.',
    });
  }
  if (!typed.expiry.trim())
    issues.push({ field: 'option.expiry', code: 'REQUIRED', message: 'Choose the expiry date.' });
  if (!typed.strike.trim()) issues.push({ field: 'option.strike', code: 'REQUIRED', message: 'Enter the strike.' });
  if (issues.length > 0 || !typed.right) return { option: null, issues };
  const contract = { expiry: typed.expiry.trim(), strike: typed.strike.trim(), right: typed.right };
  const checked = validateOptionContract(contract, {
    pricePrecision: spec.strikePrecision ?? spec.pricePrecision,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    now,
  });
  return checked.length > 0 ? { option: null, issues: checked } : { option: canonicalContract(contract), issues: [] };
}

const NOT_A_NUMBER = 'Enter a plain number, such as 3300.50.';

export function composeSignal(
  form: ComposerFields,
  spec: InstrumentSpec | undefined,
  now: Date = new Date(),
): ComposedSignal {
  const contract = composeOption(form, spec, now);
  const composed = composeLevels(form, spec);
  return {
    ...composed,
    option: contract.option,
    issues: [...contract.issues, ...composed.issues],
  };
}

function composeLevels(
  form: ComposerFields,
  spec: InstrumentSpec | undefined,
): Omit<ComposedSignal, 'option' | 'manual'> & { manual: boolean } {
  const manual = levelsAreManual(form, spec);
  const low = form.entryLow.trim();
  const high = form.entryHigh.trim();
  let entry: EntryLevels | null = null;
  const entryIssues: Issue[] = [];
  if (form.entryType === 'SINGLE' && isDecimalLiteral(low)) entry = singleEntry(canon(low));
  if (form.entryType === 'RANGE' && isDecimalLiteral(low) && isDecimalLiteral(high)) {
    entry = rangeEntry(canon(low), canon(high));
  }
  if (low && !isDecimalLiteral(low)) {
    entryIssues.push({ field: 'entryLow', code: 'INVALID_NUMBER', message: NOT_A_NUMBER });
  }
  if (form.entryType === 'RANGE' && high && !isDecimalLiteral(high)) {
    entryIssues.push({ field: 'entryHigh', code: 'INVALID_NUMBER', message: NOT_A_NUMBER });
  }
  const upcoming = form.entryType === 'RANGE' && form.levelsLater === true;
  if (!spec || !form.direction || !entry) {
    return { entry, auto: null, targets: [], stopLoss: '', issues: entryIssues, risk: null, upcoming, manual };
  }
  if (upcoming) {
    const issues = [
      ...entryIssues,
      ...validateEntryAndTargets({ spec, direction: form.direction, entry, targets: [] }).filter(
        (issue) => !(issue.field === 'targets' && issue.code === 'REQUIRED'),
      ),
    ];
    return { entry, auto: null, targets: [], stopLoss: '', issues, risk: null, upcoming, manual };
  }

  const auto = hasDefaultLevels(spec) ? calculateLevels({ spec, direction: form.direction, entry }) : null;
  const targets = manual || !auto ? form.targets.map((t) => t.trim()).filter(Boolean) : auto.targets;
  const stopLoss = manual || !auto ? form.stopLoss.trim() : auto.stopLoss;
  if (manual && (targets.length === 0 || stopLoss === '')) {
    // Nothing typed yet is not an error to shout about: the fields say what is missing.
    const missing: Issue[] = [];
    if (stopLoss === '') missing.push({ field: 'stopLoss', code: 'REQUIRED', message: 'Enter the stop-loss.' });
    if (targets.length === 0) missing.push({ field: 'targets.0', code: 'REQUIRED', message: 'Enter Target 1.' });
    return { entry, auto, targets, stopLoss, issues: [...entryIssues, ...missing], risk: null, upcoming, manual };
  }
  let issues: Issue[] = [...entryIssues];
  let risk: RiskSummary | null = null;
  const wellFormed = targets.every(isDecimalLiteral) && isDecimalLiteral(stopLoss);
  if (wellFormed) {
    const levels = {
      spec,
      direction: form.direction,
      entry,
      targets: targets.map((t) => canon(t)),
      stopLoss: canon(stopLoss),
    };
    issues = [...issues, ...validateSignalLevels(levels)];
    if (issues.length === 0) risk = riskSummary(levels);
  } else {
    issues.push({ field: 'stopLoss', code: 'INVALID_NUMBER', message: 'Targets and stop-loss must be plain numbers.' });
  }
  return {
    entry,
    auto,
    targets: wellFormed ? targets.map((t) => canon(t)) : targets,
    stopLoss: wellFormed ? canon(stopLoss) : stopLoss,
    issues,
    risk,
    upcoming,
    manual,
  };
}

export function isSignalReady(composed: ComposedSignal): boolean {
  if (composed.upcoming) return Boolean(composed.entry && composed.issues.length === 0);
  return Boolean(composed.entry && composed.issues.length === 0 && composed.targets.length > 0 && composed.stopLoss);
}

/** Which standard wording a signal gets when no template was picked. */
export function defaultSignalTemplateKind(
  direction: Direction | null,
  priority: Priority,
  upcoming = false,
): TemplateKind {
  if (upcoming) return 'UPCOMING_TRADE';
  if (priority === 'PRIORITY') return 'PRIORITY_SIGNAL';
  return direction === 'SELL' ? 'SELL_STANDARD' : 'BUY_STANDARD';
}

export function isTemplateForDirection(kind: string, direction: Direction | null): boolean {
  return kind === 'PRIORITY_SIGNAL' || kind === (direction === 'SELL' ? 'SELL_STANDARD' : 'BUY_STANDARD');
}

/** The feed card and notification text subscribers will get, built before anything is sent. */
export function previewSignalEvent(input: {
  spec: InstrumentSpec;
  direction: Direction;
  composed: ComposedSignal;
  priority: Priority;
  commentary: string;
  template: { title: string; body: string } | undefined;
  /** Shown first in the alert, as the server writes it. */
  tradeType?: TradeType | null;
  category?: TradeCategory;
  publishMode?: PublishMode;
}): FeedEvent | null {
  const { spec, direction, composed, priority, template } = input;
  const tradeType = input.tradeType ?? null;
  if (!composed.entry || composed.issues.length > 0 || (!composed.upcoming && composed.targets.length === 0)) {
    return null;
  }
  const comment = input.commentary.trim() || null;
  const option = composed.option;
  const context = {
    ref: 'T-NEW',
    instrument: option ? optionInstrumentLabel(spec.symbol, option, undefined, spec.optionLabels) : spec.symbol,
    direction,
    // The same wording the server publishes: currency symbol and all.
    entry: entryMoneyLabel(spec, composed.entry),
    stop: composed.upcoming ? null : moneyLabel(spec, composed.stopLoss),
    target1: composed.targets[0] ? moneyLabel(spec, composed.targets[0]) : null,
    target2: composed.targets[1] ? moneyLabel(spec, composed.targets[1]) : null,
    target3: composed.targets[2] ? moneyLabel(spec, composed.targets[2]) : null,
    targets: composed.targets.map((t) => moneyLabel(spec, t)).join(', '),
    comment,
  };
  // The server writes a new options signal in the desk's options format; the preview shows the same.
  const rendered =
    option && !composed.upcoming
      ? optionSignalAlert({
          prefix: '',
          priority,
          direction,
          symbol: spec.symbol,
          option,
          labels: spec.optionLabels,
          entry: context.entry,
          stop: context.stop,
          targets: composed.targets.map((t) => moneyLabel(spec, t)),
          comment,
        })
      : template
        ? { title: renderTemplateText(template.title, context), body: renderTemplateText(template.body, context) }
        : null;
  return {
    seq: 0,
    id: 'preview',
    tradeId: null,
    tradeVersion: 1,
    type: 'SIGNAL_PUBLISHED',
    category: 'NEW_SIGNAL',
    tone: direction === 'BUY' ? 'BUY' : 'SELL',
    priority,
    title: rendered
      ? withAlertPrefix(rendered.title, { tradeType, category: input.category, publishMode: input.publishMode })
      : '',
    body: rendered?.body ?? '',
    tradeStatus: 'PUBLISHED',
    createdAt: new Date().toISOString(),
    payload: {
      ref: 'T-NEW',
      symbol: spec.symbol,
      direction,
      pricePrecision: spec.pricePrecision,
      entryType: composed.entry.type,
      entryLow: composed.entry.low,
      entryHigh: composed.entry.high,
      tradeType,
      ...(input.category === 'POSITIONAL' ? { tradeCategory: input.category } : {}),
      ...(input.publishMode === 'TRIAL' ? { trial: true as const } : {}),
      ...(option ? { option: spec.optionLabels ? { ...option, labels: spec.optionLabels } : option } : {}),
      comment,
      after: {
        status: 'PUBLISHED',
        stopLoss: composed.upcoming ? null : composed.stopLoss,
        targets: composed.targets.map((price, i) => ({ index: i + 1, price, status: 'OPEN' as const })),
        closedFraction: '0',
      },
    },
  };
}

/** The stop-loss a trail instruction would give. Null until both numbers are usable. */
export function trailStopPrice(
  spec: Pick<InstrumentSpec, 'pointSize'>,
  direction: Direction,
  referencePrice: string,
  trailPoints: string,
): Dec | null {
  const reference = referencePrice.trim();
  const points = trailPoints.trim();
  if (!isDecimalLiteral(reference) || !isDecimalLiteral(points)) return null;
  const distance = pointsToPriceDistance(spec as InstrumentSpec, points);
  return direction === 'BUY' ? toDec(reference).minus(distance) : toDec(reference).plus(distance);
}

/** The basis an exit starts on: an earlier exit on the trade fixes it, because bases cannot be mixed. */
/** The same choice the server makes when an exit names no basis, so the preview matches what is recorded. */
export function defaultExitBasis(trade: AdminTradeDetail, typedEntry = ''): CalculationBasis {
  return (
    trade.closures.find((c) => !c.superseded)?.basis ??
    (trade.execution
      ? 'ADMIN_DECLARED_EXECUTION'
      : trade.entryType === 'SINGLE' || typedEntry.trim() !== ''
        ? 'HYPOTHETICAL_OUTCOME'
        : 'NONE')
  );
}

export interface ExitPreviewInput {
  trade: AdminTradeDetail;
  basis: CalculationBasis;
  exitPrice: string;
  hypotheticalEntry: string;
  fees: string;
  /** Closes everything still open. Otherwise `percent` of the original position. */
  final: boolean;
  percent: string;
}

/** The share still open, as a fraction. */
export function remainingFraction(trade: Pick<AdminTradeDetail, 'closedFraction'>): Dec {
  return toDec('1').minus(toDec(trade.closedFraction));
}

/** Same arithmetic the server records, so what is previewed is what is written. */
export function previewExit(input: ExitPreviewInput): { result: ClosureResult; quantity: DecimalString | null } | null {
  const { trade, basis, final } = input;
  const exitPrice = input.exitPrice.trim();
  if (!isDecimalLiteral(exitPrice)) return null;
  const fraction = final
    ? remainingFraction(trade)
    : isDecimalLiteral(input.percent.trim())
      ? toDec(input.percent.trim()).dividedBy(100)
      : null;
  const quantity =
    trade.execution?.quantity && basis === 'ADMIN_DECLARED_EXECUTION' && fraction
      ? toDec(trade.execution.quantity).times(fraction).toFixed()
      : null;
  const hypothetical = input.hypotheticalEntry.trim();
  const entryPrice =
    basis === 'ADMIN_DECLARED_EXECUTION'
      ? (trade.execution?.entryPrice ?? null)
      : basis === 'HYPOTHETICAL_OUTCOME' && isDecimalLiteral(hypothetical)
        ? hypothetical
        : null;
  const fees = input.fees.trim();
  return {
    quantity,
    result: computeClosureResult({
      direction: trade.direction,
      basis,
      entryPrice,
      exitPrice,
      fraction: fraction?.toFixed() ?? '1',
      quantity,
      contractMultiplier: quantity ? trade.contractMultiplier : null,
      fees: isDecimalLiteral(fees) ? fees : null,
      pointSize: trade.pointSize,
    }),
  };
}

/**
 * The points one exit would show after a correction, for the form's preview. A newly stated actual entry
 * re-measures the exit as declared by the administrator; otherwise its own basis and entry stay. The server
 * recalculates and has the final say.
 */
export function previewCorrectedExit(input: {
  trade: Pick<AdminTradeDetail, 'direction' | 'pointSize'>;
  closure: Pick<AdminTradeDetail['closures'][number], 'basis' | 'entryPriceUsed' | 'exitPrice' | 'fraction'>;
  actualEntry: string;
  exitPrice: string;
}): DecimalString | null {
  const actualEntry = input.actualEntry.trim();
  const exitPrice = input.exitPrice.trim() || input.closure.exitPrice;
  if (!isDecimalLiteral(exitPrice) || (actualEntry !== '' && !isDecimalLiteral(actualEntry))) return null;
  return computeClosureResult({
    direction: input.trade.direction,
    basis: actualEntry ? 'ADMIN_DECLARED_EXECUTION' : input.closure.basis,
    entryPrice: actualEntry || input.closure.entryPriceUsed,
    exitPrice,
    fraction: input.closure.fraction,
    quantity: null,
    contractMultiplier: null,
    fees: null,
    pointSize: input.trade.pointSize,
  }).points;
}

/* ---------- Targets that follow a manual entry ---------- */

/** Decimals as typed, trailing zeros included: "110.50" has 2. */
function typedDecimals(value: string): number {
  const dot = value.indexOf('.');
  return dot === -1 ? 0 : value.length - dot - 1;
}

/**
 * A target's signed distance from a single entry price (target − entry): positive above the entry, negative below,
 * so BUY and SELL work the same way. Null until both are plain numbers.
 */
export function targetOffset(entry: string, target: string): DecimalString | null {
  const e = entry.trim();
  const t = target.trim();
  if (!isDecimalLiteral(e) || !isDecimalLiteral(t)) return null;
  return toDec(t).minus(toDec(e)).toFixed();
}

/** The distance of every target from the entry, for a form whose levels were just filled in. */
export function targetOffsets(entry: string, targets: readonly string[]): (DecimalString | null)[] {
  return targets.map((t) => targetOffset(entry, t));
}

/**
 * The targets once the entry reads `entry`: each target with a known distance becomes entry + distance. The
 * distances are the reference, kept from when each target was set, so changing the entry again and again never
 * drifts: nothing is re-derived from an earlier result, and the sum is exact. Targets without a distance stay as
 * typed. While the entry is not a plain number yet (empty, "-", "110."), the targets stay as they are.
 */
export function targetsForEntry(
  entry: string,
  targets: readonly string[],
  offsets: readonly (DecimalString | null)[],
): string[] {
  const e = entry.trim();
  if (!isDecimalLiteral(e)) return [...targets];
  const base = toDec(e);
  return targets.map((target, i) => {
    const offset = offsets[i];
    if (offset == null) return target;
    const moved = base.plus(toDec(offset));
    return moved.toFixed(Math.max(typedDecimals(e), typedDecimals(offset), moved.decimalPlaces()));
  });
}

/**
 * Distances for targets typed before the entry was: measured once the entry is settled (when its field is left),
 * never on each keystroke, so typing "110" does not tie the targets to "1" on the way.
 */
export function fillTargetOffsets(
  entry: string,
  targets: readonly string[],
  offsets: readonly (DecimalString | null)[],
): (DecimalString | null)[] {
  return targets.map((target, i) => offsets[i] ?? targetOffset(entry, target));
}

/**
 * Where a manual target's price came from. 'default': filled in from the instrument's default distance and not
 * changed since. 'typed': typed by hand, emptied on purpose included. null: nothing yet.
 */
export type TargetSource = 'default' | 'typed' | null;

export interface ManualTargets {
  targets: string[];
  offsets: (DecimalString | null)[];
  sources: TargetSource[];
}

/**
 * Manual levels start where automatic ones would: once a single entry price and a direction are known, every target
 * not typed by hand reads the entry plus the instrument's default distance for it (Target 1, 2 and 3 as configured),
 * and keeps following the entry, the direction and the instrument until it is typed over. A target typed by hand is
 * never filled in again: it follows the entry by its own distance (see targetsForEntry). A target the instrument has
 * no default distance for stays empty. The stop-loss is not involved. Returns null when nothing changes, and while the
 * entry is not a plain number yet.
 */
export function withDefaultTargets(input: {
  spec: InstrumentSpec | undefined;
  direction: Direction | null;
  entry: string;
  targets: readonly string[];
  offsets: readonly (DecimalString | null)[];
  sources: readonly TargetSource[];
}): ManualTargets | null {
  const entry = input.entry.trim();
  if (!input.spec || !input.direction || !isDecimalLiteral(entry) || !hasDefaultLevels(input.spec)) return null;
  const levels = calculateLevels({ spec: input.spec, direction: input.direction, entry: singleEntry(canon(entry)) });
  const targets = [...input.targets];
  const offsets = [...input.offsets];
  const sources = targets.map((_, i) => input.sources[i] ?? null);
  let changed = false;
  targets.forEach((target, i) => {
    const source = sources[i];
    if (source === 'typed' || (source === null && target.trim() !== '')) return;
    const level = levels.targets[i];
    const offset = level === undefined ? null : targetOffset(entry, level);
    const next = offset === null ? '' : (targetsForEntry(entry, [''], [offset])[0] ?? '');
    const nextSource: TargetSource = offset === null ? null : 'default';
    if (target === next && offsets[i] === offset && source === nextSource) return;
    targets[i] = next;
    offsets[i] = offset;
    sources[i] = nextSource;
    changed = true;
  });
  return changed ? { targets, offsets, sources } : null;
}

/**
 * A correction to a trade that is still waiting for entry, with its targets following the corrected entry. `typed`
 * holds what was typed in each target's correction field ('' leaves that target as it is); the result is the same
 * map after the entry reads `entry` ('' keeps the published entry). A target that ends up where it already was is
 * '' again, so nothing unchanged is sent as a correction. The stop-loss is not involved.
 */
export function followEntryCorrection(
  trade: { entryLow: DecimalString; targets: readonly { index: number; price: DecimalString }[] },
  entry: string,
  typed: Readonly<Record<number, string>>,
  offsets: readonly (DecimalString | null)[],
): Record<number, string> {
  const current = trade.targets.map((t) => typed[t.index]?.trim() || t.price);
  const moved = targetsForEntry(entry.trim() === '' ? trade.entryLow : entry, current, offsets);
  return Object.fromEntries(
    trade.targets.map((t, i) => {
      const next = moved[i] ?? '';
      return [t.index, isDecimalLiteral(next) && canon(next) === canon(t.price) ? '' : next];
    }),
  );
}
