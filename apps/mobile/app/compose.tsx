import Ionicons from '@expo/vector-icons/Ionicons';
import {
  ACTIONS,
  type AdminTradeDetail,
  composeSignal,
  defaultSignalTemplateKind,
  type Direction,
  type DraftInput,
  type DraftRow,
  ENTRY_WINDOW_CHOICES,
  entryWindowLabel,
  type EntryType,
  formatDateTime,
  formatPoints,
  formatPrice,
  type InstrumentRow,
  isSignalReady,
  type PlatformSettings,
  isTemplateForDirection,
  previewSignalEvent,
  type Priority,
  type TemplateRow,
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
  formatExpiry,
  contractPreview,
  firstIncompleteField,
  formatExpiryLong,
  hasDefaultLevels,
  incompleteFieldMessage,
  type InstrumentSpec,
  levelsAreManual,
  type OptionLabels,
  OPTION_STRATEGIES,
  type OptionRight,
  optionStrategyLabel,
  rightCode,
  specForMethod,
  supportedMethods,
  TRADING_METHOD_LABELS,
  type TradingMethod,
  tradeKindLabel,
  tradeName,
} from '@signaldesk/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ActivateTradeButton, DispatchStatus } from '@/admin/parts';
import { PublishedUploads, ScreenshotPicker } from '@/admin/Screenshots';
import { TradeFlags } from '@/admin/TradeFlags';
import { api, ApiError } from '@/lib/api';
import { newKey } from '@/lib/ids';
import type { PendingShot } from '@/lib/screenshots';
import { prefs, secure } from '@/lib/storage';
import { FeedCard, Levels, TrialBadge } from '@/trade';
import { useColors } from '@/theme';
import { radius, space } from '@/theme/tokens';
import {
  Button,
  Card,
  Chip,
  ChipRow,
  Divider,
  errorMessage,
  ErrorState,
  Field,
  FormError,
  type InputHandle,
  KeyboardArea,
  Loading,
  ModalFrame,
  Notice,
  PriceField,
  Segmented,
  Sheet,
  T,
  ToggleRow,
  useToast,
} from '@/ui';

interface FormState {
  instrumentId: string;
  direction: Direction | null;
  /** Scalping, Intraday or Swing: always set, Intraday unless changed. */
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
  /** DEFAULT: the platform's entry window. NONE: no limit. Otherwise minutes. */
  window: string;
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
  /** Options only: the contract. Call or put is chosen with the side (Buy Call...), stored apart from it. */
  option: { expiry: string; strike: string; right: OptionRight | null };
  /** Regular or options, among the methods the instrument supports. Chosen automatically when there is one. */
  method: TradingMethod;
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

/** The method a saved form, draft or trade was written for: an option contract means options. */
function methodOf(saved: {
  tradingMethod?: TradingMethod | null;
  method?: TradingMethod;
  option?: unknown;
}): TradingMethod {
  return saved.tradingMethod ?? saved.method ?? (saved.option ? 'OPTIONS' : 'REGULAR');
}

/** "20261231" typed on a number pad reads "2026-12-31": the dashes go in as the digits arrive. */
function typedDate(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 4) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 4)}-${digits.slice(4)}`;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`;
}

/** Where on the screen a field lives, to scroll to it when it is the one still to fill in. */
type Section = 'instrument' | 'direction' | 'contract' | 'entry' | 'levels';
function sectionOf(field: string): Section {
  if (field === 'instrument') return 'instrument';
  if (field === 'direction' || field === 'option.right') return 'direction';
  if (field.startsWith('option.')) return 'contract';
  if (field.startsWith('entry')) return 'entry';
  return 'levels';
}

const NO_OPTION: FormState['option'] = { expiry: '', strike: '', right: null };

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

const RECENT_KEY = 'recent-instruments';

function Compose() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    direction?: string;
    symbol?: string;
    draft?: string;
    from?: string;
    method?: string;
  }>();
  const c = useColors();
  const client = useQueryClient();
  const toast = useToast();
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
    enabled: Boolean(params.draft),
  });
  const platform = useQuery({
    queryKey: ['admin', 'settings'],
    queryFn: () => api.get<PlatformSettings>('/admin/settings'),
  });

  const [form, setForm] = useState<FormState>(EMPTY);
  const [advanced, setAdvanced] = useState(false);
  const [draftRef, setDraftRef] = useState<{ id: string; version: number } | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [published, setPublished] = useState<AdminTradeDetail | null>(null);
  /** Chosen screenshots: kept on this screen only, and uploaded after the signal is published. */
  const [shots, setShots] = useState<PendingShot[]>([]);
  const [cycle, setCycle] = useState(0);
  const [recent, setRecent] = useState<string[]>([]);
  const hydrated = useRef(false);
  const [restored, setRestored] = useState(false);
  const scroll = useRef<ScrollViewInstance>(null);
  const sectionY = useRef<Partial<Record<Section, number>>>({});
  const expiryInput = useRef<InputHandle>(null);
  const strikeInput = useRef<InputHandle>(null);
  const entryInput = useRef<InputHandle>(null);
  const entryHighInput = useRef<InputHandle>(null);
  const stopInput = useRef<InputHandle>(null);
  const targetInputs = useRef<(InputHandle | null)[]>([]);
  /** Publishing was tried with something missing: from then on, empty fields say so. */
  const [attempted, setAttempted] = useState(false);
  const [blocker, setBlocker] = useState<string | null>(null);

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
  const manual = levelsAreManual(form, spec);
  /** A field's problem. "Still empty" is said only once publishing was tried: before that it is just not done yet. */
  const fieldError = (field: string) =>
    computed.issues.find((i) => i.field === field && (attempted || i.code !== 'REQUIRED'))?.message;
  // Under the levels: a problem not shown on a field of its own.
  const levelsIssue = computed.issues.find(
    (i) =>
      (attempted || i.code !== 'REQUIRED') &&
      i.field !== 'entryLow' &&
      i.field !== 'entryHigh' &&
      !i.field.startsWith('option.') &&
      !(manual && (i.field === 'stopLoss' || i.field.startsWith('targets.'))),
  );

  const set = useCallback(
    <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value })),
    [],
  );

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
  // Any change answers the message about what was missing.
  useEffect(() => setBlocker(null), [form]);

  /** Another instrument: its own contract (a strike belongs to one underlying), and a method it supports. */
  const chooseInstrument = useCallback(
    (id: string) => {
      setForm((f) => {
        if (f.instrumentId === id) return f;
        const next: FormState = { ...f, instrumentId: id, option: { ...NO_OPTION, right: f.option.right }, stash: {} };
        const chosen = active.find((i) => i.id === id);
        const offered = chosen ? supportedMethods(chosen) : [];
        return offered.length > 0 && !offered.includes(f.method)
          ? switchMethod(next, offered[0] as TradingMethod)
          : next;
      });
    },
    [active],
  );

  /** Brings a field into view and, when it is typed into, puts the cursor there. Never moves past an empty one. */
  const focusField = useCallback((field: string | null) => {
    if (!field) return;
    const y = sectionY.current[sectionOf(field)];
    if (y !== undefined) scroll.current?.scrollTo({ y: Math.max(0, y - space.md), animated: true });
    const input =
      field === 'option.expiry'
        ? expiryInput.current
        : field === 'option.strike'
          ? strikeInput.current
          : field === 'entryLow'
            ? entryInput.current
            : field === 'entryHigh'
              ? entryHighInput.current
              : field === 'stopLoss'
                ? stopInput.current
                : field.startsWith('targets.')
                  ? (targetInputs.current[Number(field.slice('targets.'.length))] ?? null)
                  : null;
    input?.focus();
  }, []);
  const at = (section: Section) => (event: { nativeEvent: { layout: { y: number } } }) => {
    sectionY.current[section] = event.nativeEvent.layout.y;
  };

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

  // Restores work in progress: a phone call or a crash must not lose a signal being written.
  useEffect(() => {
    if (hydrated.current || !instruments.data) return;
    hydrated.current = true;
    void (async () => {
      const recentIds = (await prefs.get<string[]>(RECENT_KEY)) ?? [];
      setRecent(recentIds);
      const direction = params.direction === 'BUY' || params.direction === 'SELL' ? params.direction : null;
      const firstChoice = [...active].sort((a, b) => {
        const ra = recentIds.indexOf(a.id);
        const rb = recentIds.indexOf(b.id);
        if (ra !== -1 || rb !== -1) return (ra === -1 ? 99 : ra) - (rb === -1 ? 99 : rb);
        return a.sortOrder - b.sortOrder;
      })[0];
      const reuse = active.find((i) => i.symbol === params.symbol);
      if (reuse || direction) {
        // Reusing an earlier trade carries only its instrument, method and direction. Prices are always fresh.
        setForm((f) => ({
          ...f,
          instrumentId: reuse?.id ?? firstChoice?.id ?? '',
          direction,
          method: params.method === 'OPTIONS' ? 'OPTIONS' : 'REGULAR',
        }));
        setRestored(true);
        return;
      }
      if (params.draft || params.from) {
        setRestored(true);
        return;
      }
      const raw = await secure.getComposer();
      if (raw) {
        try {
          const saved = JSON.parse(raw) as { form: FormState; draftRef: { id: string; version: number } | null };
          if (saved.form.entryLow || saved.form.direction) {
            setForm({ ...EMPTY, ...saved.form, method: methodOf(saved.form), stash: saved.form.stash ?? {} });
            setDraftRef(saved.draftRef);
            if (
              saved.form.custom ||
              saved.form.commentary ||
              saved.form.priority !== 'NORMAL' ||
              saved.form.templateId
            ) {
              setAdvanced(true);
            }
            setRestored(true);
            return;
          }
        } catch {
          // A damaged save is not worth an error: start clean.
        }
      }
      if (firstChoice) setForm((f) => ({ ...f, instrumentId: firstChoice.id }));
      setRestored(true);
    })();
  }, [active, instruments.data, params.direction, params.draft, params.from, params.method, params.symbol]);

  useEffect(() => {
    if (restored) void secure.setComposer(JSON.stringify({ form, draftRef }));
  }, [draftRef, form, restored]);

  const draftRow = drafts.data?.drafts.find((d) => d.id === params.draft);
  useEffect(() => {
    if (!draftRow || draftRef) return;
    const d = draftRow.draft;
    setForm({
      ...EMPTY,
      instrumentId: d.instrumentId ?? active[0]?.id ?? '',
      direction: d.direction ?? null,
      tradeType: d.tradeType ?? 'INTRADAY',
      entryType: d.entryType ?? 'SINGLE',
      entryLow: d.entryLow ?? '',
      entryHigh: d.entryHigh ?? '',
      custom: (d.targets?.length ?? 0) > 0 || Boolean(d.stopLoss),
      targets: [...(d.targets ?? []), '', '', ''].slice(0, 3) as [string, string, string],
      stopLoss: d.stopLoss ?? '',
      priority: d.priority ?? 'NORMAL',
      templateId: d.templateId ?? '',
      commentary: d.commentary ?? '',
      option: d.option
        ? { expiry: d.option.expiry ?? '', strike: d.option.strike ?? '', right: d.option.right ?? null }
        : NO_OPTION,
      method: methodOf(d),
      category: d.category ?? 'REGULAR',
      publishMode: d.publishMode ?? 'LIVE',
      offsets:
        (d.entryType ?? 'SINGLE') === 'SINGLE'
          ? targetOffsets(d.entryLow ?? '', [...(d.targets ?? []), '', '', ''].slice(0, 3))
          : [null, null, null],
      sources: (d.targets?.length ?? 0) > 0 || d.stopLoss ? ['typed', 'typed', 'typed'] : [null, null, null],
    });
    setDraftRef({ id: draftRow.id, version: draftRow.version });
    if ((d.targets?.length ?? 0) > 0 || d.commentary || d.templateId) setAdvanced(true);
  }, [active, draftRef, draftRow]);

  // "Publish for real" on a trial: the same setup as a new live trade with its own reference. The trial stays a
  // trial; nothing about it changes.
  const source = useQuery({
    queryKey: ['admin', 'trade', params.from],
    queryFn: () => api.get<AdminTradeDetail>(`/admin/trades/${params.from}`),
    enabled: Boolean(params.from),
  });
  const sourceApplied = useRef<string | null>(null);
  useEffect(() => {
    const t = source.data;
    if (!t || !instruments.data || sourceApplied.current === t.id || t.publishMode !== 'TRIAL') return;
    sourceApplied.current = t.id;
    const targets = [...t.targets.map((x) => x.originalPrice ?? x.price), '', '', ''].slice(0, 3) as [
      string,
      string,
      string,
    ];
    const upcoming = t.originalStopLoss === null;
    setDraftRef(null);
    setForm({
      ...EMPTY,
      instrumentId: active.find((i) => i.symbol === t.symbol)?.id ?? active[0]?.id ?? '',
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
      commentary: t.commentary ?? '',
      basedOn: { id: t.id, ref: t.ref },
      option: t.option ? { expiry: t.option.expiry, strike: t.option.strike, right: t.option.right } : NO_OPTION,
      method: methodOf(t),
    });
    if (t.commentary) setAdvanced(true);
  }, [active, instruments.data, source.data]);
  /** Publishing a trial for real is never one tap: this is switched on on purpose first. */
  const [confirmLive, setConfirmLive] = useState(false);

  const fields = useMemo(
    () => ({
      instrumentId: form.instrumentId,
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
      tradingMethod: form.method,
    }),
    [computed, form],
  );
  const trial = fields.publishMode === 'TRIAL';
  // Same contents, same key: a double tap or a retry after a lost response cannot publish twice.
  const defaultMode = platform.data?.signalStartMode ?? 'AWAITING_ENTRY';
  const defaultWindow = platform.data?.entryExpiryMinutesDefault ?? 0;
  const startsActive =
    !computed.upcoming && (form.startAs === 'DEFAULT' ? defaultMode === 'ACTIVE' : form.startAs === 'ACTIVE');
  const fieldsKey = `${JSON.stringify(fields)}#${cycle}#${form.startAs}#${form.window}`;
  const idempotencyKey = useMemo(() => {
    void fieldsKey;
    return newKey();
  }, [fieldsKey]);
  // The window's end is worked out from the choice, and kept with the key, so a retry keeps the same instant.
  const deadline = useMemo(() => {
    void fieldsKey;
    if (startsActive || form.window === 'DEFAULT') return undefined;
    if (form.window === 'NONE') return null;
    return new Date(Date.now() + Number(form.window) * 60_000).toISOString();
  }, [fieldsKey, form.window, startsActive]);

  const publish = useMutation({
    mutationFn: (confirmDuplicate: boolean) =>
      api.post<{ tradeId: string; replayed: boolean; trade: AdminTradeDetail }>('/admin/signals', {
        ...fields,
        activateOnPublish: computed.upcoming || form.startAs === 'DEFAULT' ? undefined : form.startAs === 'ACTIVE',
        entryExpiresAt: deadline,
        idempotencyKey,
        confirmDuplicate,
        draftId: draftRef?.id,
        draftVersion: draftRef?.version,
      }),
    onSuccess: (result) => {
      setPublished(result.trade);
      setReviewing(false);
      const nextRecent = [form.instrumentId, ...recent.filter((id) => id !== form.instrumentId)].slice(0, 8);
      setRecent(nextRecent);
      void prefs.set(RECENT_KEY, nextRecent);
      void secure.setComposer(null);
      void client.invalidateQueries({ queryKey: ['admin'] });
    },
  });

  const saveDraft = useMutation({
    mutationFn: async () => {
      const body: DraftInput = {
        instrumentId: form.instrumentId || null,
        direction: form.direction,
        tradeType: form.tradeType,
        entryType: form.entryType,
        entryLow: form.entryLow.trim() || null,
        entryHigh: form.entryHigh.trim() || null,
        targets: form.custom ? form.targets.map((t) => t.trim()).filter(Boolean) : [],
        stopLoss: form.custom ? form.stopLoss.trim() || null : null,
        option: isOptions
          ? { expiry: form.option.expiry || null, strike: form.option.strike.trim() || null, right: form.option.right }
          : null,
        tradingMethod: form.method,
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
      void client.invalidateQueries({ queryKey: ['admin'] });
      toast({ title: 'Draft saved', tone: 'success' });
    },
    onError: (error) => toast({ title: 'Draft not saved', body: errorMessage(error), tone: 'error' }),
  });

  const allTemplates = useMemo(() => templates.data?.templates ?? [], [templates.data]);
  const signalTemplates = allTemplates.filter((t) => t.active && isTemplateForDirection(t.kind, form.direction));
  const chosenTemplate = useMemo(() => {
    if (form.templateId && !computed.upcoming) return allTemplates.find((t) => t.id === form.templateId);
    const kind = defaultSignalTemplateKind(form.direction, form.priority, computed.upcoming);
    return allTemplates.find((t) => t.kind === kind && t.isDefault);
  }, [allTemplates, computed.upcoming, form.direction, form.priority, form.templateId]);

  const previewEvent = useMemo(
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

  const ready = Boolean(spec && form.direction && isSignalReady(computed));
  /** "Buy Call BTC/USD" or "BUY BTC/USD": what the Review button and the review sheet call this signal. */
  const signalName =
    spec && form.direction
      ? isOptions && form.option.right
        ? `${optionStrategyLabel(form.direction, form.option.right)} ${spec.symbol}`
        : `${form.direction} ${spec.symbol}`
      : '';
  /**
   * Review, or when something is still missing, say what in one line and go to it: the first empty or wrong field
   * in the order shown, never one further down.
   */
  const review = () => {
    if (ready) {
      publish.reset();
      setReviewing(true);
      return;
    }
    setAttempted(true);
    const field = firstIncompleteField(form, spec, computed);
    const message = incompleteFieldMessage(field, spec, computed);
    setBlocker(message);
    AccessibilityInfo.announceForAccessibility(message);
    focusField(field);
  };
  const duplicate =
    publish.error instanceof ApiError && publish.error.code === 'DUPLICATE_SIGNAL' ? publish.error : null;
  const hasWork = Boolean(form.entryLow || form.commentary || form.custom);

  const another = () => {
    setPublished(null);
    setDraftRef(null);
    publish.reset();
    setCycle((n) => n + 1);
    // The next signal starts with its side, so nothing is focused: the cursor never skips ahead to the entry.
    setForm((f) => ({ ...EMPTY, instrumentId: f.instrumentId, method: f.method }));
    setAttempted(false);
    setAdvanced(false);
    setShots([]);
  };

  if (published) return <Published trade={published} shots={shots} onAnother={another} onDone={() => router.back()} />;

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: c.bg }]} edges={['top', 'bottom']}>
      <View style={[styles.topBar, { borderBottomColor: c.line }]}>
        <T v="heading" accessibilityRole="header" style={{ flex: 1 }}>
          {trial ? 'New trial trade' : 'New signal'}
        </T>
        <Button
          testID="compose-save-draft"
          small
          variant="ghost"
          label="Save draft"
          disabled={!hasWork}
          loading={saveDraft.isPending}
          onPress={() => saveDraft.mutate()}
        />
        <Pressable
          testID="compose-close"
          accessibilityRole="button"
          accessibilityLabel="Close"
          hitSlop={8}
          onPress={() => router.back()}
          style={[styles.close, { backgroundColor: c.raised }]}
        >
          <Ionicons name="close" size={20} color={c.text} />
        </Pressable>
      </View>
      <KeyboardArea style={styles.fill}>
        <ScrollView
          ref={scroll}
          testID="compose-scroll"
          style={styles.fill}
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          {form.basedOn && (
            <Notice tone="neutral" icon="send-outline" title={`Publishing ${form.basedOn.ref} for real`}>
              As a new live trade with its own reference. Check every price first. The trial stays a trial.
            </Notice>
          )}
          {!form.basedOn && (
            <View style={{ gap: space.xs }}>
              <Segmented
                label="Publish to"
                options={[
                  { value: 'LIVE', label: 'Subscribers', testID: 'publish-to-live' },
                  { value: 'TRIAL', label: 'Trial', testID: 'publish-to-trial' },
                ]}
                value={fields.publishMode}
                onChange={(v) => set('publishMode', v)}
              />
              <T v="caption" c="muted" testID="publish-to-note">
                {trial
                  ? 'Only administrators see it and get its alerts, marked TRIAL. It never counts in results.'
                  : 'Every active subscriber gets it, with alerts.'}
              </T>
            </View>
          )}
          {instruments.isPending && <Loading rows={2} label="Loading instruments" />}
          {instruments.isError && <ErrorState error={instruments.error} onRetry={() => void instruments.refetch()} />}
          {instruments.data && active.length === 0 && (
            <Notice tone="update" title="No instruments are active">
              Add or activate one in the web admin first.
            </Notice>
          )}
          {ordered.length > 0 && (
            <View onLayout={at('instrument')}>
              <ChipRow>
                {ordered.map((item) => (
                  <Chip
                    key={item.id}
                    testID={`instrument-${item.symbol}`}
                    label={item.symbol}
                    on={form.instrumentId === item.id}
                    onPress={() => chooseInstrument(item.id)}
                  />
                ))}
              </ChipRow>
            </View>
          )}
          {methods.length > 1 ? (
            <View style={{ gap: space.xs }} testID="trading-method">
              <T v="small" c="muted" style={{ fontWeight: '500' }}>
                Trading method
              </T>
              <Segmented<TradingMethod>
                label="Trading method"
                options={methods.map((m) => ({ value: m, label: TRADING_METHOD_LABELS[m], testID: `method-${m}` }))}
                value={form.method}
                onChange={(m) => setForm((f) => switchMethod(f, m))}
              />
            </View>
          ) : (
            isOptions && (
              <T v="small" c="muted" testID="trading-method">
                {`${spec?.symbol ?? ''} is traded as options.`}
              </T>
            )
          )}
          <View onLayout={at('direction')}>
            {isOptions ? (
              <StrategyGrid
                direction={form.direction}
                right={form.option.right}
                labels={spec?.optionLabels}
                error={attempted ? fieldError('option.right') : undefined}
                onChange={(direction, right) => setForm((f) => ({ ...f, direction, option: { ...f.option, right } }))}
              />
            ) : (
              <View style={styles.directions}>
                <DirectionButton
                  direction="BUY"
                  on={form.direction === 'BUY'}
                  onPress={() => set('direction', 'BUY')}
                />
                <DirectionButton
                  direction="SELL"
                  on={form.direction === 'SELL'}
                  onPress={() => set('direction', 'SELL')}
                />
              </View>
            )}
          </View>
          {isOptions && spec && (
            <Card style={{ gap: space.sm }} testID="option-contract">
              <View onLayout={at('contract')} style={{ gap: space.sm }}>
                <T v="label" c="muted" style={{ textTransform: 'uppercase' }}>
                  Contract
                  {form.direction && form.option.right
                    ? ` · ${optionStrategyLabel(form.direction, form.option.right)}`
                    : ''}
                </T>
                <View style={styles.pair}>
                  <View style={styles.half}>
                    <Field
                      ref={expiryInput}
                      testID="option-expiry"
                      label="Expiry"
                      placeholder="YYYY-MM-DD"
                      keyboardType="number-pad"
                      autoCapitalize="none"
                      autoCorrect={false}
                      maxLength={10}
                      returnKeyType="next"
                      submitBehavior="submit"
                      onSubmitEditing={() => strikeInput.current?.focus()}
                      value={form.option.expiry}
                      onChangeText={(value) => set('option', { ...form.option, expiry: typedDate(value) })}
                      hint={
                        /^\d{4}-\d{2}-\d{2}$/.test(form.option.expiry)
                          ? formatExpiryLong(form.option.expiry)
                          : 'Year, month, day'
                      }
                      error={fieldError('option.expiry')}
                    />
                  </View>
                  <View style={styles.half}>
                    <PriceField
                      ref={strikeInput}
                      testID="option-strike"
                      label="Strike"
                      returnKeyType="next"
                      submitBehavior="submit"
                      onSubmitEditing={() => entryInput.current?.focus()}
                      value={form.option.strike}
                      onChange={(value) => set('option', { ...form.option, strike: value })}
                      error={fieldError('option.strike')}
                    />
                  </View>
                </View>
                {(instrument?.optionExpiries.length ?? 0) > 0 && (
                  <View style={{ gap: space.xs }} testID="used-expiries">
                    <T v="caption" c="subtle">
                      Used before
                    </T>
                    <ChipRow>
                      {(instrument?.optionExpiries ?? []).map((d) => (
                        <Chip
                          key={d}
                          testID={`expiry-${d}`}
                          label={formatExpiry(d)}
                          on={form.option.expiry === d}
                          onPress={() => set('option', { ...form.option, expiry: d })}
                        />
                      ))}
                    </ChipRow>
                  </View>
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
                    <View style={[styles.preview, { backgroundColor: c.bg }]}>
                      <T v="strong" num testID="contract-preview">
                        {line}
                      </T>
                    </View>
                  ) : null;
                })()}
                <T v="small" c="subtle">
                  {`Prices below are premiums, in ${spec.quoteCurrency}.${spec.exchange ? ` Venue: ${spec.exchange}.` : ''}`}
                </T>
              </View>
            </Card>
          )}
          <View style={{ gap: space.md }} onLayout={at('entry')}>
            <Segmented
              label="Entry type"
              options={[
                { value: 'SINGLE', label: isOptions ? 'Single premium' : 'Single price', testID: 'entry-single' },
                { value: 'RANGE', label: isOptions ? 'Premium range' : 'Price range', testID: 'entry-range' },
              ]}
              value={form.entryType}
              onChange={(value) =>
                setForm((f) => ({
                  ...f,
                  entryType: value,
                  offsets: value === 'SINGLE' ? targetOffsets(f.entryLow, f.targets) : f.offsets,
                }))
              }
            />
            {form.entryType === 'SINGLE' ? (
              <PriceField
                ref={entryInput}
                testID="entry-price"
                big
                label={isOptions ? 'Entry premium' : 'Entry'}
                value={form.entryLow}
                onChange={setEntry}
                onBlur={settleEntry}
                returnKeyType={manual ? 'next' : 'done'}
                submitBehavior={manual ? 'submit' : 'blurAndSubmit'}
                onSubmitEditing={() => manual && stopInput.current?.focus()}
                error={fieldError('entryLow')}
                placeholder={spec ? formatPrice(spec, '0').replace(/,/g, '') : '0.00'}
              />
            ) : (
              <View style={styles.pair}>
                <View style={styles.half}>
                  <PriceField
                    ref={entryInput}
                    testID="entry-low"
                    big
                    label="From"
                    value={form.entryLow}
                    onChange={(value) => set('entryLow', value)}
                    returnKeyType="next"
                    submitBehavior="submit"
                    onSubmitEditing={() => entryHighInput.current?.focus()}
                    error={fieldError('entryLow')}
                  />
                </View>
                <View style={styles.half}>
                  <PriceField
                    ref={entryHighInput}
                    testID="entry-high"
                    big
                    label="To"
                    value={form.entryHigh}
                    onChange={(value) => set('entryHigh', value)}
                    returnKeyType={manual && !form.levelsLater ? 'next' : 'done'}
                    submitBehavior={manual && !form.levelsLater ? 'submit' : 'blurAndSubmit'}
                    onSubmitEditing={() => manual && !form.levelsLater && stopInput.current?.focus()}
                    error={fieldError('entryHigh')}
                  />
                </View>
              </View>
            )}
          </View>
          <View onLayout={at('levels')}>
            <Card style={{ gap: space.md }} testID="compose-levels">
              {form.entryType === 'RANGE' && (
                <Segmented<'NOW' | 'LATER'>
                  label="When to set targets and stop-loss"
                  value={form.levelsLater ? 'LATER' : 'NOW'}
                  onChange={(v) => set('levelsLater', v === 'LATER')}
                  options={[
                    { value: 'NOW', label: 'Levels now', testID: 'compose-levels-now' },
                    { value: 'LATER', label: 'At activation', testID: 'compose-levels-later' },
                  ]}
                />
              )}
              {computed.upcoming ? (
                <T c="muted" testID="compose-upcoming">
                  Subscribers see an upcoming trade with this entry zone. Enter the final entry, targets and stop-loss
                  when you activate it.
                </T>
              ) : (
                <>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <T v="label" c="muted" style={{ textTransform: 'uppercase' }}>
                      {manual ? 'Your levels' : 'Calculated levels'}
                    </T>
                    {spec && !manual && spec.defaultTargetPoints !== null && spec.defaultStopPoints !== null && (
                      <T v="caption" c="subtle" num>
                        {`${formatPoints(spec.defaultTargetPoints)} / ${formatPoints(spec.defaultStopPoints)} pts`}
                      </T>
                    )}
                  </View>
                  {manual && form.sources.includes('default') && (
                    <T v="caption" c="subtle" testID="compose-default-targets">
                      Targets start at the default distances from the entry. Change any of them.
                    </T>
                  )}
                  {manual ? (
                    <View style={{ gap: space.md }}>
                      <PriceField
                        ref={stopInput}
                        testID="custom-stop"
                        label={isOptions ? 'Stop-loss premium' : 'Stop-loss'}
                        value={form.stopLoss}
                        onChange={(value) => set('stopLoss', value)}
                        returnKeyType="next"
                        submitBehavior="submit"
                        onSubmitEditing={() => targetInputs.current[0]?.focus()}
                        error={fieldError('stopLoss')}
                      />
                      {form.targets.map((value, i) => (
                        <PriceField
                          key={i}
                          ref={(el) => {
                            targetInputs.current[i] = el;
                          }}
                          testID={`custom-target-${i + 1}`}
                          label={i === 0 ? 'Target 1' : `Target ${i + 1} (optional)`}
                          value={value}
                          onChange={(next) => setTarget(i, next)}
                          returnKeyType={i < form.targets.length - 1 ? 'next' : 'done'}
                          submitBehavior={i < form.targets.length - 1 ? 'submit' : 'blurAndSubmit'}
                          onSubmitEditing={() => targetInputs.current[i + 1]?.focus()}
                          error={fieldError(`targets.${i}`)}
                        />
                      ))}
                    </View>
                  ) : spec && form.direction && computed.entry && computed.targets.length > 0 ? (
                    <Levels
                      big
                      precision={spec.pricePrecision}
                      targets={computed.targets.map((price, i) => ({ index: i + 1, price, status: 'OPEN' as const }))}
                      stopLoss={computed.stopLoss}
                    />
                  ) : (
                    <T c="muted">
                      {form.direction
                        ? 'Enter an entry price and the target and stop-loss appear here.'
                        : 'Choose BUY or SELL, then enter a price.'}
                    </T>
                  )}
                  {computed.risk && (
                    <>
                      <Divider />
                      <T v="small" c="muted" num testID="compose-risk">
                        {`Stop ${formatPoints(computed.risk.stopPoints)} pts`}
                        {computed.risk.targets
                          .map(
                            (t) =>
                              ` · Target ${t.index} ${formatPoints(t.points)} pts${t.rewardToRisk ? ` (1:${t.rewardToRisk})` : ''}`,
                          )
                          .join('')}
                      </T>
                    </>
                  )}
                  {levelsIssue && (
                    <T v="small" c="stop" testID="compose-issue">
                      {levelsIssue.message}
                    </T>
                  )}
                  {spec && hasDefaultLevels(spec) && (
                    <ToggleRow
                      testID="compose-custom"
                      label={ACTIONS.editLevelsManually}
                      value={form.custom}
                      onChange={(value) => {
                        if (value && computed.auto) {
                          const targets = [...computed.auto.targets, '', '', ''].slice(0, 3) as FormState['targets'];
                          setForm((f) => ({
                            ...f,
                            custom: true,
                            targets,
                            offsets: targetOffsets(f.entryLow, targets),
                            sources: targets.map((t) => (t ? 'default' : null)),
                            stopLoss: computed.auto?.stopLoss ?? '',
                          }));
                        } else {
                          setForm((f) => ({
                            ...f,
                            custom: value,
                            offsets: value ? targetOffsets(f.entryLow, f.targets) : f.offsets,
                          }));
                        }
                      }}
                    />
                  )}
                </>
              )}
            </Card>
          </View>
          <View style={{ gap: space.sm }} testID="trade-style">
            <T v="label" c="muted" style={{ textTransform: 'uppercase' }}>
              Trade style
            </T>
            <Segmented
              label="Trade type"
              options={TRADE_TYPES.map((t) => ({
                value: t,
                label: TRADE_TYPE_LABELS[t],
                testID: `trade-type-${t}`,
              }))}
              value={form.tradeType}
              onChange={(value) => set('tradeType', value)}
            />
            <T v="small" c="subtle">
              {TRADE_TYPE_HINTS[form.tradeType]}
            </T>
            <TradeFlags
              category={form.category}
              priority={form.priority}
              onCategory={(v) => set('category', v)}
              onPriority={(v) => set('priority', v)}
            />
          </View>
          <Card style={{ gap: space.md }}>
            {!computed.upcoming && (
              <>
                <T v="small" c="muted">
                  Starts as
                </T>
                <Segmented<'AWAITING_ENTRY' | 'ACTIVE'>
                  label="Starts as"
                  value={startsActive ? 'ACTIVE' : 'AWAITING_ENTRY'}
                  onChange={(v) => set('startAs', v === defaultMode ? 'DEFAULT' : v)}
                  options={[
                    { value: 'AWAITING_ENTRY', label: 'Awaiting entry', testID: 'compose-start-waiting' },
                    { value: 'ACTIVE', label: 'Active now', testID: 'compose-start-active' },
                  ]}
                />
              </>
            )}
            {startsActive ? (
              <T v="caption" c="subtle">
                Active as soon as it is published. That is not a fill.
              </T>
            ) : (
              <>
                <T v="small" c="muted">
                  Cancel automatically if not active within
                </T>
                <ChipRow>
                  <Chip
                    testID="compose-window-default"
                    label={defaultWindow > 0 ? `${entryWindowLabel(defaultWindow)} (default)` : 'No limit (default)'}
                    on={form.window === 'DEFAULT'}
                    onPress={() => set('window', 'DEFAULT')}
                  />
                  {ENTRY_WINDOW_CHOICES.filter((m) => m !== defaultWindow).map((m) => (
                    <Chip
                      key={m}
                      testID={`compose-window-${m}`}
                      label={entryWindowLabel(m)}
                      on={form.window === String(m)}
                      onPress={() => set('window', String(m))}
                    />
                  ))}
                  {defaultWindow > 0 && (
                    <Chip label="No limit" on={form.window === 'NONE'} onPress={() => set('window', 'NONE')} />
                  )}
                </ChipRow>
                <T v="caption" c="subtle">
                  Activate it from the trade when the entry is reached. If the window ends first, subscribers are told
                  not to enter.
                </T>
              </>
            )}
          </Card>
          <Card style={{ gap: space.sm }}>
            <T v="label" c="muted" style={{ textTransform: 'uppercase' }}>
              Chart screenshots
            </T>
            <ScreenshotPicker shots={shots} onChange={setShots} />
          </Card>
          <Pressable
            testID="compose-more"
            accessibilityRole="button"
            accessibilityState={{ expanded: advanced }}
            onPress={() => setAdvanced((v) => !v)}
            style={styles.moreRow}
          >
            <T v="strong" c="muted">
              Wording and comment
            </T>
            <Ionicons name={advanced ? 'chevron-up' : 'chevron-down'} size={18} color={c.muted} />
          </Pressable>
          {advanced && (
            <View style={{ gap: space.md }}>
              {signalTemplates.length > 0 && (
                <View style={{ gap: space.sm }}>
                  <T v="small" c="muted">
                    Wording
                  </T>
                  <ChipRow>
                    <Chip label="Standard" on={!form.templateId} onPress={() => set('templateId', '')} />
                    {signalTemplates.map((template) => (
                      <Chip
                        key={template.id}
                        label={template.name}
                        on={form.templateId === template.id}
                        onPress={() => set('templateId', template.id)}
                      />
                    ))}
                  </ChipRow>
                </View>
              )}
              <Field
                testID="compose-comment"
                label="Comment"
                hint="Optional. Shown to subscribers."
                value={form.commentary}
                onChangeText={(value) => set('commentary', value)}
                multiline
                maxLength={1000}
              />
            </View>
          )}
        </ScrollView>
        <View style={[styles.footer, { borderTopColor: c.line, backgroundColor: c.bg }]}>
          {blocker && (
            <T v="small" c="stop" testID="compose-blocker" accessibilityLiveRegion="assertive">
              {blocker}
            </T>
          )}
          <Button
            testID="compose-review"
            label={ready ? `Review ${signalName}` : 'Review'}
            variant={form.direction === 'SELL' ? 'sell' : form.direction === 'BUY' ? 'buy' : 'primary'}
            large
            heavy
            disabled={!spec}
            onPress={review}
          />
        </View>
      </KeyboardArea>
      {reviewing && previewEvent && (
        <Sheet
          testID="compose-review-sheet"
          title={
            trial
              ? 'Review this trial'
              : form.basedOn
                ? `Publish ${form.basedOn.ref} for real?`
                : 'Review before publishing'
          }
          subtitle={
            trial
              ? 'Only administrators see it and get its alerts, marked TRIAL. It never counts in results.'
              : form.basedOn
                ? `A new live trade goes to every active subscriber at once. ${form.basedOn.ref} stays a trial.`
                : 'This goes to every active subscriber at once.'
          }
          onClose={() => {
            setReviewing(false);
            setConfirmLive(false);
          }}
          footer={
            <>
              {!duplicate && <FormError error={publish.error} />}
              {form.basedOn && (
                <ToggleRow
                  testID="compose-confirm-live"
                  label="I mean to send this to every active subscriber as a new live trade."
                  value={confirmLive}
                  onChange={setConfirmLive}
                />
              )}
              <Button
                testID="compose-publish"
                label={
                  duplicate
                    ? 'Publish anyway'
                    : trial
                      ? 'Publish Trial Trade'
                      : form.basedOn
                        ? 'Publish live trade'
                        : 'Publish to subscribers'
                }
                variant={duplicate ? 'danger' : form.direction === 'SELL' ? 'sell' : 'buy'}
                large
                heavy
                disabled={Boolean(form.basedOn) && !confirmLive}
                loading={publish.isPending}
                onPress={() => publish.mutate(duplicate !== null)}
              />
            </>
          }
        >
          <FeedCard event={previewEvent} />
          <View style={{ gap: space.xs }}>
            <T v="label" c="muted" style={{ textTransform: 'uppercase' }}>
              Notification text
            </T>
            <Card testID="compose-notification-preview">
              <T v="strong">{previewEvent.title}</T>
              <T v="small" c="muted">
                {previewEvent.body}
              </T>
            </Card>
          </View>
          <T v="small" c="muted">
            A published signal is a recommendation, not a confirmed trade. It stays in the record and can only be
            changed by a visible update or correction.
          </T>
          {shots.length > 0 && (
            <T v="small" c="muted">
              {`${shots.length} screenshot${shots.length === 1 ? '' : 's'} upload${shots.length === 1 ? 's' : ''} right after the alert goes out.`}
            </T>
          )}
          {duplicate && (
            <Notice tone="update" title="Possible duplicate" icon="copy-outline">
              {duplicate.message}
            </Notice>
          )}
        </Sheet>
      )}
    </SafeAreaView>
  );
}

/** Buy Call, Buy Put, Sell Call, Sell Put: the side and call or put in one choice, kept apart when stored. */
function StrategyGrid({
  direction,
  right,
  labels,
  error,
  onChange,
}: {
  direction: Direction | null;
  right: OptionRight | null;
  labels: OptionLabels | undefined;
  error?: string;
  onChange: (direction: Direction, right: OptionRight) => void;
}) {
  const c = useColors();
  return (
    <View style={{ gap: space.xs }} testID="option-strategy">
      <T v="small" c="muted" style={{ fontWeight: '500' }}>
        Strategy
      </T>
      <View style={styles.strategies} accessibilityRole="radiogroup" accessibilityLabel="Strategy">
        {OPTION_STRATEGIES.map((s) => {
          const on = s.direction === direction && s.right === right;
          const buy = s.direction === 'BUY';
          const color = buy ? c.buy : c.sell;
          const label = optionStrategyLabel(s.direction, s.right);
          return (
            <Pressable
              key={`${s.direction}-${s.right}`}
              testID={`strategy-${s.direction}-${s.right}`}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              accessibilityLabel={label}
              onPress={() => onChange(s.direction, s.right)}
              style={({ pressed }) => [
                styles.strategy,
                { backgroundColor: on ? color : buy ? c.buySoft : c.sellSoft, opacity: pressed ? 0.8 : 1 },
              ]}
            >
              <Ionicons name={buy ? 'arrow-up' : 'arrow-down'} size={18} color={on ? c.bg : color} />
              <T v="strong" style={{ color: on ? c.bg : color }}>
                {label}
              </T>
              {labels === 'CE_PE' && (
                <T v="caption" style={{ color: on ? c.bg : color }}>
                  {rightCode(s.right, labels)}
                </T>
              )}
            </Pressable>
          );
        })}
      </View>
      {error ? (
        <T v="small" c="stop">
          {error}
        </T>
      ) : null}
    </View>
  );
}

function DirectionButton({ direction, on, onPress }: { direction: Direction; on: boolean; onPress: () => void }) {
  const c = useColors();
  const buy = direction === 'BUY';
  const color = buy ? c.buy : c.sell;
  return (
    <Pressable
      testID={`direction-${direction}`}
      accessibilityRole="radio"
      accessibilityState={{ checked: on }}
      accessibilityLabel={direction}
      onPress={onPress}
      style={({ pressed }) => [
        styles.direction,
        {
          backgroundColor: on ? color : buy ? c.buySoft : c.sellSoft,
          opacity: pressed ? 0.8 : 1,
        },
      ]}
    >
      <Ionicons name={buy ? 'arrow-up' : 'arrow-down'} size={22} color={on ? c.bg : color} />
      <T v="title" style={{ color: on ? c.bg : color }}>
        {direction}
      </T>
    </Pressable>
  );
}

function Published({
  trade,
  shots,
  onAnother,
  onDone,
}: {
  trade: AdminTradeDetail;
  shots: PendingShot[];
  onAnother: () => void;
  onDone: () => void;
}) {
  const c = useColors();
  const router = useRouter();
  const live = useQuery({
    queryKey: ['admin', 'trade', trade.id],
    queryFn: () => api.get<AdminTradeDetail>(`/admin/trades/${trade.id}`),
    initialData: trade,
    // Until the worker has finished with this event. Then the figures stop changing.
    refetchInterval: (query) => {
      const stage = query.state.data?.events[0]?.dispatch?.stage;
      return stage === 'COMPLETED' || stage === 'FAILED' ? false : 1500;
    },
  });
  const event = live.data.events[0];
  // Awaiting entry: activate it from here, through the same sheet and operation as the trade screen.
  const canActivate = live.data.allowedActions.includes('ACTIVATE');
  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: c.bg }]} edges={['top', 'bottom']} testID="compose-published">
      <ScrollView contentContainerStyle={styles.publishedBody}>
        <View style={[styles.published, { backgroundColor: c.successSoft }]}>
          <Ionicons name="checkmark-circle" size={36} color={c.success} />
        </View>
        <T v="title" center accessibilityRole="header">
          Published
        </T>
        <T c="muted" center num>
          {`${tradeKindLabel(trade)} · ${tradeName(trade)} · ${trade.ref}`}
        </T>
        <TrialBadge trial={trade.publishMode === 'TRIAL'} />
        <T v="small" c="muted" center testID="published-start">
          {trade.publishMode === 'TRIAL'
            ? 'A trial: only administrators see it and get its alerts. Run it like any trade. It never counts in results.'
            : live.data.status === 'PUBLISHED'
              ? live.data.entryExpiresAt
                ? `Awaiting entry. Cancelled automatically if not active by ${formatDateTime(live.data.entryExpiresAt)}.`
                : 'Awaiting entry. Activate it from the trade when the entry is reached.'
              : 'Active now.'}
        </T>
        <Card style={{ alignSelf: 'stretch', gap: space.md }}>
          <Levels
            precision={trade.pricePrecision}
            entryLow={trade.entryLow}
            entryHigh={trade.entryHigh}
            entryType={trade.entryType}
            targets={trade.targets}
            stopLoss={trade.stopLoss}
          />
          <Divider />
          <DispatchStatus dispatch={event?.dispatch ?? null} />
          <T v="caption" c="subtle">
            This shows what was sent, not who saw it. A push service accepting a message does not confirm it arrived.
          </T>
        </Card>
        {shots.length > 0 && (
          <Card style={{ alignSelf: 'stretch' }}>
            <PublishedUploads tradeId={trade.id} initial={shots} />
          </Card>
        )}
      </ScrollView>
      <View style={[styles.footer, { borderTopColor: c.line }]}>
        <Button
          testID="published-another"
          label="Publish another"
          variant={canActivate ? undefined : 'primary'}
          large
          onPress={onAnother}
        />
        <View style={styles.publishedRow}>
          <Button
            testID="published-open"
            label="Open trade"
            style={{ flex: 1 }}
            onPress={() => {
              onDone();
              router.push(`/admin/trades/${trade.id}`);
            }}
          />
          {canActivate && <ActivateTradeButton trade={trade} testID="published-activate" style={{ flex: 1 }} />}
        </View>
        <Button testID="published-done" label="Done" variant="ghost" onPress={onDone} />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  close: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  body: { padding: space.lg, gap: space.md, paddingBottom: space.xl },
  directions: { flexDirection: 'row', gap: space.md },
  direction: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    minHeight: 64,
    borderRadius: radius.md,
  },
  pair: { flexDirection: 'row', gap: space.md },
  strategies: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  strategy: {
    flexBasis: '47%',
    flexGrow: 1,
    minHeight: 52,
    borderRadius: radius.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: space.sm,
  },
  preview: { borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: space.sm },
  half: { flex: 1 },
  moreRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 },
  footer: { padding: space.lg, gap: space.sm, borderTopWidth: StyleSheet.hairlineWidth },
  publishedRow: { flexDirection: 'row', gap: space.sm },
  publishedBody: { padding: space.xl, gap: space.md, alignItems: 'center' },
  published: {
    width: 68,
    height: 68,
    borderRadius: 34,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: space.xl,
  },
});

export default function ComposeRoute() {
  return (
    <ModalFrame>
      <Compose />
    </ModalFrame>
  );
}
