import {
  ASSET_CLASS_LABELS,
  ASSET_CLASSES,
  type AssetClass,
  BROKERAGE_MODEL_LABELS,
  BROKERAGE_MODELS,
  type BrokerageModel,
  fromLegacyType,
  type InstrumentRow,
  instrumentSchema,
  newOptionsSetup,
  OPTION_LABEL_STYLE_LABELS,
  OPTION_LABEL_STYLES,
  type OptionLabels,
  type OptionsSetup,
  ROI_MODEL_LABELS,
  type RoiModel,
  SYMBOL_MAX,
  toDec,
} from '@signaldesk/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { api } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import { space } from '@/theme/tokens';
import {
  Button,
  Chip,
  Field,
  FormError,
  Loading,
  ModalFrame,
  Notice,
  Screen,
  SectionTitle,
  Segmented,
  T,
  ToggleRow,
  useToast,
} from '@/ui';

/** The options setup as typed: every number as text until it is saved. */
interface OptionsForm {
  exchange: string;
  labels: OptionLabels;
  pricePrecision: string;
  tickSize: string;
  pointSize: string;
  defaultTargetPoints: string;
  defaultStopPoints: string;
  defaultTarget2Points: string;
  defaultTarget3Points: string;
  lotSize: string;
  brokerageModel: BrokerageModel | null;
  split: boolean;
  brokerageRoundTripPct: string;
  brokerageEntryPct: string;
  brokerageExitPct: string;
  brokerageFixed: string;
  referenceMargin: string;
}

interface Form {
  symbol: string;
  displayName: string;
  assetClass: AssetClass;
  exchange: string;
  quoteCurrency: string;
  unitLabel: string;
  pricePrecision: string;
  tickSize: string;
  pointSize: string;
  defaultTargetPoints: string;
  defaultStopPoints: string;
  defaultTarget2Points: string;
  defaultTarget3Points: string;
  contractMultiplier: string;
  sortOrder: string;
  active: boolean;
  regularEnabled: boolean;
  optionsEnabled: boolean;
  roiModel: RoiModel | null;
  leverage: string;
  brokerageModel: BrokerageModel | null;
  /** Separate entry and exit rates instead of one combined rate. */
  split: boolean;
  brokerageRoundTripPct: string;
  brokerageEntryPct: string;
  brokerageExitPct: string;
  /** Null until options are switched on once. Kept, unchanged, while they are off. */
  options: OptionsForm | null;
}

const EMPTY: Form = {
  symbol: '',
  displayName: '',
  assetClass: 'COMMODITY',
  exchange: '',
  quoteCurrency: 'USD',
  unitLabel: '',
  pricePrecision: '2',
  tickSize: '0.01',
  pointSize: '1',
  defaultTargetPoints: '',
  defaultStopPoints: '',
  defaultTarget2Points: '',
  defaultTarget3Points: '',
  contractMultiplier: '',
  sortOrder: '100',
  active: true,
  regularEnabled: true,
  optionsEnabled: false,
  roiModel: null,
  leverage: '',
  brokerageModel: null,
  split: false,
  brokerageRoundTripPct: '',
  brokerageEntryPct: '',
  brokerageExitPct: '',
  options: null,
};

const text = (value: string | number | null | undefined) =>
  value === null || value === undefined ? '' : String(value);

function optionsForm(o: OptionsSetup): OptionsForm {
  return {
    exchange: text(o.exchange),
    labels: o.labels,
    pricePrecision: text(o.pricePrecision),
    tickSize: o.tickSize,
    pointSize: o.pointSize,
    defaultTargetPoints: text(o.defaultTargetPoints),
    defaultStopPoints: text(o.defaultStopPoints),
    defaultTarget2Points: text(o.defaultTarget2Points),
    defaultTarget3Points: text(o.defaultTarget3Points),
    lotSize: text(o.lotSize),
    brokerageModel: o.brokerageModel,
    split: o.brokerageEntryPct !== null || o.brokerageExitPct !== null,
    brokerageRoundTripPct: text(o.brokerageRoundTripPct),
    brokerageEntryPct: text(o.brokerageEntryPct),
    brokerageExitPct: text(o.brokerageExitPct),
    brokerageFixed: text(o.brokerageFixed),
    referenceMargin: text(o.referenceMargin),
  };
}

function fromRow(row: InstrumentRow): Form {
  return {
    symbol: row.symbol,
    displayName: row.displayName,
    assetClass: fromLegacyType(row.assetClass).assetClass as AssetClass,
    exchange: row.exchange ?? '',
    quoteCurrency: row.quoteCurrency,
    unitLabel: row.unitLabel,
    pricePrecision: String(row.pricePrecision),
    tickSize: row.tickSize,
    pointSize: row.pointSize,
    defaultTargetPoints: text(row.defaultTargetPoints),
    defaultStopPoints: text(row.defaultStopPoints),
    defaultTarget2Points: text(row.defaultTarget2Points),
    defaultTarget3Points: text(row.defaultTarget3Points),
    contractMultiplier: row.contractMultiplier ?? '',
    sortOrder: String(row.sortOrder),
    active: row.active,
    regularEnabled: row.regularEnabled,
    optionsEnabled: row.optionsEnabled,
    roiModel: row.roiModel,
    leverage: row.leverage ?? '',
    brokerageModel: row.brokerageModel,
    split: row.brokerageEntryPct !== null || row.brokerageExitPct !== null,
    brokerageRoundTripPct: row.brokerageRoundTripPct ?? '',
    brokerageEntryPct: row.brokerageEntryPct ?? '',
    brokerageExitPct: row.brokerageExitPct ?? '',
    options: row.options ? optionsForm(row.options) : null,
  };
}

const optional = (value: string) => (value.trim() === '' ? null : value.trim());

/** The options setup as the server takes it, with only the charges its brokerage model uses. */
function optionsBody(o: OptionsForm) {
  const percent = o.brokerageModel === 'PERCENT';
  const fixed = o.brokerageModel === 'FIXED_PER_ORDER' || o.brokerageModel === 'FIXED_PER_LOT';
  return {
    exchange: optional(o.exchange),
    labels: o.labels,
    pricePrecision: Number(o.pricePrecision),
    tickSize: o.tickSize.trim(),
    pointSize: o.pointSize.trim(),
    defaultTargetPoints: optional(o.defaultTargetPoints),
    defaultStopPoints: optional(o.defaultStopPoints),
    defaultTarget2Points: optional(o.defaultTarget2Points),
    defaultTarget3Points: optional(o.defaultTarget3Points),
    lotSize: optional(o.lotSize),
    brokerageModel: o.brokerageModel,
    brokerageRoundTripPct: percent && !o.split ? optional(o.brokerageRoundTripPct) : null,
    brokerageEntryPct: percent && o.split ? optional(o.brokerageEntryPct) : null,
    brokerageExitPct: percent && o.split ? optional(o.brokerageExitPct) : null,
    brokerageFixed: fixed ? optional(o.brokerageFixed) : null,
    referenceMargin: optional(o.referenceMargin),
  };
}

function Editor() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const router = useRouter();
  const client = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState<Form>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const existing = useQuery({
    queryKey: ['admin', 'instruments'],
    queryFn: () => api.get<{ instruments: InstrumentRow[] }>('/admin/instruments'),
    select: (data) => data.instruments.find((i) => i.id === id) ?? null,
    enabled: Boolean(id),
  });
  const row = existing.data ?? null;
  useEffect(() => {
    if (row) setForm(fromRow(row));
  }, [row]);

  const save = useMutation({
    mutationFn: (body: unknown) =>
      id ? api.put(`/admin/instruments/${id}`, body) : api.post('/admin/instruments', body),
    onSuccess: () => {
      haptics.notify('success');
      toast({
        tone: 'success',
        title: id ? 'Instrument saved' : 'Instrument added',
        body: 'It is available in the composer and filters straight away.',
      });
      void client.invalidateQueries({ queryKey: ['admin', 'instruments'] });
      void client.invalidateQueries({ queryKey: ['symbols'] });
      router.back();
    },
    onError: () => haptics.notify('error'),
  });

  const set =
    <K extends keyof Form>(key: K) =>
    (value: Form[K]) =>
      setForm((f) => ({ ...f, [key]: value }));
  const setOption =
    <K extends keyof OptionsForm>(key: K) =>
    (value: OptionsForm[K]) =>
      setForm((f) => (f.options ? { ...f, options: { ...f.options, [key]: value } } : f));

  /** Options on for the first time: premiums start like the underlying's prices, with nothing else filled in. */
  const setOptionsEnabled = (on: boolean) =>
    setForm((f) => ({
      ...f,
      optionsEnabled: on,
      options:
        f.options ??
        (on
          ? optionsForm(
              newOptionsSetup({
                pricePrecision: Number(f.pricePrecision) || 0,
                tickSize: f.tickSize.trim() || '0.01',
                quoteCurrency: f.quoteCurrency,
              }),
            )
          : null),
    }));

  const submit = () => {
    const parsed = instrumentSchema.safeParse({
      // Kept as typed: "NIFTY 50" and "BRK.B" are written the way the market writes them.
      symbol: form.symbol,
      displayName: form.displayName,
      assetClass: form.assetClass,
      exchange: optional(form.exchange),
      quoteCurrency: form.quoteCurrency.trim().toUpperCase(),
      unitLabel: form.unitLabel,
      pricePrecision: Number(form.pricePrecision),
      tickSize: form.tickSize.trim(),
      pointSize: form.pointSize.trim(),
      defaultTargetPoints: optional(form.defaultTargetPoints),
      defaultStopPoints: optional(form.defaultStopPoints),
      defaultTarget2Points: optional(form.defaultTarget2Points),
      defaultTarget3Points: optional(form.defaultTarget3Points),
      contractMultiplier: optional(form.contractMultiplier),
      sortOrder: Number(form.sortOrder || '100'),
      active: form.active,
      regularEnabled: form.regularEnabled,
      optionsEnabled: form.optionsEnabled,
      options: form.options ? optionsBody(form.options) : null,
      roiModel: form.roiModel,
      leverage: form.roiModel === 'LEVERAGED_PRICE_MOVE' ? optional(form.leverage) : null,
      brokerageModel: form.roiModel ? form.brokerageModel : null,
      brokerageRoundTripPct:
        form.roiModel && form.brokerageModel === 'PERCENT' && !form.split ? optional(form.brokerageRoundTripPct) : null,
      brokerageEntryPct:
        form.roiModel && form.brokerageModel === 'PERCENT' && form.split ? optional(form.brokerageEntryPct) : null,
      brokerageExitPct:
        form.roiModel && form.brokerageModel === 'PERCENT' && form.split ? optional(form.brokerageExitPct) : null,
      brokerageFixed: null,
      lotSize: null,
      referenceMargin: null,
    });
    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) next[issue.path.join('.')] ??= issue.message;
      setErrors(next);
      haptics.notify('warning');
      return;
    }
    setErrors({});
    save.mutate(parsed.data);
  };

  const [showReturns, setShowReturns] = useState(false);
  if (id && existing.isPending) return <Loading rows={3} label="Loading instrument" />;
  const impact = (() => {
    try {
      if (form.roiModel !== 'LEVERAGED_PRICE_MOVE' || form.split || !form.leverage || !form.brokerageRoundTripPct) {
        return null;
      }
      return toDec(form.brokerageRoundTripPct.trim()).times(toDec(form.leverage.trim())).toFixed(2);
    } catch {
      return null;
    }
  })();
  const archived = Boolean(row?.archivedAt);
  const num = { keyboardType: 'decimal-pad' as const, autoCorrect: false, num: true };
  const currency = form.quoteCurrency || 'currency';
  const noMethod = form.active && !form.regularEnabled && !form.optionsEnabled;
  const o = form.options;

  return (
    <Screen
      edges={['bottom']}
      keyboard
      testID="instrument-editor"
      footer={
        <Button
          testID="instrument-save"
          label={id ? 'Save changes' : 'Add instrument'}
          variant="primary"
          large
          disabled={noMethod}
          loading={save.isPending}
          onPress={submit}
        />
      }
    >
      <Stack.Screen options={{ title: id ? (row?.symbol ?? 'Instrument') : 'New instrument' }} />
      {id && (
        <Notice tone="neutral" icon="shield-checkmark-outline">
          Changes apply to new signals only. Every published trade keeps the configuration it was published with.
        </Notice>
      )}
      {archived && (
        <Notice tone="update" icon="archive-outline">
          This instrument is archived. Restore it from the list before switching it on.
        </Notice>
      )}
      <SectionTitle>Identity</SectionTitle>
      <Field
        label="Symbol"
        testID="instrument-symbol"
        value={form.symbol}
        onChangeText={set('symbol')}
        error={errors.symbol}
        autoCapitalize="characters"
        autoCorrect={false}
        spellCheck={false}
        hint="As the market writes it: NIFTY 50, BTC/USD, S&P 500, BRK.B. Must be unique."
        maxLength={SYMBOL_MAX}
      />
      <Field
        label="Display name"
        testID="instrument-name"
        value={form.displayName}
        onChangeText={set('displayName')}
        error={errors.displayName}
        maxLength={80}
      />
      <View style={{ gap: space.sm }}>
        <T v="small" c="muted">
          Asset type
        </T>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
          {ASSET_CLASSES.map((value) => (
            <Chip
              key={value}
              testID={`asset-${value}`}
              label={ASSET_CLASS_LABELS[value]}
              on={form.assetClass === value}
              onPress={() => set('assetClass')(value)}
            />
          ))}
        </View>
      </View>
      <Field
        label="Venue"
        value={form.exchange}
        onChangeText={set('exchange')}
        hint="Optional, such as NSE or Binance."
        maxLength={40}
        error={errors.exchange}
      />
      <Field
        label="Quote currency"
        value={form.quoteCurrency}
        onChangeText={set('quoteCurrency')}
        autoCapitalize="characters"
        error={errors.quoteCurrency}
        maxLength={8}
      />
      <Field
        label="Unit"
        value={form.unitLabel}
        onChangeText={set('unitLabel')}
        hint="What one unit is called, such as oz, lot or share."
        error={errors.unitLabel}
        maxLength={16}
      />

      <SectionTitle>Trading capabilities</SectionTitle>
      <View testID="trading-capabilities">
        <ToggleRow
          testID="capability-regular"
          label="Regular"
          hint="Prices of the instrument itself."
          value={form.regularEnabled}
          onChange={set('regularEnabled')}
        />
        <ToggleRow
          testID="capability-options"
          label="Options"
          hint="Calls and puts, priced as premiums."
          value={form.optionsEnabled}
          onChange={setOptionsEnabled}
        />
      </View>
      <T v="small" c={noMethod ? 'stop' : 'subtle'}>
        {noMethod
          ? 'Switch on regular or options trading, or switch the instrument off below.'
          : 'Switching one off only stops new signals of that kind. Published trades keep everything.'}
      </T>

      <SectionTitle>Prices</SectionTitle>
      <Field
        label="Decimal places"
        value={form.pricePrecision}
        onChangeText={set('pricePrecision')}
        keyboardType="number-pad"
        num
        hint="Of the instrument's own prices, and of option strikes."
        error={errors.pricePrecision}
      />
      <Field
        label="Tick size"
        value={form.tickSize}
        onChangeText={set('tickSize')}
        {...num}
        hint="Smallest price step."
        error={errors.tickSize}
      />
      <Field
        label="Point size"
        value={form.pointSize}
        onChangeText={set('pointSize')}
        {...num}
        hint="Price change that counts as one point."
        error={errors.pointSize}
      />
      <Field
        label="Contract multiplier"
        value={form.contractMultiplier}
        onChangeText={set('contractMultiplier')}
        {...num}
        hint="Optional. Lot size, if relevant."
        error={errors.contractMultiplier}
      />

      {form.regularEnabled && (
        <>
          <SectionTitle>Regular: composer defaults</SectionTitle>
          <T v="small" c="muted">
            Suggested distances, in points, that the composer starts from. The administrator can change them on every
            signal.
          </T>
          <Field
            label="Target distance"
            value={form.defaultTargetPoints}
            onChangeText={set('defaultTargetPoints')}
            {...num}
            error={errors.defaultTargetPoints}
          />
          <Field
            label="Stop-loss distance"
            value={form.defaultStopPoints}
            onChangeText={set('defaultStopPoints')}
            {...num}
            error={errors.defaultStopPoints}
          />
          <Field
            label="Second target distance"
            value={form.defaultTarget2Points}
            onChangeText={set('defaultTarget2Points')}
            {...num}
            hint="Optional."
            error={errors.defaultTarget2Points}
          />
          <Field
            label="Third target distance"
            value={form.defaultTarget3Points}
            onChangeText={set('defaultTarget3Points')}
            {...num}
            hint="Optional."
            error={errors.defaultTarget3Points}
          />

          <SectionTitle>Regular: leverage and brokerage</SectionTitle>
          {!form.roiModel && !showReturns ? (
            <View style={{ gap: space.sm }}>
              <T v="small" c="muted">
                Not set. Without these, trades show points only, never a guessed return.
              </T>
              <Button
                testID="instrument-returns-setup"
                label="Set up returns"
                onPress={() => {
                  setShowReturns(true);
                  setForm((f) => ({ ...f, roiModel: 'LEVERAGED_PRICE_MOVE', brokerageModel: 'PERCENT' }));
                }}
              />
            </View>
          ) : (
            <View style={{ gap: space.md }} testID="instrument-returns">
              <T v="small" c="muted">
                New signals keep a copy of these settings, so changing them never alters a published trade. Enter
                percentages as percentages: 0.07 means 0.07%.
              </T>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
                <Chip label="Not set" on={!form.roiModel} onPress={() => set('roiModel')(null)} />
                <Chip
                  label={ROI_MODEL_LABELS.LEVERAGED_PRICE_MOVE}
                  on={form.roiModel === 'LEVERAGED_PRICE_MOVE'}
                  onPress={() =>
                    setForm((f) => ({ ...f, roiModel: 'LEVERAGED_PRICE_MOVE', brokerageModel: 'PERCENT' }))
                  }
                />
              </View>
              {form.roiModel === 'LEVERAGED_PRICE_MOVE' && (
                <>
                  <Field
                    label="Reference leverage"
                    testID="instrument-leverage"
                    value={form.leverage}
                    onChangeText={set('leverage')}
                    {...num}
                    hint="170 for 170×."
                    error={errors.leverage}
                  />
                  <ToggleRow
                    label="Separate entry and exit rates"
                    hint="Off: one rate for entry and exit together."
                    value={form.split}
                    onChange={set('split')}
                  />
                  {form.split ? (
                    <>
                      <Field
                        label="Entry brokerage (%)"
                        value={form.brokerageEntryPct}
                        onChangeText={set('brokerageEntryPct')}
                        {...num}
                        error={errors.brokerageEntryPct}
                      />
                      <Field
                        label="Exit brokerage (%)"
                        value={form.brokerageExitPct}
                        onChangeText={set('brokerageExitPct')}
                        {...num}
                        error={errors.brokerageExitPct}
                      />
                    </>
                  ) : (
                    <Field
                      label="Brokerage, entry and exit together (%)"
                      testID="instrument-brokerage"
                      value={form.brokerageRoundTripPct}
                      onChangeText={set('brokerageRoundTripPct')}
                      {...num}
                      hint="Charged once per trade, such as 0.07."
                      error={errors.brokerageRoundTripPct}
                    />
                  )}
                </>
              )}
              {impact && (
                <Notice tone="neutral" icon="calculator-outline">
                  {`Brokerage takes ${impact}% off every trade's return (${form.brokerageRoundTripPct}% × ${form.leverage}), on wins and losses alike.`}
                </Notice>
              )}
            </View>
          )}
        </>
      )}

      {form.optionsEnabled && o && (
        <View style={{ gap: space.md }} testID="options-settings">
          <SectionTitle>Options</SectionTitle>
          <T v="small" c="muted">
            Premium prices, the venue and the charges of options trades, kept apart from the regular settings.
          </T>
          <Field
            label="Venue"
            value={o.exchange}
            onChangeText={setOption('exchange')}
            hint={`Where the contracts trade. Part of each contract.${form.exchange ? ` Empty: ${form.exchange}.` : ''}`}
            maxLength={40}
            error={errors['options.exchange']}
          />
          <View style={{ gap: space.xs }}>
            <T v="small" c="muted">
              Calls and puts are written
            </T>
            <Segmented<OptionLabels>
              label="Calls and puts are written"
              value={o.labels}
              onChange={setOption('labels')}
              options={OPTION_LABEL_STYLES.map((v) => ({
                value: v,
                label: OPTION_LABEL_STYLE_LABELS[v],
                testID: `option-labels-${v}`,
              }))}
            />
          </View>
          <Field
            label="Premium decimal places"
            value={o.pricePrecision}
            onChangeText={setOption('pricePrecision')}
            keyboardType="number-pad"
            num
            error={errors['options.pricePrecision']}
          />
          <Field
            label="Premium tick size"
            value={o.tickSize}
            onChangeText={setOption('tickSize')}
            {...num}
            error={errors['options.tickSize']}
          />
          <Field
            label="Premium point size"
            value={o.pointSize}
            onChangeText={setOption('pointSize')}
            {...num}
            hint="Premium change that counts as one point."
            error={errors['options.pointSize']}
          />
          <T v="small" c="muted">
            Default distances on the premium, optional. Left empty, levels are typed on each options signal.
          </T>
          <Field
            label="Target distance"
            value={o.defaultTargetPoints}
            onChangeText={setOption('defaultTargetPoints')}
            {...num}
            error={errors['options.defaultTargetPoints']}
          />
          <Field
            label="Stop-loss distance"
            value={o.defaultStopPoints}
            onChangeText={setOption('defaultStopPoints')}
            {...num}
            error={errors['options.defaultStopPoints']}
          />
          <SectionTitle>Options: returns</SectionTitle>
          <T v="small" c="muted">
            Buying is measured on the premium paid, selling on the margin per lot. Only these charges apply, never the
            regular leverage or brokerage. Anything missing shows the return as not configured, never zero.
          </T>
          <Field
            label="Lot size"
            testID="options-lot-size"
            value={o.lotSize}
            onChangeText={setOption('lotSize')}
            {...num}
            hint="Units of the underlying per contract."
            error={errors['options.lotSize']}
          />
          <View style={{ gap: space.sm }}>
            <T v="small" c="muted">
              Options brokerage charged as
            </T>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
              <Chip label="Not set" on={!o.brokerageModel} onPress={() => setOption('brokerageModel')(null)} />
              {BROKERAGE_MODELS.map((m) => (
                <Chip
                  key={m}
                  label={BROKERAGE_MODEL_LABELS[m]}
                  on={o.brokerageModel === m}
                  onPress={() => setOption('brokerageModel')(m)}
                />
              ))}
            </View>
          </View>
          {o.brokerageModel === 'PERCENT' && (
            <>
              <ToggleRow
                label="Separate entry and exit rates"
                hint="Off: one rate for entry and exit together."
                value={o.split}
                onChange={setOption('split')}
              />
              {o.split ? (
                <>
                  <Field
                    label="Entry brokerage (%)"
                    value={o.brokerageEntryPct}
                    onChangeText={setOption('brokerageEntryPct')}
                    {...num}
                    error={errors['options.brokerageEntryPct']}
                  />
                  <Field
                    label="Exit brokerage (%)"
                    value={o.brokerageExitPct}
                    onChangeText={setOption('brokerageExitPct')}
                    {...num}
                    error={errors['options.brokerageExitPct']}
                  />
                </>
              ) : (
                <Field
                  label="Options brokerage, entry and exit (%)"
                  testID="options-brokerage"
                  value={o.brokerageRoundTripPct}
                  onChangeText={setOption('brokerageRoundTripPct')}
                  {...num}
                  hint="Of the premium, such as 0.1."
                  error={errors['options.brokerageRoundTripPct']}
                />
              )}
            </>
          )}
          {(o.brokerageModel === 'FIXED_PER_ORDER' || o.brokerageModel === 'FIXED_PER_LOT') && (
            <Field
              label={`Fixed options brokerage (${currency})`}
              value={o.brokerageFixed}
              onChangeText={setOption('brokerageFixed')}
              {...num}
              hint={
                o.brokerageModel === 'FIXED_PER_LOT'
                  ? 'Per lot, on entry and on exit.'
                  : 'Per order, on entry and on exit.'
              }
              error={errors['options.brokerageFixed']}
            />
          )}
          <Field
            label={`Margin per sold lot (${currency})`}
            value={o.referenceMargin}
            onChangeText={setOption('referenceMargin')}
            {...num}
            hint="For selling. Without it, sold options show no return."
            error={errors['options.referenceMargin']}
          />
        </View>
      )}

      <SectionTitle>Availability</SectionTitle>
      <ToggleRow
        label="Switched on"
        hint="Off means it cannot be used for new signals."
        value={form.active && !archived}
        disabled={archived}
        onChange={set('active')}
      />
      <Field
        label="Display order"
        value={form.sortOrder}
        onChangeText={set('sortOrder')}
        keyboardType="number-pad"
        num
        hint="Lower numbers come first in lists."
        error={errors.sortOrder}
      />
      {errors.options && <T c="stop">{errors.options}</T>}
      <FormError error={save.error} />
    </Screen>
  );
}

export default function InstrumentRoute() {
  return (
    <ModalFrame>
      <Editor />
    </ModalFrame>
  );
}
