'use client';

import {
  type Direction,
  type DraftInput,
  type DraftRow,
  type EntryType,
  type FeedEvent,
  formatPoints,
  formatPrice,
  type InstrumentSpec,
  MAX_TARGETS,
  type Priority,
  type AdminTradeDetail,
  toDec,
  composeSignal,
  defaultSignalTemplateKind,
  isSignalReady,
  isTemplateForDirection,
  previewSignalEvent,
  ENTRY_WINDOW_CHOICES,
  entryWindowLabel,
  type PlatformSettings,
  TRADE_TYPE_HINTS,
  TRADE_TYPE_LABELS,
  TRADE_TYPES,
  type TradeType,
  type DecimalString,
  fillTargetOffsets,
  type PublishMode,
  targetOffset,
  targetOffsets,
  targetsForEntry,
  type TargetSource,
  type TradeCategory,
  withDefaultTargets,
  type InstrumentRow,
  type OptionLabels,
  type OptionRight,
  OPTION_STRATEGIES,
  contractPreview,
  firstIncompleteField,
  incompleteFieldMessage,
  formatExpiry,
  hasDefaultLevels,
  optionStrategyLabel,
  rightCode,
  specForMethod,
  supportedMethods,
  TRADING_METHOD_LABELS,
  type TradingMethod,
} from '@signaldesk/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import {
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  FileEdit,
  FlaskConical,
  Plus,
  Trash2,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { type FormEvent, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { DispatchStatus } from '@/components/admin/dispatch';
import { ActivateButton } from '@/components/admin/quick-activate';
import { TradeFlags } from '@/components/admin/trade-flags';
import { ScreenshotPicker, UploadQueue, useScreenshotQueue } from '@/components/admin/trade-screenshots';
import { FeedCard } from '@/components/trade';
import { TrialBadge } from '@/components/trade-extras';
import {
  Button,
  buttonClass,
  Card,
  CardHeader,
  Dialog,
  ErrorState,
  Field,
  FormError,
  Input,
  Kbd,
  Loading,
  PageHeader,
  Labeled,
  Segmented,
  Select,
  Skeleton,
  Textarea,
} from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useMediaQuery } from '@/lib/media';
import { formatDateTime, formatRelative } from '@/lib/format';

interface TemplateRow {
  id: string;
  kind: string;
  name: string;
  tone: string;
  title: string;
  body: string;
  active: boolean;
  favorite: boolean;
  isDefault: boolean;
}

interface FormState {
  instrumentId: string;
  direction: Direction | null;
  /** Required: every new trade is scalping, intraday or swing. */
  tradeType: TradeType;
  entryType: EntryType;
  entryLow: string;
  entryHigh: string;
  custom: boolean;
  targets: [string, string, string];
  stopLoss: string;
  /** A range announced ahead: targets and stop-loss are set when it is activated. */
  levelsLater: boolean;
  priority: Priority;
  templateId: string;
  commentary: string;
  /** DEFAULT follows the platform's start mode. */
  startAs: 'DEFAULT' | 'AWAITING_ENTRY' | 'ACTIVE';
  /** DEFAULT: the platform window. NONE: no limit. CUSTOM: the time in `deadline`. Otherwise minutes. */
  window: string;
  deadline: string;
  /** Regular or positional ("Big Moves"). Independent of the trade type and of priority. */
  category: TradeCategory;
  /** TRIAL: seen and alerted to administrators only, never counted. Fixed for good once published. */
  publishMode: PublishMode;
  /**
   * Each manual target's distance from a single entry price (target − entry), kept as the reference so the targets
   * follow when the entry changes. Recorded when a target is typed, and never re-derived from a moved target.
   */
  offsets: (DecimalString | null)[];
  /** Whether each manual target was filled in from the instrument's default distance or typed by hand. */
  sources: TargetSource[];
  /** Publishing a tested trial for real: the new live trade records where it came from. */
  basedOn: { id: string; ref: string } | null;
  /** Regular or options, among the methods the instrument supports. Chosen automatically when there is one. */
  method: TradingMethod;
  /** Options only: the contract. Call or put is chosen with the side (Buy Call...), stored apart from it. */
  option: { expiry: string; strike: string; right: OptionRight | null };
  /** The prices typed for the other method, kept so switching back restores them and never mixes them. */
  stash: Partial<Record<TradingMethod, PriceDraft>>;
}

/** The prices of one trading method. A premium is never read as a price of the underlying, or the other way. */
type PriceDraft = Pick<
  FormState,
  'entryType' | 'entryLow' | 'entryHigh' | 'custom' | 'targets' | 'stopLoss' | 'levelsLater' | 'offsets' | 'sources'
>;

const NO_PRICES: PriceDraft = {
  entryType: 'SINGLE',
  entryLow: '',
  entryHigh: '',
  custom: false,
  targets: ['', '', ''],
  stopLoss: '',
  levelsLater: false,
  offsets: [null, null, null],
  sources: [null, null, null],
};

function pricesOf(f: FormState): PriceDraft {
  const { entryType, entryLow, entryHigh, custom, targets, stopLoss, levelsLater, offsets, sources } = f;
  return { entryType, entryLow, entryHigh, custom, targets, stopLoss, levelsLater, offsets, sources };
}

/** Switches the method: this method's prices are put aside and the other's come back (empty the first time). */
function switchMethod(f: FormState, method: TradingMethod): FormState {
  if (f.method === method) return f;
  return { ...f, ...(f.stash[method] ?? NO_PRICES), method, stash: { ...f.stash, [f.method]: pricesOf(f) } };
}

const NO_OPTION: FormState['option'] = { expiry: '', strike: '', right: null };

/** Today in this browser, the earliest expiry the date picker offers. The server checks it in the desk's time zone. */
function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const EMPTY: FormState = {
  method: 'REGULAR',
  stash: {},
  option: NO_OPTION,
  instrumentId: '',
  direction: null,
  tradeType: 'INTRADAY',
  entryType: 'SINGLE',
  entryLow: '',
  entryHigh: '',
  custom: false,
  targets: ['', '', ''],
  stopLoss: '',
  levelsLater: false,
  priority: 'NORMAL',
  templateId: '',
  commentary: '',
  startAs: 'DEFAULT',
  window: 'DEFAULT',
  deadline: '',
  category: 'REGULAR',
  publishMode: 'LIVE',
  offsets: [null, null, null],
  sources: [null, null, null],
  basedOn: null,
};

/** Targets follow the entry only for a single entry price with levels typed by hand. */
function followsEntry(f: FormState): boolean {
  return f.custom && f.entryType === 'SINGLE';
}

const STORAGE_KEY = 'sd-composer';
const RECENT_KEY = 'sd-recent-instruments';

function readStorage<T>(store: 'local' | 'session', key: string): T | null {
  try {
    const raw = (store === 'local' ? localStorage : sessionStorage).getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeStorage(store: 'local' | 'session', key: string, value: unknown): void {
  try {
    const target = store === 'local' ? localStorage : sessionStorage;
    if (value === null) target.removeItem(key);
    else target.setItem(key, JSON.stringify(value));
  } catch {
    // Preservation is a convenience: the form still works without it.
  }
}

/** Buy Call, Buy Put, Sell Call, Sell Put: the side and call or put in one choice, kept apart when stored. */
function StrategyGrid({
  direction,
  right,
  labels,
  error,
  onChange,
  containerRef,
}: {
  direction: Direction | null;
  right: OptionRight | null;
  labels: OptionLabels | undefined;
  error?: string;
  onChange: (direction: Direction, right: OptionRight) => void;
  containerRef: (el: HTMLElement | null) => void;
}) {
  return (
    <fieldset ref={containerRef} data-testid="option-strategy">
      <legend className="mb-1.5 text-[13px] font-medium text-muted">Strategy</legend>
      <div className="grid grid-cols-2 gap-2">
        {OPTION_STRATEGIES.map((s) => {
          const on = s.direction === direction && s.right === right;
          const buy = s.direction === 'BUY';
          return (
            <label
              key={`${s.direction}-${s.right}`}
              className={clsx(
                'relative flex h-12 cursor-pointer select-none items-center justify-center gap-1.5 rounded-lg border text-[15px] transition-colors has-focus-visible:outline-2 has-focus-visible:outline-text',
                on
                  ? buy
                    ? 'border-buy bg-buy-soft font-bold text-buy'
                    : 'border-sell bg-sell-soft font-bold text-sell'
                  : 'border-line font-medium text-muted hover:border-line-strong hover:text-text',
              )}
            >
              <input
                type="radio"
                name="option-strategy"
                className="sr-only"
                checked={on}
                onChange={() => onChange(s.direction, s.right)}
              />
              {buy ? (
                <ArrowUpRight className="size-4" aria-hidden />
              ) : (
                <ArrowDownRight className="size-4" aria-hidden />
              )}
              {optionStrategyLabel(s.direction, s.right)}
              {labels === 'CE_PE' && (
                <span className="text-xs font-normal opacity-80">{rightCode(s.right, labels)}</span>
              )}
            </label>
          );
        })}
      </div>
      {error && <p className="mt-1.5 text-[13px] text-stop">{error}</p>}
    </fieldset>
  );
}

function Composer() {
  const router = useRouter();
  const params = useSearchParams();
  const client = useQueryClient();
  const instruments = useQuery({
    queryKey: ['admin', 'instruments'],
    queryFn: () => api.get<{ instruments: InstrumentRow[] }>('/admin/instruments'),
  });
  const templates = useQuery({
    queryKey: ['admin', 'templates'],
    queryFn: () => api.get<{ templates: TemplateRow[] }>('/admin/templates'),
  });
  const drafts = useQuery({
    queryKey: ['admin', 'drafts'],
    queryFn: () => api.get<{ drafts: DraftRow[] }>('/admin/drafts'),
  });
  const platform = useQuery({
    queryKey: ['admin', 'settings'],
    queryFn: () => api.get<PlatformSettings>('/admin/settings'),
  });

  const [form, setForm] = useState<FormState>(EMPTY);
  /** Commentary and template: folded away unless one is in use. */
  const [moreOpen, setMoreOpen] = useState(false);
  const [draftRef, setDraftRef] = useState<{ id: string; version: number } | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  /** Publishing a trial for real is never one tap: this box is ticked on purpose first. */
  const [confirmLive, setConfirmLive] = useState(false);
  const [published, setPublished] = useState<AdminTradeDetail | null>(null);
  const [cycle, setCycle] = useState(0);
  const [recent, setRecent] = useState<string[]>([]);
  /** Chosen before publishing; uploaded straight after it, never before. */
  const [shots, setShots] = useState<{ id: string; file: File; previewUrl: string; caption: string }[]>([]);
  const hydrated = useRef(false);
  /** The form's fields by name, to put the cursor on the first one still to fill in. */
  const fieldRefs = useRef<Record<string, HTMLElement | null>>({});
  const bind = useCallback(
    (name: string) => (el: HTMLElement | null) => {
      fieldRefs.current[name] = el;
    },
    [],
  );
  /** Set by keyboard actions only: a tap or click never moves the cursor (or opens the phone keyboard). */
  const focusNext = useRef(false);
  /** After a Review press with something missing: what is missing, said once beside the button. */
  const [blocker, setBlocker] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);

  const active = useMemo(() => (instruments.data?.instruments ?? []).filter((i) => i.active), [instruments.data]);
  const ordered = useMemo(
    () =>
      [...active].sort((a, b) => {
        const ra = recent.indexOf(a.id);
        const rb = recent.indexOf(b.id);
        if (ra !== -1 || rb !== -1) return (ra === -1 ? 99 : ra) - (rb === -1 ? 99 : rb);
        return a.sortOrder - b.sortOrder;
      }),
    [active, recent],
  );
  const instrument = active.find((i) => i.id === form.instrumentId);
  const methods = useMemo(() => (instrument ? supportedMethods(instrument) : []), [instrument]);
  const spec: InstrumentSpec | undefined = useMemo(
    () => (instrument ? (specForMethod(instrument, form.method) ?? undefined) : undefined),
    [instrument, form.method],
  );
  const isOptions = form.method === 'OPTIONS' && spec !== undefined;
  const computed = useMemo(() => composeSignal(form, spec), [form, spec]);

  // The method follows the instrument: one it does not support is switched for one it does.
  useEffect(() => {
    if (methods.length > 0 && !methods.includes(form.method)) {
      setForm((f) => switchMethod(f, methods[0] as TradingMethod));
    }
  }, [form.method, methods]);
  // Without default distances (options usually), levels are typed by hand.
  useEffect(() => {
    if (spec && !hasDefaultLevels(spec) && !form.custom) setForm((f) => ({ ...f, custom: true }));
  }, [spec, form.custom]);

  const focusField = useCallback((name: string | null) => {
    if (!name) return;
    const el = fieldRefs.current[name];
    if (!el) return;
    const target = el.matches('input, select, textarea, button')
      ? el
      : el.querySelector<HTMLElement>('input:checked, input:not([disabled]), button:not([disabled])');
    target?.focus();
  }, []);
  // A keyboard action asked for the next field: put the cursor there once the form has updated.
  useEffect(() => {
    if (!focusNext.current) return;
    focusNext.current = false;
    focusField(firstIncompleteField(form, spec, computed));
  }, [form, spec, computed, focusField]);
  useEffect(() => setBlocker(null), [form]);

  // Restore work in progress: a refresh or an accidental navigation must not lose a signal.
  useEffect(() => {
    if (hydrated.current || !instruments.data) return;
    hydrated.current = true;
    const recentIds = readStorage<string[]>('local', RECENT_KEY) ?? [];
    setRecent(recentIds);
    // Publishing a trial for real is filled in from the trial below, never from work in progress.
    if (params.get('from')) return;
    // Reusing an earlier trade carries only its instrument and direction. Prices are always fresh.
    const reuse = active.find((i) => i.symbol === params.get('symbol'));
    if (reuse) {
      const direction = params.get('direction');
      const method = params.get('method') === 'OPTIONS' ? 'OPTIONS' : 'REGULAR';
      setForm((f) => ({
        ...f,
        instrumentId: reuse.id,
        method,
        direction: direction === 'BUY' || direction === 'SELL' ? direction : null,
      }));
      return;
    }
    const saved = readStorage<{ form: FormState; draftRef: { id: string; version: number } | null }>(
      'session',
      STORAGE_KEY,
    );
    if (saved?.form) {
      setForm({ ...EMPTY, ...saved.form });
      setDraftRef(saved.draftRef);
      if (saved.form.commentary || saved.form.templateId) setMoreOpen(true);
      return;
    }
    const first = active.slice().sort((a, b) => {
      const ra = recentIds.indexOf(a.id);
      const rb = recentIds.indexOf(b.id);
      if (ra !== -1 || rb !== -1) return (ra === -1 ? 99 : ra) - (rb === -1 ? 99 : rb);
      return a.sortOrder - b.sortOrder;
    })[0];
    if (first) setForm((f) => ({ ...f, instrumentId: first.id }));
  }, [active, instruments.data, params]);

  useEffect(() => {
    if (hydrated.current) writeStorage('session', STORAGE_KEY, { form, draftRef });
  }, [draftRef, form]);

  // "Publish for real" on a trial: the same setup as a new live trade with its own reference. The trial stays a
  // trial; nothing about it changes.
  const fromId = params.get('from');
  const source = useQuery({
    queryKey: ['admin', 'trade', fromId],
    queryFn: () => api.get<AdminTradeDetail>(`/admin/trades/${fromId}`),
    enabled: Boolean(fromId),
  });
  const sourceApplied = useRef<string | null>(null);
  useEffect(() => {
    const t = source.data;
    if (!t || !instruments.data || sourceApplied.current === t.id || t.publishMode !== 'TRIAL') return;
    sourceApplied.current = t.id;
    const instrument = active.find((i) => i.symbol === t.symbol);
    const targets = [...t.targets.map((x) => x.originalPrice ?? x.price), '', '', ''].slice(0, 3) as [
      string,
      string,
      string,
    ];
    const upcoming = t.originalStopLoss === null;
    setDraftRef(null);
    setForm({
      ...EMPTY,
      instrumentId: instrument?.id ?? active[0]?.id ?? '',
      direction: t.direction,
      tradeType: t.tradeType ?? 'INTRADAY',
      entryType: t.entryType,
      entryLow: t.entryLow,
      entryHigh: t.entryType === 'RANGE' ? t.entryHigh : '',
      custom: !upcoming,
      levelsLater: upcoming,
      targets,
      stopLoss: t.originalStopLoss ?? '',
      offsets: t.entryType === 'SINGLE' ? targetOffsets(t.entryLow, targets) : [null, null, null],
      sources: upcoming ? [null, null, null] : ['typed', 'typed', 'typed'],
      priority: t.priority,
      category: t.category,
      method: t.option ? 'OPTIONS' : 'REGULAR',
      option: t.option ? { expiry: t.option.expiry, strike: t.option.strike, right: t.option.right } : NO_OPTION,
      commentary: t.commentary ?? '',
      basedOn: { id: t.id, ref: t.ref },
    });
    if (t.commentary) setMoreOpen(true);
  }, [active, instruments.data, source.data]);

  const set = useCallback(
    <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value })),
    [],
  );

  /**
   * The entry as typed. Targets typed by hand keep their distance from it, so they move with it: entry 100 with
   * targets 130, 160 and 200, changed to 110, gives 140, 170 and 210. The stop-loss stays where it was put.
   */
  const setEntry = useCallback((value: string) => {
    setForm((f) =>
      followsEntry(f)
        ? { ...f, entryLow: value, targets: targetsForEntry(value, f.targets, f.offsets) as FormState['targets'] }
        : { ...f, entryLow: value },
    );
  }, []);
  /** Once the entry is settled, targets typed before it get their distance from it. */
  const settleEntry = useCallback(() => {
    setForm((f) => (followsEntry(f) ? { ...f, offsets: fillTargetOffsets(f.entryLow, f.targets, f.offsets) } : f));
  }, []);
  /** A target typed by hand: its distance from the entry is measured again from what was typed. */
  const setTarget = useCallback((i: number, value: string) => {
    setForm((f) => {
      const targets = [...f.targets] as FormState['targets'];
      targets[i] = value;
      const offsets = [...f.offsets];
      offsets[i] = f.entryType === 'SINGLE' ? targetOffset(f.entryLow, value) : null;
      const sources = [...f.sources];
      sources[i] = 'typed';
      return { ...f, targets, offsets, sources };
    });
  }, []);

  /**
   * Manual levels start from the instrument's default distances: targets not typed by hand read the entry plus
   * Target 1, 2 and 3's default distance, and keep up with the entry, the direction and the instrument until typed
   * over. The stop-loss is left to the administrator.
   */
  useEffect(() => {
    setForm((f) => {
      if (!followsEntry(f)) return f;
      const next = withDefaultTargets({
        spec,
        direction: f.direction,
        entry: f.entryLow,
        targets: f.targets,
        offsets: f.offsets,
        sources: f.sources,
      });
      return next ? { ...f, ...next, targets: next.targets as FormState['targets'] } : f;
    });
  }, [spec, form.direction, form.entryLow, form.entryType, form.custom, form.sources]);

  const loadDraft = useCallback(
    (row: DraftRow) => {
      const d = row.draft;
      const targets = [...(d.targets ?? []), '', '', ''].slice(0, 3) as [string, string, string];
      setForm({
        ...EMPTY,
        instrumentId: d.instrumentId ?? active[0]?.id ?? '',
        direction: d.direction ?? null,
        tradeType: d.tradeType ?? 'INTRADAY',
        entryType: d.entryType ?? 'SINGLE',
        entryLow: d.entryLow ?? '',
        entryHigh: d.entryHigh ?? '',
        custom: (d.targets?.length ?? 0) > 0 || Boolean(d.stopLoss),
        targets,
        stopLoss: d.stopLoss ?? '',
        priority: d.priority ?? 'NORMAL',
        templateId: d.templateId ?? '',
        commentary: d.commentary ?? '',
        method: d.tradingMethod ?? (d.option ? 'OPTIONS' : 'REGULAR'),
        option: d.option
          ? { expiry: d.option.expiry ?? '', strike: d.option.strike ?? '', right: d.option.right ?? null }
          : NO_OPTION,
        category: d.category ?? 'REGULAR',
        publishMode: d.publishMode ?? 'LIVE',
        offsets: (d.entryType ?? 'SINGLE') === 'SINGLE' ? targetOffsets(d.entryLow ?? '', targets) : [null, null, null],
        sources: (d.targets?.length ?? 0) > 0 || d.stopLoss ? ['typed', 'typed', 'typed'] : [null, null, null],
      });
      setDraftRef({ id: row.id, version: row.version });
      if (d.commentary || d.templateId) setMoreOpen(true);
      toast.success('Draft opened');
    },
    [active],
  );

  const draftParam = params.get('draft');
  useEffect(() => {
    const row = drafts.data?.drafts.find((d) => d.id === draftParam);
    if (row && !draftRef) loadDraft(row);
  }, [draftParam, drafts.data, draftRef, loadDraft]);

  // Same contents, same key: a double click or a retry after a lost response cannot publish twice.
  const fields = useMemo(
    () => ({
      instrumentId: form.instrumentId,
      tradingMethod: form.method,
      direction: form.direction as Direction,
      tradeType: form.tradeType,
      entryType: form.entryType,
      entryLow: computed.entry?.low ?? '',
      entryHigh: computed.entry?.high ?? '',
      targets: computed.targets,
      stopLoss: computed.upcoming ? undefined : computed.stopLoss,
      priority: form.priority,
      category: form.category,
      publishMode: form.basedOn ? ('LIVE' as const) : form.publishMode,
      basedOnTrialId: form.basedOn?.id,
      templateId: computed.upcoming ? null : form.templateId || null,
      commentary: form.commentary.trim() || undefined,
      option: computed.option,
    }),
    [form, computed],
  );
  const trial = fields.publishMode === 'TRIAL';
  const defaultMode = platform.data?.signalStartMode ?? 'AWAITING_ENTRY';
  const defaultWindow = platform.data?.entryExpiryMinutesDefault ?? 0;
  const startsActive =
    !computed.upcoming && (form.startAs === 'DEFAULT' ? defaultMode === 'ACTIVE' : form.startAs === 'ACTIVE');
  const windowOptions = [...new Set([...ENTRY_WINDOW_CHOICES])].filter((m) => m !== defaultWindow);
  /** Worked out when the button is pressed, so a long review does not shorten the window. */
  const startFields = () => ({
    activateOnPublish: computed.upcoming || form.startAs === 'DEFAULT' ? undefined : form.startAs === 'ACTIVE',
    entryExpiresAt: startsActive
      ? undefined
      : form.window === 'NONE'
        ? null
        : form.window === 'CUSTOM'
          ? form.deadline
            ? new Date(form.deadline).toISOString()
            : undefined
          : form.window === 'DEFAULT'
            ? undefined
            : new Date(Date.now() + Number(form.window) * 60_000).toISOString(),
  });
  const fieldsKey = `${JSON.stringify(fields)}#${form.startAs}#${form.window}#${form.deadline}#${cycle}`;
  const idempotencyKey = useMemo(() => {
    void fieldsKey;
    return crypto.randomUUID();
  }, [fieldsKey]);

  const publish = useMutation({
    mutationFn: (confirmDuplicate: boolean) =>
      api.post<{ tradeId: string; replayed: boolean; trade: AdminTradeDetail }>('/admin/signals', {
        ...fields,
        ...startFields(),
        idempotencyKey,
        confirmDuplicate,
        draftId: draftRef?.id,
        draftVersion: draftRef?.version,
      }),
    onSuccess: (result) => {
      setPublished(result.trade);
      setReviewOpen(false);
      const nextRecent = [form.instrumentId, ...recent.filter((id) => id !== form.instrumentId)].slice(0, 8);
      setRecent(nextRecent);
      writeStorage('local', RECENT_KEY, nextRecent);
      writeStorage('session', STORAGE_KEY, null);
      void client.invalidateQueries({ queryKey: ['admin'] });
    },
  });

  const saveDraft = useMutation({
    mutationFn: async () => {
      const body: DraftInput = {
        instrumentId: form.instrumentId || null,
        tradingMethod: form.method,
        direction: form.direction,
        tradeType: form.tradeType,
        entryType: form.entryType,
        entryLow: form.entryLow.trim() || null,
        entryHigh: form.entryHigh.trim() || null,
        targets: form.custom ? form.targets.map((t) => t.trim()).filter(Boolean) : [],
        stopLoss: form.custom ? form.stopLoss.trim() || null : null,
        option: isOptions
          ? {
              expiry: form.option.expiry || null,
              strike: form.option.strike.trim() || null,
              right: form.option.right,
            }
          : null,
        priority: form.priority,
        category: form.category,
        publishMode: form.basedOn ? 'LIVE' : form.publishMode,
        templateId: form.templateId || null,
        commentary: form.commentary.trim() || undefined,
      };
      return draftRef
        ? api.put<DraftRow>(`/admin/drafts/${draftRef.id}`, body)
        : api.post<DraftRow>('/admin/drafts', body);
    },
    onSuccess: (row) => {
      setDraftRef({ id: row.id, version: row.version });
      void client.invalidateQueries({ queryKey: ['admin', 'drafts'] });
      toast.success('Draft saved');
    },
    onError: (e) => toast.error((e as ApiError).message),
  });

  const discardDraft = useMutation({
    mutationFn: (id: string) => api.delete(`/admin/drafts/${id}`),
    onSuccess: (_r, id) => {
      if (draftRef?.id === id) setDraftRef(null);
      void client.invalidateQueries({ queryKey: ['admin', 'drafts'] });
    },
  });

  const canReview = Boolean(spec && form.direction && isSignalReady(computed));

  const reset = useCallback(() => {
    setPublished(null);
    setDraftRef(null);
    setShots([]);
    publish.reset();
    setCycle((c) => c + 1);
    setAttempted(false);
    setForm((f) => ({ ...EMPTY, instrumentId: f.instrumentId, method: f.method }));
    router.replace('/admin/compose');
    focusNext.current = true;
  }, [publish, router]);

  /** Another instrument: its own contract (a strike belongs to one underlying), and a method it supports. */
  const chooseInstrument = useCallback(
    (id: string) => {
      setForm((f) => {
        if (f.instrumentId === id) return f;
        const next = { ...f, instrumentId: id, option: { ...NO_OPTION, right: f.option.right }, stash: {} };
        const chosen = active.find((i) => i.id === id);
        const offered = chosen ? supportedMethods(chosen) : [];
        return offered.length > 0 && !offered.includes(f.method)
          ? switchMethod(next, offered[0] as TradingMethod)
          : next;
      });
    },
    [active],
  );

  // Single-key shortcuts for the fastest path. Never while typing in a field or with a dialog open.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (published) {
        // Not while typing in the activation dialog, or with any dialog open.
        if (typing || document.querySelector('[role="dialog"]')) return;
        if (event.key.toLowerCase() === 'n') {
          event.preventDefault();
          reset();
        }
        return;
      }
      if (reviewOpen || typing) return;
      const key = event.key.toLowerCase();
      if (key === 'b' || key === 's') {
        event.preventDefault();
        set('direction', key === 'b' ? 'BUY' : 'SELL');
        // Then on to the next field still to fill in: call or put first for options, never past the contract.
        focusNext.current = true;
      } else if (/^[1-9]$/.test(key)) {
        const chosen = ordered[Number(key) - 1];
        if (chosen) {
          event.preventDefault();
          chooseInstrument(chosen.id);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [chooseInstrument, ordered, published, reset, reviewOpen, set]);

  /**
   * Automatic levels from the instrument's distances, or prices typed by hand. Switching to manual starts from the
   * automatic levels when there are any, so nothing has to be typed twice.
   */
  const setManual = (manual: boolean) => {
    if (manual === form.custom) return;
    if (manual && computed.auto) {
      const [a = '', b = '', c = ''] = computed.auto.targets;
      setForm((f) => ({
        ...f,
        custom: true,
        targets: [a, b, c],
        offsets: targetOffsets(f.entryLow, [a, b, c]),
        sources: [a, b, c].map((t) => (t ? 'default' : null)),
        stopLoss: computed.auto?.stopLoss ?? '',
      }));
    } else {
      setForm((f) => ({
        ...f,
        custom: manual,
        offsets: manual ? targetOffsets(f.entryLow, f.targets) : f.offsets,
      }));
    }
  };

  /**
   * Review, or the first thing still missing: the cursor goes to it, in the order of the form, with one short line
   * saying what it needs. Enter in any field does the same, so the keyboard walks the form in order.
   */
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canReview) {
      setReviewOpen(true);
      return;
    }
    setAttempted(true);
    const field = firstIncompleteField(form, spec, computed);
    setBlocker(incompleteFieldMessage(field, spec, computed));
    // The message is set after the form change that clears it, so it stays until the next edit.
    queueMicrotask(() => focusField(field));
  };

  // Review and Save draft. On a phone or tablet they float at the bottom of the form; on a desktop they sit under the
  // preview, beside the form rather than over it, so they never cover a control.
  const wide = useMediaQuery('(min-width: 1024px)', false);
  const actions = (
    <>
      {blocker && (
        <p role="alert" className="-mb-2 text-[13px] font-medium text-stop" data-testid="composer-blocker">
          {blocker}
        </p>
      )}
      <div
        data-sticky-actions={wide ? undefined : true}
        className={clsx(
          'flex gap-2',
          wide ? 'flex-col' : 'sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom)+8px)] z-20 items-center',
        )}
      >
        <Button
          type="submit"
          form="compose-form"
          variant="primary"
          size="lg"
          disabled={!spec}
          className={clsx('whitespace-normal!', wide ? 'w-full' : 'flex-1 shadow-float')}
        >
          <span>
            Review<span className={clsx(trial && 'max-sm:sr-only')}> and publish</span>
            {trial && ' trial'}
          </span>
          <span className="max-md:hidden">
            <Kbd>Enter</Kbd>
          </span>
        </Button>
        <Button
          size="lg"
          className={clsx(!wide && 'shadow-float')}
          loading={saveDraft.isPending}
          onClick={() => saveDraft.mutate()}
          disabled={!form.instrumentId}
        >
          Save<span className="max-[359px]:sr-only"> draft</span>
        </Button>
      </div>
    </>
  );

  const signalTemplates = (templates.data?.templates ?? []).filter(
    (t) => t.active && isTemplateForDirection(t.kind, form.direction),
  );
  const chosenTemplate = useMemo(() => {
    const all = templates.data?.templates ?? [];
    if (form.templateId && !computed.upcoming) return all.find((t) => t.id === form.templateId);
    const kind = defaultSignalTemplateKind(form.direction, form.priority, computed.upcoming);
    return all.find((t) => t.kind === kind && t.isDefault);
  }, [computed.upcoming, form.direction, form.priority, form.templateId, templates.data]);

  const previewEvent: FeedEvent | null = useMemo(
    () =>
      spec && form.direction
        ? previewSignalEvent({
            spec,
            direction: form.direction,
            composed: computed,
            priority: form.priority,
            commentary: form.commentary,
            template: chosenTemplate,
            tradeType: form.tradeType,
            category: form.category,
            publishMode: fields.publishMode,
          })
        : null,
    [
      chosenTemplate,
      computed,
      fields.publishMode,
      form.category,
      form.commentary,
      form.direction,
      form.priority,
      form.tradeType,
      spec,
    ],
  );

  if (instruments.isPending) return <Loading rows={2} label="Loading the composer" />;
  if (instruments.isError) return <ErrorState error={instruments.error} onRetry={() => void instruments.refetch()} />;
  if (active.length === 0) {
    return (
      <ErrorState
        error={new ApiError(0, 'NONE', 'No instruments are switched on. Add or enable one first.')}
        title="Nothing to publish on"
      />
    );
  }

  if (published) return <Published trade={published} shots={shots} onAnother={reset} />;

  const duplicate =
    publish.error instanceof ApiError && publish.error.code === 'DUPLICATE_SIGNAL' ? publish.error : null;
  const fieldError = (field: string) => {
    const issue = computed.issues.find((i) => i.field === field);
    // A field not filled in yet is not an error until Review is pressed.
    if (issue?.code === 'REQUIRED' && !attempted) return undefined;
    return issue?.message;
  };
  // A bad entry makes every calculated level wrong too. Only the cause is worth showing.
  const entryIsBad = computed.issues.some((i) => i.field === 'entryLow' || i.field === 'entryHigh');
  const generalIssues = entryIsBad
    ? []
    : computed.issues.filter(
        (i) =>
          i.code !== 'REQUIRED' &&
          !i.field.startsWith('option.') &&
          !(form.custom && (i.field === 'stopLoss' || i.field.startsWith('targets.'))),
      );

  return (
    <>
      <PageHeader
        title={trial ? 'New trial trade' : 'New signal'}
        description={
          <span className="hidden md:inline">
            Keyboard: <Kbd>1</Kbd>–<Kbd>9</Kbd> instrument, <Kbd>B</Kbd>/<Kbd>S</Kbd> direction, <Kbd>Enter</Kbd>{' '}
            review, <Kbd>Enter</Kbd> publish.
          </span>
        }
      />
      {(drafts.data?.drafts.length ?? 0) > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <FileEdit className="size-4 text-muted" aria-hidden />
          <span className="text-[13px] text-muted">Drafts:</span>
          {drafts.data?.drafts.slice(0, 5).map((d) => (
            <span key={d.id} className="inline-flex items-center rounded-lg border border-line bg-surface">
              <button
                type="button"
                onClick={() => loadDraft(d)}
                className={clsx(
                  'rounded-l-lg px-2.5 py-1.5 text-[13px] hover:text-text max-md:min-h-11',
                  draftRef?.id === d.id ? 'font-semibold text-text' : 'text-muted',
                )}
              >
                {d.draft.direction ?? 'Untitled'} {active.find((i) => i.id === d.draft.instrumentId)?.symbol ?? ''}
                {d.draft.tradingMethod === 'OPTIONS' || d.draft.option ? ' options' : ''} {d.draft.entryLow ?? ''} ·{' '}
                {formatRelative(d.updatedAt)}
              </button>
              <button
                type="button"
                aria-label="Discard draft"
                onClick={() => discardDraft.mutate(d.id)}
                className="rounded-r-lg px-2 py-1.5 text-muted hover:text-stop max-md:min-h-11"
              >
                <Trash2 className="size-3.5" aria-hidden />
              </button>
            </span>
          ))}
        </div>
      )}
      {form.basedOn && (
        <div
          role="status"
          className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-line bg-surface px-4 py-3 text-sm"
        >
          <span className="min-w-0 flex-1">
            Publishing trial <span className="num font-semibold">{form.basedOn.ref}</span> for real, as a new live trade
            with its own reference. Check every price first. The trial stays a trial.
          </span>
          <Button size="sm" variant="ghost" onClick={reset}>
            Start afresh instead
          </Button>
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <form id="compose-form" onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <Destination
            value={fields.publishMode}
            locked={Boolean(form.basedOn)}
            onChange={(v) => set('publishMode', v)}
          />

          <Card className="flex flex-col gap-4 p-4 sm:p-5">
            <fieldset ref={bind('instrument')}>
              <legend className="mb-1.5 text-[13px] font-medium text-muted">Instrument</legend>
              <div className="flex flex-wrap gap-2">
                {ordered.map((i, n) => {
                  const on = form.instrumentId === i.id;
                  return (
                    <label
                      key={i.id}
                      className={clsx(
                        'relative flex h-11 cursor-pointer select-none items-center gap-2 rounded-lg border px-3.5 text-sm font-semibold transition-colors has-focus-visible:outline-2 has-focus-visible:outline-text',
                        on
                          ? 'border-text bg-raised'
                          : 'border-line text-muted hover:border-line-strong hover:text-text',
                      )}
                    >
                      <input
                        type="radio"
                        name="instrument"
                        className="sr-only"
                        checked={on}
                        onChange={() => chooseInstrument(i.id)}
                      />
                      {i.symbol}
                      {n < 9 && (
                        <span className="max-md:hidden">
                          <Kbd>{n + 1}</Kbd>
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            </fieldset>

            {methods.length > 1 ? (
              <div>
                <span className="mb-1.5 block text-[13px] font-medium text-muted">Trading method</span>
                <div ref={bind('method')} data-testid="trading-method">
                  <Segmented<TradingMethod>
                    label="Trading method"
                    value={form.method}
                    onChange={(m) => setForm((f) => switchMethod(f, m))}
                    options={methods.map((m) => ({ value: m, label: TRADING_METHOD_LABELS[m] }))}
                  />
                </div>
              </div>
            ) : (
              isOptions && (
                <p className="text-[13px] text-muted" data-testid="trading-method">
                  {instrument?.symbol} is traded as <span className="font-semibold text-text">options</span>.
                </p>
              )
            )}

            {isOptions ? (
              <StrategyGrid
                containerRef={bind('direction')}
                direction={form.direction}
                right={form.option.right}
                labels={spec?.optionLabels}
                error={attempted ? fieldError('option.right') : undefined}
                onChange={(direction, right) => setForm((f) => ({ ...f, direction, option: { ...f.option, right } }))}
              />
            ) : (
              <div ref={bind('direction')}>
                <Segmented
                  label="Direction"
                  size="lg"
                  value={form.direction}
                  // Choosing never moves the cursor: on a phone that opened the keyboard and skipped fields.
                  onChange={(v) => set('direction', v)}
                  options={[
                    {
                      value: 'BUY',
                      label: (
                        <>
                          <ArrowUpRight className="size-5" aria-hidden /> BUY
                          <span className="max-[359px]:sr-only"> / long</span>{' '}
                          <span className="max-md:hidden">
                            <Kbd>B</Kbd>
                          </span>
                        </>
                      ),
                      activeClassName: 'bg-buy-soft text-buy font-bold',
                    },
                    {
                      value: 'SELL',
                      label: (
                        <>
                          <ArrowDownRight className="size-5" aria-hidden /> SELL
                          <span className="max-[359px]:sr-only"> / short</span>{' '}
                          <span className="max-md:hidden">
                            <Kbd>S</Kbd>
                          </span>
                        </>
                      ),
                      activeClassName: 'bg-sell-soft text-sell font-bold',
                    },
                  ]}
                />
              </div>
            )}

            {isOptions && spec && (
              <fieldset className="flex flex-col gap-3 rounded-lg border border-line p-3" data-testid="option-contract">
                <legend className="px-1 text-[13px] font-medium text-muted">
                  Contract
                  {form.direction && form.option.right && (
                    <span className="ml-2 font-semibold text-text">
                      {optionStrategyLabel(form.direction, form.option.right)}
                    </span>
                  )}
                </legend>
                <div className="grid gap-3 min-[420px]:grid-cols-2">
                  <Field label="Expiry" error={fieldError('option.expiry')}>
                    {(c) => (
                      <Input
                        {...c}
                        ref={bind('option.expiry')}
                        type="date"
                        min={localToday()}
                        className="num h-11"
                        value={form.option.expiry}
                        onChange={(e) => set('option', { ...form.option, expiry: e.target.value })}
                      />
                    )}
                  </Field>
                  <Field label="Strike" error={fieldError('option.strike')}>
                    {(c) => (
                      <Input
                        {...c}
                        ref={bind('option.strike')}
                        className="num h-11 font-semibold"
                        inputMode="decimal"
                        autoComplete="off"
                        enterKeyHint="next"
                        value={form.option.strike}
                        onChange={(e) => set('option', { ...form.option, strike: e.target.value })}
                      />
                    )}
                  </Field>
                </div>
                {(instrument?.optionExpiries.length ?? 0) > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5" data-testid="used-expiries">
                    <span className="text-xs text-subtle">Used before:</span>
                    {instrument?.optionExpiries.map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => set('option', { ...form.option, expiry: d })}
                        className={clsx(
                          'num rounded-md border px-2 py-1 text-xs max-md:min-h-9',
                          form.option.expiry === d ? 'border-text font-semibold text-text' : 'border-line text-muted',
                        )}
                      >
                        {formatExpiry(d)}
                      </button>
                    ))}
                  </div>
                )}
                {(() => {
                  const line = contractPreview({
                    symbol: spec.symbol,
                    direction: form.direction,
                    right: form.option.right,
                    expiry: form.option.expiry,
                    strike: form.option.strike,
                    labels: spec.optionLabels,
                  });
                  return line ? (
                    <p
                      className="num rounded-md bg-bg px-2.5 py-2 text-sm font-semibold"
                      data-testid="contract-preview"
                    >
                      {line}
                    </p>
                  ) : null;
                })()}
                <p className="text-xs text-subtle">
                  Prices below are premiums, in {spec.quoteCurrency}.{spec.exchange ? ` Venue: ${spec.exchange}.` : ''}
                </p>
              </fieldset>
            )}

            <div>
              <div className="mb-1.5 flex items-center justify-between gap-3">
                <span className="text-[13px] font-medium text-muted" id="entry-type-label">
                  Entry
                </span>
                <Segmented
                  label="Entry type"
                  value={form.entryType}
                  onChange={(v) =>
                    setForm((f) => ({
                      ...f,
                      entryType: v,
                      offsets: v === 'SINGLE' ? targetOffsets(f.entryLow, f.targets) : f.offsets,
                    }))
                  }
                  className="w-44"
                  options={[
                    { value: 'SINGLE', label: 'Price' },
                    { value: 'RANGE', label: 'Range' },
                  ]}
                />
              </div>
              <div className={clsx('grid gap-3', form.entryType === 'RANGE' && 'grid-cols-2')}>
                <Field
                  label={
                    form.entryType === 'RANGE'
                      ? isOptions
                        ? 'Lower premium'
                        : 'Lower price'
                      : isOptions
                        ? 'Entry premium'
                        : 'Entry price'
                  }
                  error={fieldError('entryLow')}
                >
                  {(c) => (
                    <Input
                      {...c}
                      ref={bind('entryLow')}
                      enterKeyHint="next"
                      className="num h-12 text-lg font-semibold"
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder={
                        spec
                          ? isOptions
                            ? Number(0).toFixed(spec.pricePrecision)
                            : `e.g. ${Number(1).toFixed(spec.pricePrecision).replace('1', '3300')}`
                          : ''
                      }
                      value={form.entryLow}
                      onChange={(e) => setEntry(e.target.value)}
                      onBlur={settleEntry}
                    />
                  )}
                </Field>
                {form.entryType === 'RANGE' && (
                  <Field label={isOptions ? 'Upper premium' : 'Upper price'} error={fieldError('entryHigh')}>
                    {(c) => (
                      <Input
                        {...c}
                        ref={bind('entryHigh')}
                        enterKeyHint="next"
                        className="num h-12 text-lg font-semibold"
                        inputMode="decimal"
                        autoComplete="off"
                        value={form.entryHigh}
                        onChange={(e) => set('entryHigh', e.target.value)}
                      />
                    )}
                  </Field>
                )}
              </div>
            </div>
          </Card>

          <Card>
            <CardHeader
              title={isOptions ? 'Stop-loss and targets (premium)' : 'Stop-loss and targets'}
              description={
                computed.upcoming
                  ? 'Set when you activate the trade.'
                  : form.custom
                    ? form.sources.includes('default')
                      ? 'Your own prices. Targets start at the default distances from the entry; change any of them.'
                      : 'Your own prices. Targets keep their distance from the entry when it changes.'
                    : spec && spec.defaultStopPoints !== null && spec.defaultTargetPoints !== null
                      ? `${formatPoints(spec.defaultStopPoints)} pts stop, ${formatPoints(spec.defaultTargetPoints)} pts target. 1 pt = ${spec.pointSize} ${spec.quoteCurrency} on ${spec.symbol}.`
                      : undefined
              }
              action={
                computed.upcoming || (spec && !hasDefaultLevels(spec)) ? undefined : (
                  <Segmented<'AUTO' | 'MANUAL'>
                    label="Levels"
                    value={form.custom ? 'MANUAL' : 'AUTO'}
                    onChange={(v) => setManual(v === 'MANUAL')}
                    className="w-52"
                    options={[
                      { value: 'AUTO', label: 'Automatic' },
                      { value: 'MANUAL', label: 'Manual' },
                    ]}
                  />
                )
              }
            />
            <div className="border-t border-line px-4 py-4 sm:px-5">
              {form.entryType === 'RANGE' && (
                <div className="mb-4">
                  <Segmented<'NOW' | 'LATER'>
                    label="When to set them"
                    value={form.levelsLater ? 'LATER' : 'NOW'}
                    onChange={(v) => set('levelsLater', v === 'LATER')}
                    options={[
                      { value: 'NOW', label: 'Now' },
                      { value: 'LATER', label: 'At activation' },
                    ]}
                  />
                </div>
              )}
              {computed.upcoming ? (
                <p className="text-sm text-muted">
                  Subscribers see an upcoming trade with this entry zone. Enter the final entry, targets and stop-loss
                  when you activate it.
                </p>
              ) : !form.custom && (!form.direction || !computed.entry) ? (
                <p className="text-sm text-muted">Choose a direction and enter a price, and the levels appear here.</p>
              ) : form.custom ? (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Field label="Stop-loss" error={fieldError('stopLoss')}>
                    {(c) => (
                      <Input
                        {...c}
                        ref={bind('stopLoss')}
                        enterKeyHint="next"
                        className="num font-semibold text-stop"
                        inputMode="decimal"
                        autoComplete="off"
                        value={form.stopLoss}
                        onChange={(e) => set('stopLoss', e.target.value)}
                      />
                    )}
                  </Field>
                  {Array.from({ length: MAX_TARGETS }, (_, i) => (
                    <Field key={i} label={`Target ${i + 1}`} error={fieldError(`targets.${i}`)}>
                      {(c) => (
                        <Input
                          {...c}
                          ref={bind(`targets.${i}`)}
                          enterKeyHint="next"
                          className="num"
                          inputMode="decimal"
                          autoComplete="off"
                          value={form.targets[i]}
                          onChange={(e) => setTarget(i, e.target.value)}
                        />
                      )}
                    </Field>
                  ))}
                </div>
              ) : (
                <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
                  <div>
                    <dt className="text-xs text-muted">Stop-loss</dt>
                    <dd className="num text-lg font-semibold text-stop">
                      {spec ? formatPrice(spec, computed.auto?.stopLoss ?? '0') : ''}
                    </dd>
                  </div>
                  {computed.auto?.targets.map((t, i) => (
                    <div key={i}>
                      <dt className="text-xs text-muted">Target {i + 1}</dt>
                      <dd className="num text-lg font-semibold">{spec ? formatPrice(spec, t) : t}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {!form.custom && !computed.upcoming && computed.auto && (
                <details className="mt-3 text-[13px] text-muted">
                  <summary className="cursor-pointer select-none">How this was calculated</summary>
                  <ul className="num mt-1.5 flex flex-col gap-0.5 text-xs">
                    {computed.auto.explanation.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                  {computed.entry?.type === 'RANGE' && (
                    <p className="mt-1.5">
                      For a range, the target is measured from the far edge in the profit direction and the stop from
                      the far edge against it.
                    </p>
                  )}
                </details>
              )}
              {generalIssues.length > 0 && (
                <ul role="alert" className="mt-3 flex flex-col gap-1 text-[13px] text-stop">
                  {generalIssues.map((i) => (
                    <li key={`${i.field}-${i.code}`}>{i.message}</li>
                  ))}
                </ul>
              )}
            </div>
          </Card>

          <Card className="flex flex-col gap-4 p-4 sm:p-5">
            <h2 className="text-sm font-semibold">Trade style</h2>
            <div>
              <div className="mb-1.5 flex items-baseline justify-between gap-3">
                <span className="text-[13px] font-medium text-muted">Trade type</span>
                <span className="text-right text-xs text-subtle">{TRADE_TYPE_HINTS[form.tradeType]}</span>
              </div>
              <Segmented
                label="Trade type"
                value={form.tradeType}
                onChange={(v) => set('tradeType', v)}
                options={TRADE_TYPES.map((t) => ({
                  value: t,
                  label: TRADE_TYPE_LABELS[t],
                  activeClassName: clsx(
                    'bg-surface font-semibold ring-1',
                    t === 'SCALPING' && 'text-scalping ring-scalping/50',
                    t === 'INTRADAY' && 'text-intraday ring-intraday/50',
                    t === 'SWING' && 'text-swing ring-swing/50',
                  ),
                }))}
              />
            </div>
            <TradeFlags
              category={form.category}
              priority={form.priority}
              onCategory={(v) => set('category', v)}
              onPriority={(v) => set('priority', v)}
            />
          </Card>

          <Card className="flex flex-col p-4 sm:p-5">
            <h2 className="mb-4 text-sm font-semibold">Publishing</h2>
            <div className="flex flex-col gap-4">
              {!computed.upcoming && (
                <Labeled
                  label="Starts as"
                  hint={
                    startsActive
                      ? 'Active as soon as it is published. That is not a fill.'
                      : 'Waits for entry. Activate it from the trade page when the entry is reached.'
                  }
                >
                  <Segmented<'AWAITING_ENTRY' | 'ACTIVE'>
                    label="Starts as"
                    value={startsActive ? 'ACTIVE' : 'AWAITING_ENTRY'}
                    onChange={(v) => set('startAs', v === defaultMode ? 'DEFAULT' : v)}
                    options={[
                      {
                        value: 'AWAITING_ENTRY',
                        label: `Awaiting entry${defaultMode === 'AWAITING_ENTRY' ? ' (default)' : ''}`,
                      },
                      { value: 'ACTIVE', label: `Active now${defaultMode === 'ACTIVE' ? ' (default)' : ''}` },
                    ]}
                  />
                </Labeled>
              )}
              {!startsActive && (
                <div className={clsx('grid gap-4', form.window === 'CUSTOM' && 'sm:grid-cols-2')}>
                  <Field
                    label="Entry window"
                    hint="If it is not activated in time, it is cancelled automatically and subscribers are told not to enter."
                  >
                    {(c) => (
                      <Select {...c} value={form.window} onChange={(e) => set('window', e.target.value)}>
                        <option value="DEFAULT">
                          {defaultWindow > 0 ? `${entryWindowLabel(defaultWindow)} (default)` : 'No limit (default)'}
                        </option>
                        {windowOptions.map((m) => (
                          <option key={m} value={String(m)}>
                            {entryWindowLabel(m)}
                          </option>
                        ))}
                        {defaultWindow > 0 && <option value="NONE">No limit</option>}
                        <option value="CUSTOM">Until a set time…</option>
                      </Select>
                    )}
                  </Field>
                  {form.window === 'CUSTOM' && (
                    <Field label="Cancel if not active by">
                      {(c) => (
                        <Input
                          {...c}
                          type="datetime-local"
                          value={form.deadline}
                          onChange={(e) => set('deadline', e.target.value)}
                        />
                      )}
                    </Field>
                  )}
                </div>
              )}
            </div>
            <div className="mt-4 border-t border-line pt-4">
              <ScreenshotPicker shots={shots} onChange={setShots} />
            </div>
            <div className="mt-4 border-t border-line pt-3">
              <button
                type="button"
                aria-expanded={moreOpen}
                aria-controls="composer-more"
                onClick={() => setMoreOpen((v) => !v)}
                className="-mx-1 flex min-h-11 w-[calc(100%+0.5rem)] items-center justify-between gap-2 rounded px-1 text-left text-[13px] font-medium text-muted hover:text-text"
              >
                <span>
                  Commentary and template
                  {!moreOpen && (form.commentary.trim() || form.templateId) && (
                    <span className="ml-1.5 text-text">· in use</span>
                  )}
                </span>
                <ChevronDown className={clsx('size-4 transition-transform', moreOpen && 'rotate-180')} aria-hidden />
              </button>
              {moreOpen && (
                <div id="composer-more" className="mt-2 flex flex-col gap-4">
                  <Field
                    label="Commentary"
                    hint={
                      trial
                        ? 'Optional. Shown with the trial, to administrators only.'
                        : 'Optional. Shown to subscribers with the signal.'
                    }
                  >
                    {(c) => (
                      <Textarea
                        {...c}
                        rows={2}
                        maxLength={1000}
                        value={form.commentary}
                        onChange={(e) => set('commentary', e.target.value)}
                      />
                    )}
                  </Field>
                  {!computed.upcoming && (
                    <Field label="Template" hint="The wording of the alert. Automatic picks the usual one.">
                      {(c) => (
                        <Select {...c} value={form.templateId} onChange={(e) => set('templateId', e.target.value)}>
                          <option value="">Automatic</option>
                          {signalTemplates.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.favorite ? '★ ' : ''}
                              {t.name}
                            </option>
                          ))}
                        </Select>
                      )}
                    </Field>
                  )}
                </div>
              )}
            </div>
          </Card>

          {!wide && actions}
        </form>

        <aside className="flex flex-col gap-4 lg:sticky lg:top-7 lg:self-start" aria-label="Preview">
          <Card className={clsx(trial && 'border-dashed border-text/60')}>
            <CardHeader
              title={trial ? 'What administrators will see' : 'What subscribers will see'}
              action={trial ? <TrialBadge trial /> : undefined}
            />
            <div className="border-t border-line p-3">
              {previewEvent ? <FeedCard event={previewEvent} /> : <Skeleton className="h-36 w-full" />}
            </div>
          </Card>
          {wide && actions}
          {computed.risk && spec && computed.entry && (
            <Card>
              <CardHeader
                title="Distances"
                description={
                  computed.risk.isRange
                    ? `From the least favourable entry in the range (${formatPrice(spec, computed.risk.referenceEntry)}).`
                    : undefined
                }
              />
              <dl className="flex flex-col border-t border-line px-4 py-3 text-sm sm:px-5">
                <div className="flex justify-between gap-3 py-1">
                  <dt className="text-muted">To stop-loss</dt>
                  <dd className="num">
                    {formatPoints(computed.risk.stopPoints)} pts{' '}
                    <span className="text-muted">
                      ·{' '}
                      {toDec(computed.risk.stopDistance)
                        .dividedBy(toDec(computed.risk.referenceEntry))
                        .times(100)
                        .toFixed(2)}
                      %
                    </span>
                  </dd>
                </div>
                {computed.risk.targets.map((t) => (
                  <div key={t.index} className="flex justify-between gap-3 py-1">
                    <dt className="text-muted">To target {t.index}</dt>
                    <dd className="num">
                      {formatPoints(t.points)} pts <span className="text-muted">· ratio {t.rewardToRisk}</span>
                    </dd>
                  </div>
                ))}
              </dl>
              <p className="border-t border-line px-4 py-2.5 text-xs leading-relaxed text-subtle sm:px-5">
                Target distance divided by stop distance. Geometry only: it says nothing about probability or payoff.
              </p>
            </Card>
          )}
        </aside>
      </div>

      <Dialog
        open={reviewOpen}
        sheet
        onOpenChange={(open) => {
          setReviewOpen(open);
          if (!open) {
            publish.reset();
            setConfirmLive(false);
          }
        }}
        title={
          trial
            ? 'Publish this trial?'
            : form.basedOn
              ? `Publish ${form.basedOn.ref} for real?`
              : 'Publish this signal?'
        }
        description={
          trial
            ? 'Only administrators see it and get its alerts, marked TRIAL. Run it like any trade; it never counts in results and can never become a live trade.'
            : form.basedOn
              ? `This publishes a new live trade, with its own reference, to every active subscriber straight away. ${form.basedOn.ref} stays a trial.`
              : 'It goes to every active subscriber straight away. Later changes are shown as updates; a published signal cannot be edited silently.'
        }
        footer={
          <div className="flex w-full flex-col gap-2">
            {form.basedOn && (
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-line p-3 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 accent-current"
                  checked={confirmLive}
                  onChange={(e) => setConfirmLive(e.target.checked)}
                />
                <span>I mean to send this to every active subscriber as a new live trade.</span>
              </label>
            )}
            <Button
              autoFocus={!form.basedOn}
              variant="primary"
              size="lg"
              className="w-full"
              loading={publish.isPending}
              disabled={Boolean(form.basedOn) && !confirmLive}
              onClick={() => publish.mutate(duplicate !== null)}
            >
              {duplicate
                ? 'Publish anyway'
                : trial
                  ? 'Publish Trial Trade'
                  : form.basedOn
                    ? 'Publish live trade'
                    : 'Publish to subscribers'}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-4">
          <p
            className={clsx(
              'flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium',
              trial ? 'border border-dashed border-text/60' : 'bg-bg',
            )}
          >
            {trial ? (
              <FlaskConical className="size-4 shrink-0" aria-hidden />
            ) : (
              <Users className="size-4 shrink-0" aria-hidden />
            )}
            {trial ? 'To administrators only, as a trial' : 'To every active subscriber, with alerts'}
          </p>
          {previewEvent && <FeedCard event={previewEvent} />}
          {previewEvent && (
            <div className="rounded-lg bg-bg p-3">
              <p className="text-xs font-medium text-muted">Message text</p>
              <p className="mt-1 text-sm font-semibold">{previewEvent.title}</p>
              <p className="mt-0.5 whitespace-pre-line text-sm text-muted">{previewEvent.body}</p>
            </div>
          )}
          {duplicate ? (
            <div className="rounded-lg bg-update-soft p-3 text-sm text-update" role="alert">
              <p className="font-semibold">Possible duplicate</p>
              <p className="mt-0.5">{duplicate.message}</p>
              {duplicate.details?.tradeId && (
                <Link
                  href={`/admin/trades/${duplicate.details.tradeId}`}
                  className="mt-1 inline-block underline underline-offset-2"
                >
                  Open {duplicate.details.ref}
                </Link>
              )}
            </div>
          ) : (
            <FormError error={publish.error} />
          )}
          {shots.length > 0 && (
            <p className="text-[13px] text-muted">
              {shots.length === 1 ? 'The screenshot uploads' : `The ${shots.length} screenshots upload`} after the alert
              goes out, so they never delay it.
            </p>
          )}
        </div>
      </Dialog>
    </>
  );
}

const DESTINATIONS = [
  { value: 'LIVE', title: 'Subscribers', note: 'Every active subscriber, with alerts', icon: Users },
  { value: 'TRIAL', title: 'Trial', note: 'Administrators only. Never counted.', icon: FlaskConical },
] as const;

/**
 * Where the trade goes, chosen first and shown throughout: to subscribers, or as a trial only administrators see.
 * The server enforces who can see a trial; this only makes the choice impossible to miss.
 */
function Destination({
  value,
  locked,
  onChange,
}: {
  value: PublishMode;
  /** Publishing a trial for real: this one is live by definition. */
  locked: boolean;
  onChange: (value: PublishMode) => void;
}) {
  const trial = value === 'TRIAL';
  return (
    <div
      className={clsx(
        'rounded-2xl border p-3 sm:p-4',
        trial ? 'border-dashed border-text/60 bg-neutral-soft' : 'border-line bg-surface',
      )}
    >
      <fieldset>
        <legend className="mb-2 text-[13px] font-medium text-muted">Publish to</legend>
        <div className="grid grid-cols-2 gap-2">
          {DESTINATIONS.map(({ value: option, title, note, icon: Icon }) => {
            const on = value === option;
            const disabled = locked && option === 'TRIAL';
            return (
              <label
                key={option}
                className={clsx(
                  'relative flex min-h-14 select-none items-start gap-2.5 rounded-xl border px-3 py-2.5 transition-colors has-focus-visible:outline-2 has-focus-visible:outline-text',
                  disabled ? 'cursor-not-allowed opacity-45' : 'cursor-pointer',
                  on
                    ? option === 'TRIAL'
                      ? 'border-dashed border-text/60 bg-surface text-text'
                      : 'border-text bg-raised text-text'
                    : 'border-line text-muted hover:border-line-strong hover:text-text',
                )}
              >
                <input
                  type="radio"
                  name="publish-to"
                  className="sr-only"
                  checked={on}
                  disabled={disabled}
                  onChange={() => onChange(option)}
                />
                <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold">{title}</span>
                  <span className="block text-xs text-muted">{note}</span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      {trial && (
        <p className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
          <TrialBadge trial />
          Only administrators see this trade and get its alerts, marked TRIAL. It never counts in results and can never
          become a live trade.
        </p>
      )}
    </div>
  );
}

function Published({
  trade,
  shots,
  onAnother,
}: {
  trade: AdminTradeDetail;
  shots: { id: string; file: File; previewUrl: string; caption: string }[];
  onAnother: () => void;
}) {
  const queue = useScreenshotQueue(
    trade.id,
    shots.map((s) => ({ ...s, status: 'waiting' as const, progress: 0 })),
  );
  const live = useQuery({
    queryKey: ['admin', 'trade', trade.id],
    queryFn: () => api.get<AdminTradeDetail>(`/admin/trades/${trade.id}`),
    initialData: trade,
    refetchInterval: (query) => {
      const stage = query.state.data?.events[0]?.dispatch?.stage;
      return stage === 'COMPLETED' || stage === 'FAILED' ? false : 1000;
    },
  });
  const event = live.data.events[0];
  // Awaiting entry: activate it from here, through the same dialog and operation as the trade page.
  const canActivate = live.data.allowedActions.includes('ACTIVATE');
  return (
    <div className="mx-auto max-w-xl pt-6">
      <div role="status">
        <CheckCircle2 className="size-9 text-success" aria-hidden />
        <h1 className="mt-3 flex flex-wrap items-center gap-2 text-[22px] font-semibold tracking-tight">
          Published as <span className="num">{live.data.ref}</span>
          <TrialBadge trial={live.data.publishMode === 'TRIAL'} />
        </h1>
        <p className="mt-1 text-sm text-muted">
          {live.data.publishMode === 'TRIAL'
            ? 'A trial: only administrators see it and get its alerts. Run it like any trade from the trade page. It never counts in results.'
            : live.data.status === 'PUBLISHED' && live.data.stopLoss === null
              ? 'Subscribers see it as an upcoming trade. Activate it from the trade page with its final entry, targets and stop-loss.'
              : live.data.status === 'PUBLISHED'
                ? live.data.entryExpiresAt
                  ? `It is in every active subscriber’s feed, awaiting entry. If it is not activated by ${formatDateTime(live.data.entryExpiresAt)}, it is cancelled automatically.`
                  : 'It is in every active subscriber’s feed, awaiting entry. Activate it from the trade page when the entry is reached.'
                : trade.status === 'PUBLISHED' && live.data.status === 'ACTIVE'
                  ? 'Activated. It is active in every active subscriber’s feed.'
                  : 'It is now in every active subscriber’s feed, and the trade is active straight away.'}
        </p>
      </div>
      <Card className="mt-4 p-4">
        <p className="text-sm font-semibold">{event?.title}</p>
        <p className="mt-0.5 whitespace-pre-line text-sm text-muted">{event?.body}</p>
        <div className="mt-3 border-t border-line pt-3">
          <DispatchStatus dispatch={event?.dispatch ?? null} />
          <p className="mt-2 text-xs text-subtle">
            &ldquo;Accepted&rdquo; means a push service took the message. Browsers do not report whether a person saw
            it.
          </p>
        </div>
      </Card>
      {queue.shots.length > 0 && (
        <Card className="mt-4 p-4">
          <p className="mb-2 text-sm font-semibold">Screenshots</p>
          <UploadQueue shots={queue.shots} onRetry={queue.retry} onDismiss={queue.dismiss} />
        </Card>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <Link href={`/admin/trades/${trade.id}`} className={buttonClass(canActivate ? 'secondary' : 'primary', 'lg')}>
          <ExternalLink className="size-4" aria-hidden /> Open trade
        </Link>
        {canActivate && <ActivateButton trade={live.data} size="lg" />}
        <Button size="lg" autoFocus onClick={onAnother}>
          <Plus className="size-4" aria-hidden /> Publish another <Kbd>N</Kbd>
        </Button>
      </div>
    </div>
  );
}

export default function ComposePage() {
  return (
    <Suspense>
      <Composer />
    </Suspense>
  );
}
