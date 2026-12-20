import { z } from 'zod';
import {
  HISTORY_SCOPES,
  MAX_ENTRY_WINDOW_MINUTES,
  MIN_ENTRY_WINDOW_MINUTES,
  SIGNAL_START_MODES,
  TRAILING_STOP_WORDINGS,
} from './platform.js';
import { DIRECTIONS, ENTRY_TYPES, MAX_TARGETS } from './signal.js';
import { CLOSE_REASONS, PRIORITIES, TRADE_STATUSES, EVENT_TYPES } from './status.js';
import { installationIdSchema } from './devices.js';
import { STATUS_GROUPS, symbolList } from './signals-feed.js';
import { MAX_SUBSCRIPTION_DAYS, MAX_TRIAL_DAYS } from './subscription.js';
import { ENQUIRY_STATUSES, supportEmailField, supportWhatsappField } from './support.js';
import { TEMPLATE_KINDS, TEMPLATE_TONES } from './templates.js';
import {
  DEFAULT_TRADE_CATEGORY,
  DEFAULT_TRADE_TYPE,
  PUBLISH_MODES,
  TRADE_CATEGORIES,
  TRADE_TYPES,
} from './trade-type.js';
import { TRAIL_INSTRUCTION_PRESETS } from './stop-loss.js';
import { OPTION_LABEL_STYLES, optionContractSchema } from './options.js';
import { BROKERAGE_MODELS, INSTRUMENT_TYPES, ROI_MODELS } from './returns.js';
import { TRADING_METHODS } from './instrument.js';
import {
  cleanDisplayName,
  cleanSymbol,
  DISPLAY_NAME_MAX,
  SYMBOL_MAX,
  validateDisplayName,
  validateSymbol,
} from './trading-methods.js';

/**
 * Request contracts shared by the API (authoritative validation) and the web app (inline feedback).
 * Objects are strict, so an unexpected field is rejected rather than silently ignored. Numbers that
 * carry money or prices travel as strings.
 */

const decimalLiteral = /^\d{1,14}(\.\d{1,8})?$/;
export const priceSchema = z.string().trim().regex(decimalLiteral, 'Enter a plain number such as 3300.50');
export const pointsSchema = priceSchema;
const shortText = (max: number) => z.string().trim().max(max);
const comment = shortText(1000).optional();
export const idempotencyKeySchema = z.uuid();
export const expectedVersionSchema = z.number().int().min(0);
const localDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD')
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }, 'That date does not exist');
const instant = z.iso.datetime({ offset: true });

/* ---------- Authentication ---------- */

const passwordSchema = z.string().min(10, 'Use at least 10 characters').max(200, 'Use at most 200 characters');

export const loginSchema = z.strictObject({
  identifier: z.string().trim().min(1, 'Enter your login ID').max(200),
  password: z.string().min(1, 'Enter your password').max(200),
});
/** Native clients: the session token comes back in the body rather than as a cookie. */
export const tokenLoginSchema = z.strictObject({
  identifier: z.string().trim().min(1, 'Enter your login ID').max(200),
  password: z.string().min(1, 'Enter your password').max(200),
  deviceLabel: z.string().trim().max(120).optional(),
  /** Required for subscribers: binds this installation to one account. See devices.ts. */
  installationId: installationIdSchema.optional(),
  platform: z.enum(['ios', 'android']).optional(),
});
export const changePasswordSchema = z.strictObject({
  currentPassword: z.string().min(1).max(200),
  newPassword: passwordSchema,
});
export const mfaCodeSchema = z.strictObject({
  code: z.string().trim().min(6).max(32),
});

/* ---------- Instruments ---------- */

/** A symbol as typed, kept in its own format (BTC/USD, NIFTY 50, S&P 500, BRK.B); refused if it has a bad character. */
export const symbolSchema = z
  .string()
  .max(SYMBOL_MAX * 2)
  .transform(cleanSymbol)
  .superRefine((value, ctx) => {
    for (const issue of validateSymbol(value)) ctx.addIssue({ code: 'custom', message: issue.message });
  });

export const displayNameSchema = z
  .string()
  .max(DISPLAY_NAME_MAX * 2)
  .transform(cleanDisplayName)
  .superRefine((value, ctx) => {
    for (const issue of validateDisplayName(value)) ctx.addIssue({ code: 'custom', message: issue.message });
  });

/**
 * The options setup of an instrument: premium prices, venue and call/put naming, automatic levels on the premium
 * (optional: without them levels are typed), lot size, charges and the margin of a sold lot. Missing charges or
 * margin are never zero: returns that need them show as not configured.
 */
export const optionsSetupSchema = z.strictObject({
  exchange: z.string().trim().max(40).nullable().default(null),
  labels: z.enum(OPTION_LABEL_STYLES).default('CALL_PUT'),
  pricePrecision: z.number().int().min(0).max(8),
  tickSize: priceSchema,
  pointSize: priceSchema.default('1'),
  defaultTargetPoints: pointsSchema.nullable().default(null),
  defaultStopPoints: pointsSchema.nullable().default(null),
  defaultTarget2Points: pointsSchema.nullable().default(null),
  defaultTarget3Points: pointsSchema.nullable().default(null),
  lotSize: priceSchema.nullable().default(null),
  brokerageModel: z.enum(BROKERAGE_MODELS).nullable().default(null),
  brokerageRoundTripPct: priceSchema.nullable().default(null),
  brokerageEntryPct: priceSchema.nullable().default(null),
  brokerageExitPct: priceSchema.nullable().default(null),
  brokerageFixed: priceSchema.nullable().default(null),
  referenceMargin: priceSchema.nullable().default(null),
});
export type OptionsSetupInput = z.infer<typeof optionsSetupSchema>;

export const instrumentSchema = z.strictObject({
  symbol: symbolSchema,
  displayName: displayNameSchema,
  /**
   * What the instrument is (ASSET_CLASSES). The option types of older admin apps are still accepted: the API turns
   * them into an index or equity with options switched on.
   */
  assetClass: z.enum(INSTRUMENT_TYPES),
  quoteCurrency: z.string().trim().min(2).max(8),
  pricePrecision: z.number().int().min(0).max(8),
  tickSize: priceSchema,
  pointSize: priceSchema,
  /** Regular automatic levels. Required while regular trading is on. */
  defaultTargetPoints: pointsSchema.nullable(),
  defaultStopPoints: pointsSchema.nullable(),
  defaultTarget2Points: pointsSchema.nullable().default(null),
  defaultTarget3Points: pointsSchema.nullable().default(null),
  contractMultiplier: priceSchema.nullable().default(null),
  unitLabel: z.string().trim().min(1).max(16),
  active: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(100000).default(100),
  /** Where it trades. Part of an option contract's identity. */
  exchange: z.string().trim().max(40).nullable().default(null),
  /*
   * Financial settings for percentage returns. Every one is optional, and a missing one is never read as zero: results
   * that need it say it is not configured. Percentages are entered as percentages: 0.07 means 0.07%. Older admin
   * apps do not send them and leave them as they are (see the API).
   */
  roiModel: z.enum(ROI_MODELS).nullable().optional(),
  leverage: priceSchema.nullable().optional(),
  brokerageModel: z.enum(BROKERAGE_MODELS).nullable().optional(),
  brokerageRoundTripPct: priceSchema.nullable().optional(),
  brokerageEntryPct: priceSchema.nullable().optional(),
  brokerageExitPct: priceSchema.nullable().optional(),
  brokerageFixed: priceSchema.nullable().optional(),
  lotSize: priceSchema.nullable().optional(),
  referenceMargin: priceSchema.nullable().optional(),
  /**
   * Trading methods, switched on independently; at least one while active. Older admin apps send neither: the stored
   * switches stay as they are (a new instrument gets regular trading, or options only for an option type).
   */
  regularEnabled: z.boolean().optional(),
  optionsEnabled: z.boolean().optional(),
  /** The options setup. Left out: kept as stored. Kept when options are switched off, for switching them on again. */
  options: optionsSetupSchema.nullable().optional(),
});
export type InstrumentInput = z.infer<typeof instrumentSchema>;

/**
 * An instrument as the admin API takes it. The upcoming option expiries listed with each instrument are read-only: a
 * client that sends back the row it was given has them ignored, not refused. Everything else is checked as strictly as
 * {@link instrumentSchema}.
 */
export const instrumentBodySchema = z.preprocess((value) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const { optionExpiries: _readOnly, ...rest } = value as Record<string, unknown>;
  return rest;
}, instrumentSchema);

/* ---------- Signals ---------- */

export const signalFieldsSchema = z.strictObject({
  instrumentId: z.uuid(),
  direction: z.enum(DIRECTIONS),
  entryType: z.enum(ENTRY_TYPES),
  entryLow: priceSchema,
  /** For a single entry this equals entryLow. */
  entryHigh: priceSchema,
  /** Empty only for an upcoming range trade, which gets its levels when it is activated. */
  targets: z.array(priceSchema).max(MAX_TARGETS).default([]),
  stopLoss: priceSchema.optional(),
  priority: z.enum(PRIORITIES).default('NORMAL'),
  /** Scalping, intraday or swing. Older admin apps do not send it: they get the default the form shows. */
  tradeType: z.enum(TRADE_TYPES).default(DEFAULT_TRADE_TYPE),
  /** Regular or positional. Older admin apps do not send it: their trades are regular. */
  category: z.enum(TRADE_CATEGORIES).default(DEFAULT_TRADE_CATEGORY),
  /** LIVE goes to subscribers. TRIAL is an administrators-only test. Chosen explicitly, never by default. */
  publishMode: z.enum(PUBLISH_MODES).default('LIVE'),
  templateId: z.uuid().nullable().optional(),
  commentary: comment,
  /**
   * When an unfilled signal stops waiting and is cancelled automatically. Omitted: the platform default
   * window applies. Null: no limit.
   */
  entryExpiresAt: instant.nullable().optional(),
  /**
   * REGULAR or OPTIONS, which the instrument must support. Older admin apps send none: a contract means options.
   */
  tradingMethod: z.enum(TRADING_METHODS).optional(),
  /** Required for an options trade (expiry, strike, call or put), refused for a regular one. */
  option: optionContractSchema.nullable().default(null),
});
export type SignalFields = z.infer<typeof signalFieldsSchema>;

/**
 * A single-price signal always carries its target and stop-loss. A range signal either carries both, or neither:
 * then it is an upcoming trade, announced ahead and activated later with its final levels.
 */
function requireLevels(value: { entryType: string; targets: string[]; stopLoss?: string }, ctx: z.RefinementCtx) {
  const hasTargets = value.targets.length > 0;
  const hasStop = value.stopLoss !== undefined;
  if (value.entryType === 'SINGLE' || hasTargets || hasStop) {
    if (!hasTargets) ctx.addIssue({ code: 'custom', path: ['targets'], message: 'Enter at least one target' });
    if (!hasStop) ctx.addIssue({ code: 'custom', path: ['stopLoss'], message: 'Enter the stop-loss' });
  }
}

/** True for a range signal published without a target or stop-loss. */
export function isUpcomingSignal(value: { entryType: string; targets: readonly string[]; stopLoss?: string | null }) {
  return value.entryType === 'RANGE' && value.targets.length === 0 && !value.stopLoss;
}

export const publishSignalSchema = signalFieldsSchema
  .extend({
    idempotencyKey: idempotencyKeySchema,
    draftId: z.uuid().nullable().optional(),
    draftVersion: expectedVersionSchema.optional(),
    /** Set after the administrator has seen and accepted a duplicate-signal warning. */
    confirmDuplicate: z.boolean().default(false),
    /**
     * True: the signal is active at once. The activation is recorded in the same transaction as the
     * publication, as its own (internal) event, and is still not a fill. False: it waits for entry until an
     * administrator activates it or its entry window ends. Omitted: the platform's start mode decides.
     */
    activateOnPublish: z.boolean().optional(),
    /**
     * Publishing a tested setup for real: the trial it was copied from. Only ever a new live trade with its own
     * reference; recorded in the audit log, and nothing of the trial reaches subscribers.
     */
    basedOnTrialId: z.uuid().optional(),
  })
  .superRefine(requireLevels);

/** Drafts may be incomplete: only publication requires the full signal. */
export const draftSchema = z.strictObject({
  instrumentId: z.uuid().nullable().optional(),
  tradingMethod: z.enum(TRADING_METHODS).nullable().optional(),
  direction: z.enum(DIRECTIONS).nullable().optional(),
  entryType: z.enum(ENTRY_TYPES).nullable().optional(),
  entryLow: z.string().max(32).nullable().optional(),
  entryHigh: z.string().max(32).nullable().optional(),
  targets: z.array(z.string().max(32)).max(MAX_TARGETS).optional(),
  stopLoss: z.string().max(32).nullable().optional(),
  priority: z.enum(PRIORITIES).optional(),
  tradeType: z.enum(TRADE_TYPES).nullable().optional(),
  category: z.enum(TRADE_CATEGORIES).optional(),
  publishMode: z.enum(PUBLISH_MODES).optional(),
  templateId: z.uuid().nullable().optional(),
  commentary: comment,
  option: z
    .strictObject({
      expiry: z.string().max(10).nullable().optional(),
      strike: z.string().max(32).nullable().optional(),
      right: z.enum(['CE', 'PE']).nullable().optional(),
    })
    .nullable()
    .optional(),
});
export type DraftInput = z.infer<typeof draftSchema>;

export const previewSignalSchema = signalFieldsSchema.superRefine(requireLevels);

/* ---------- Trade commands ---------- */

const commandBase = {
  /** The version of the trade the administrator was looking at. A stale version is rejected. */
  expectedVersion: expectedVersionSchema,
  idempotencyKey: idempotencyKeySchema,
};
const executionBasis = z.enum(['HYPOTHETICAL_OUTCOME', 'ADMIN_DECLARED_EXECUTION', 'NONE']);
const closureOutcome = {
  exitPrice: priceSchema,
  exitedAt: instant.optional(),
  /** What the result is measured from. Left out, the server decides (see `exitBasis`). */
  basis: executionBasis.optional(),
  /** Entry the result is measured from, when the recommendation was a range. */
  hypotheticalEntry: priceSchema.optional(),
  fees: priceSchema.optional(),
  comment,
};

export const tradeCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('ACTIVATE'),
    ...commandBase,
    /** Optional administrator-declared fill. Without it the trade is active but has no execution record. */
    actualEntry: priceSchema.optional(),
    quantity: priceSchema.optional(),
    /** Required to activate an upcoming trade, and refused for any other: its final entry and levels. */
    entryPrice: priceSchema.optional(),
    targets: z.array(priceSchema).min(1).max(MAX_TARGETS).optional(),
    stopLoss: priceSchema.optional(),
    comment,
  }),
  z.strictObject({
    action: z.literal('RECORD_EXECUTION'),
    ...commandBase,
    actualEntry: priceSchema,
    quantity: priceSchema.optional(),
  }),
  z.strictObject({
    action: z.literal('MOVE_STOP'),
    ...commandBase,
    price: priceSchema,
    /** Moving a stop further from the entry raises risk, so it needs explicit confirmation. */
    allowWiden: z.boolean().default(false),
    comment,
  }),
  z.strictObject({
    action: z.literal('MOVE_STOP_BREAKEVEN'),
    ...commandBase,
    /** Needed only when no entry is known, i.e. a range entry with no recorded fill. */
    price: priceSchema.optional(),
    /** Needed when the stop is already past the entry, so going back to it raises risk. */
    allowWiden: z.boolean().optional(),
    comment,
  }),
  z.strictObject({
    action: z.literal('TRAIL_STOP'),
    ...commandBase,
    /** Give either the new stop price, or a reference price and a distance in points. */
    price: priceSchema.optional(),
    referencePrice: priceSchema.optional(),
    trailPoints: pointsSchema.optional(),
    /** GENERAL leaves the distance out of the alert. Omitted: the platform default applies. */
    wording: z.enum(TRAILING_STOP_WORDINGS).optional(),
    comment,
  }),
  /** A trailing instruction in words. The stop-loss on record does not change. */
  z.strictObject({
    action: z.literal('TRAIL_INSTRUCTION'),
    ...commandBase,
    message: z.string().trim().min(1, 'Write the instruction').max(500, 'Keep it under 500 characters'),
    /** Which ready-made instruction it started from, if any. */
    preset: z.enum(TRAIL_INSTRUCTION_PRESETS).optional(),
  }),
  z.strictObject({
    action: z.literal('TARGET_HIT'),
    ...commandBase,
    targetIndex: z.number().int().min(1).max(MAX_TARGETS),
    comment,
  }),
  z.strictObject({
    action: z.literal('MODIFY_TARGETS'),
    ...commandBase,
    /** New prices for targets not yet reached, nearest first. */
    targets: z.array(priceSchema).max(MAX_TARGETS),
    comment,
  }),
  z.strictObject({
    action: z.literal('BOOK_PARTIAL'),
    ...commandBase,
    ...closureOutcome,
    /** Share of the original position closed by this exit. Give one of percent or quantity. */
    percent: z
      .string()
      .trim()
      .regex(/^\d{1,3}(\.\d{1,4})?$/, 'Enter a percentage')
      .optional(),
    quantity: priceSchema.optional(),
  }),
  z.strictObject({
    action: z.literal('CLOSE'),
    ...commandBase,
    ...closureOutcome,
    reason: z.enum(CLOSE_REASONS),
    confirm: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('URGENT'),
    ...commandBase,
    message: z.string().trim().min(1, 'Write the instruction').max(1000),
  }),
  z.strictObject({
    action: z.literal('CANCEL'),
    ...commandBase,
    comment,
  }),
  z.strictObject({
    action: z.literal('EXPIRE'),
    ...commandBase,
    comment,
  }),
  /**
   * Fixes any recorded fact about a trade, at any stage, including after it closed. Each correction is a new
   * event with what changed, from what, to what and why; nothing earlier is overwritten. Instrument and
   * direction are not correctable: changing them would make it a different trade.
   */
  z.strictObject({
    action: z.literal('CORRECT'),
    ...commandBase,
    reason: z.string().trim().min(3, 'Explain the correction').max(500),
    entryLow: priceSchema.optional(),
    entryHigh: priceSchema.optional(),
    stopLoss: priceSchema.optional(),
    /** Replaces the targets not yet reached. Kept for older admin apps; `targetPrices` covers every target. */
    targets: z.array(priceSchema).min(1).max(MAX_TARGETS).optional(),
    /** New price for a target by its number, reached or not. Its reached state does not change. */
    targetPrices: z
      .array(z.strictObject({ index: z.number().int().min(1).max(MAX_TARGETS), price: priceSchema }))
      .min(1)
      .max(MAX_TARGETS)
      .optional(),
    /** The entry price actually obtained. Recorded, or changed, and every exit is recalculated from it. */
    actualEntry: priceSchema.optional(),
    /** When the trade became active. */
    activatedAt: instant.optional(),
    closureId: z.uuid().optional(),
    exitPrice: priceSchema.optional(),
    exitedAt: instant.optional(),
    closeReason: z.enum(CLOSE_REASONS).optional(),
    fees: priceSchema.nullable().optional(),
    /** Scalping, intraday or swing. A trade published before types existed can be given one this way. */
    tradeType: z.enum(TRADE_TYPES).optional(),
  }),
]);
export type TradeCommand = z.infer<typeof tradeCommandSchema>;

/** The original one-field announcement form. Still accepted, so an older admin app keeps working. */
export const announcementSchema = z.strictObject({
  title: shortText(120).optional(),
  message: z.string().trim().min(1, 'Write the update').max(2000),
  priority: z.enum(PRIORITIES).default('NORMAL'),
  idempotencyKey: idempotencyKeySchema,
});

/* ---------- Templates ---------- */

export const templateUpdateSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  tone: z.enum(TEMPLATE_TONES),
  title: z.string().trim().min(1).max(160),
  body: z.string().trim().min(1).max(2000),
  active: z.boolean(),
  favorite: z.boolean(),
});
export const templateKindSchema = z.enum(TEMPLATE_KINDS);

/* ---------- Subscribers ---------- */

const contactEmail = z.email().max(200).nullable().optional();
const contactPhone = z
  .string()
  .trim()
  .regex(/^\+?[0-9 ()-]{6,24}$/, 'Enter a valid phone number')
  .nullable()
  .optional();
const loginId = z
  .string()
  .trim()
  .min(3)
  .max(64)
  .regex(/^[a-zA-Z0-9._@+-]+$/, 'Use letters, digits and . _ @ + -');

export const createSubscriberSchema = z.strictObject({
  name: z.string().trim().min(1, 'Enter a name').max(120),
  email: contactEmail,
  phone: contactPhone,
  loginId,
  durationDays: z.number().int().min(1).max(MAX_SUBSCRIPTION_DAYS),
  /** Local calendar date in the business timezone. Defaults to now. */
  activationDate: localDate.optional(),
  notes: shortText(2000).nullable().optional(),
  idempotencyKey: idempotencyKeySchema,
});
export const updateSubscriberSchema = z.strictObject({
  name: z.string().trim().min(1).max(120).optional(),
  email: contactEmail,
  phone: contactPhone,
  notes: shortText(2000).nullable().optional(),
});
const subscriptionDays = z
  .number({ error: 'Enter the number of days' })
  .int('Use a whole number of days')
  .min(1, 'Use at least 1 day')
  .max(MAX_SUBSCRIPTION_DAYS, `Use at most ${MAX_SUBSCRIPTION_DAYS} days`);

export const renewSubscriptionSchema = z.strictObject({
  durationDays: subscriptionDays,
  /** Used only when the subscription has already expired: the new window starts on this local date. */
  activationDate: localDate.optional(),
  idempotencyKey: idempotencyKeySchema,
  note: shortText(500).optional(),
});
/** A paid window for someone with no access, an expired one, or a running trial. */
export const startSubscriptionSchema = z.strictObject({
  durationDays: subscriptionDays,
  activationDate: localDate.optional(),
  note: shortText(500).optional(),
  /** Required when the new window would end before access the person already has. */
  confirmShorter: z.boolean().default(false),
  idempotencyKey: idempotencyKeySchema,
});
export const grantTrialSchema = z.strictObject({
  durationDays: z
    .number({ error: 'Enter the number of days' })
    .int('Use a whole number of days')
    .min(1, 'Use at least 1 day')
    .max(MAX_TRIAL_DAYS, `A trial can last at most ${MAX_TRIAL_DAYS} days`),
  activationDate: localDate.optional(),
  note: shortText(500).optional(),
  /** Accepted from older clients and ignored: any member may be given a trial, as often as needed. */
  allowRepeat: z.boolean().optional(),
  idempotencyKey: idempotencyKeySchema,
});
export const enquiryStatusSchema = z.strictObject({ status: z.enum(ENQUIRY_STATUSES) });
export const listRegistrationsQuery = z.object({
  q: z.string().trim().max(120).optional(),
  enquiry: z.enum(ENQUIRY_STATUSES).optional(),
  access: z.enum(['NONE', 'TRIAL', 'ACTIVE', 'EXPIRED']).optional(),
  unseen: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export const passwordResetsQuery = z.object({ status: z.enum(['OPEN', 'ALL']).default('OPEN') });
export const adjustSubscriptionSchema = z.strictObject({
  /** Last local calendar date of access, inclusive. */
  lastValidDate: localDate.optional(),
  /** Exact instant the subscription ends. Mutually exclusive with lastValidDate. */
  expiresAt: instant.optional(),
  activationDate: localDate.optional(),
  note: z.string().trim().min(3, 'Say why the dates are changing').max(500),
  idempotencyKey: idempotencyKeySchema,
});
export const accountActionSchema = z.strictObject({
  note: shortText(500).optional(),
});

export const listSubscribersQuery = z.object({
  q: z.string().trim().max(120).optional(),
  access: z.enum(['ACTIVE', 'EXPIRING', 'EXPIRED', 'SCHEDULED', 'SUSPENDED']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

/* ---------- Feed and history ---------- */

export const feedQuery = z.object({
  /** Newest-first page: events older than this sequence. */
  before: z.coerce.number().int().min(0).optional(),
  /** Oldest-first catch-up: events newer than this sequence. */
  after: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  symbol: z.string().trim().max(SYMBOL_MAX).optional(),
});
export const markReadSchema = z.strictObject({ seq: z.number().int().min(0) });

export const historyQuery = z.object({
  q: z.string().trim().max(60).optional(),
  symbol: z.string().trim().max(SYMBOL_MAX).optional(),
  /** Several instruments, comma-separated. Combined with `symbol` if both are sent. */
  symbols: symbolList,
  direction: z.enum(DIRECTIONS).optional(),
  tradeType: z.enum(TRADE_TYPES).optional(),
  /** Regular or positional only. Left out: both. */
  category: z.enum(TRADE_CATEGORIES).optional(),
  /** Regular or options trades only. Left out: both. */
  method: z.enum(TRADING_METHODS).optional(),
  status: z.enum(TRADE_STATUSES).optional(),
  group: z.enum(STATUS_GROUPS).default('ALL'),
  /** HIDDEN: only what this subscriber hid or cleared. SHOWN: everything else. ALL: both, marked. */
  visibility: z.enum(['ALL', 'SHOWN', 'HIDDEN']).default('ALL'),
  /** Administrators only: ARCHIVED lists what was moved out of the Signals list. */
  archived: z.enum(['ANY', 'ARCHIVED', 'NOT_ARCHIVED']).default('ANY'),
  /** Administrators only: REMOVED lists what the Master Admin took off subscriber screens. */
  removed: z.enum(['ANY', 'REMOVED', 'NOT_REMOVED']).default('ANY'),
  /** Master Admin only: DELETED lists deleted trades, and nothing else. Everyone else never sees them. */
  deleted: z.enum(['NOT_DELETED', 'DELETED']).default('NOT_DELETED'),
  from: localDate.optional(),
  to: localDate.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export const adminTradesQuery = historyQuery.extend({
  live: z.enum(['true', 'false']).optional(),
  /** Administrators only. ANY lists real and trial trades together, each marked. */
  mode: z.enum(['ANY', ...PUBLISH_MODES]).default('ANY'),
});
export const eventTypeSchema = z.enum(EVENT_TYPES);

/* ---------- Notifications ---------- */

export const pushSubscribeSchema = z.strictObject({
  endpoint: z
    .url()
    .max(2000)
    .refine(
      (u) => u.startsWith('https://') || u.startsWith('http://localhost') || u.startsWith('http://127.0.0.1'),
      'Push endpoint must use HTTPS',
    ),
  keys: z.strictObject({ p256dh: z.string().min(16).max(256), auth: z.string().min(8).max(256) }),
  deviceLabel: shortText(120).optional(),
});
export const pushUnsubscribeSchema = z.strictObject({ endpoint: z.string().max(2000) });
const expoPushToken = z
  .string()
  .trim()
  .regex(/^Expo(nent)?PushToken\[[A-Za-z0-9_-]{8,200}\]$/, 'That is not a valid device token');
export const registerDeviceSchema = z.strictObject({
  token: expoPushToken,
  platform: z.enum(['ios', 'android']),
  deviceLabel: z.string().trim().max(120).optional(),
});
export const unregisterDeviceSchema = z.strictObject({ token: expoPushToken });
export const preferencesSchema = z.strictObject({
  pushNewSignals: z.boolean(),
  pushUpdates: z.boolean(),
  pushClosures: z.boolean(),
  pushAnnouncements: z.boolean(),
  /** Alerts about positional trades. Older apps do not send it, and then it is left as it was. */
  pushPositional: z.boolean().optional(),
  hidePreview: z.boolean(),
});

/* ---------- Settings and compliance ---------- */

export const settingsSchema = z.strictObject({
  serviceName: z.string().trim().min(1).max(80),
  businessTimezone: z.string().trim().min(1).max(64),
  supportContact: shortText(300),
  renewalInstructions: shortText(1000),
  legalEntityName: shortText(200),
  regulatoryStatement: shortText(2000),
  riskDisclosure: shortText(5000),
  privacyNotice: shortText(5000),
  serviceDescription: shortText(2000),
  /** The About section of the public page. Plain text. */
  aboutBody: shortText(5000),
  signalStartMode: z.enum(SIGNAL_START_MODES),
  /** 0 means no limit. */
  entryExpiryMinutesDefault: z
    .number()
    .int()
    .min(0)
    .max(MAX_ENTRY_WINDOW_MINUTES)
    .refine(
      (v) => v === 0 || v >= MIN_ENTRY_WINDOW_MINUTES,
      `Use 0 for no limit, or at least ${MIN_ENTRY_WINDOW_MINUTES} minutes`,
    ),
  trailingStopWording: z.enum(TRAILING_STOP_WORDINGS),
  screenshotsAllowedDefault: z.boolean(),
  historyScope: z.enum(HISTORY_SCOPES),
  /** Where enquiries go. Optional here, so older clients that do not send them leave them unchanged. */
  supportWhatsapp: supportWhatsappField.optional(),
  supportEmail: supportEmailField.optional(),
  /** Whether new people may sign themselves up. Optional for older clients, like the two above. */
  signupOpen: z.boolean().optional(),
  /** The length a free trial starts at when an administrator grants one. */
  defaultTrialDays: z.number().int().min(1).max(MAX_TRIAL_DAYS).optional(),
});
export type SettingsInput = z.output<typeof settingsSchema>;

export const approvalSchema = z.strictObject({
  jurisdiction: z.string().trim().min(2).max(120),
  scope: z.string().trim().min(3).max(500),
  reviewerName: z.string().trim().min(3).max(160),
  documentReference: z.string().trim().min(3).max(500),
  effectiveFrom: instant,
  expiresAt: instant,
  notes: shortText(2000).optional(),
});

/** One instrument and a period. Figures are never computed from a subset chosen by outcome. */
export const performanceQuery = z.object({
  from: localDate.optional(),
  to: localDate.optional(),
  symbol: z.string().trim().max(SYMBOL_MAX).optional(),
  /** Every trade of that type in the period. Trades without a type are counted only when no type is chosen. */
  tradeType: z.enum(TRADE_TYPES).optional(),
  /** Only buy signals, or only sell signals. A filter on what was published, never on how a trade turned out. */
  direction: z.enum(DIRECTIONS).optional(),
  /** Regular and positional trades have separate records, never combined. Trial trades are never counted. */
  category: z.enum(TRADE_CATEGORIES).default(DEFAULT_TRADE_CATEGORY),
  /** Instruments of one type, as recorded on each trade. */
  instrumentType: z.enum(INSTRUMENT_TYPES).optional(),
  /** Regular or options trades only. With `direction`, options buying or options selling. */
  method: z.enum(TRADING_METHODS).optional(),
});

export const auditQuery = z.object({
  action: z.string().trim().max(80).optional(),
  actorId: z.uuid().optional(),
  targetId: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

/* ---------- Realtime protocol ---------- */

export const clientMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('hello'), lastSeq: z.number().int().min(0) }),
  z.strictObject({ type: z.literal('ping') }),
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;
