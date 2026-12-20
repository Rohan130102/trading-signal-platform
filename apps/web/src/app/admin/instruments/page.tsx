'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  ASSET_CLASS_LABELS,
  ASSET_CLASSES,
  BROKERAGE_MODEL_LABELS,
  BROKERAGE_MODELS,
  type BrokerageModel,
  combinedBrokeragePct,
  EMPTY_FINANCIAL_CONFIG,
  type FinancialConfig,
  financialConfigForMethod,
  formatPoints,
  fromLegacyType,
  INSTRUMENT_TYPE_LABELS,
  type InstrumentRow,
  instrumentSchema,
  isDecimalLiteral,
  leveragedBrokerageImpactPct,
  newOptionsSetup,
  OPTION_LABEL_STYLE_LABELS,
  OPTION_LABEL_STYLES,
  type OptionLabels,
  ROI_MODEL_LABELS,
  type RoiModel,
  symbolSearchKey,
} from '@signaldesk/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { Archive, Pencil, Plus, RotateCcw, Search } from 'lucide-react';
import { type ReactNode, useId, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import type { z } from 'zod';
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  FormError,
  Input,
  Loading,
  PageHeader,
  Segmented,
  Select,
  Switch,
} from '@/components/ui';
import { api } from '@/lib/api';

type Row = InstrumentRow;
type Values = z.input<typeof instrumentSchema>;

const BLANK: Values = {
  symbol: '',
  displayName: '',
  assetClass: 'COMMODITY',
  quoteCurrency: 'USD',
  pricePrecision: 2,
  tickSize: '0.01',
  pointSize: '1',
  defaultTargetPoints: '150',
  defaultStopPoints: '180',
  defaultTarget2Points: null,
  defaultTarget3Points: null,
  contractMultiplier: '1',
  unitLabel: '',
  active: true,
  sortOrder: 100,
  exchange: null,
  ...EMPTY_FINANCIAL_CONFIG,
  regularEnabled: true,
  optionsEnabled: false,
  options: null,
};

/** Everything an instrument is saved with, from its current row: the editor's starting point and the on/off switch. */
function valuesOf(row: Row): Values {
  return {
    symbol: row.symbol,
    displayName: row.displayName,
    assetClass: fromLegacyType(row.assetClass).assetClass as Values['assetClass'],
    quoteCurrency: row.quoteCurrency,
    pricePrecision: row.pricePrecision,
    tickSize: row.tickSize,
    pointSize: row.pointSize,
    defaultTargetPoints: row.defaultTargetPoints,
    defaultStopPoints: row.defaultStopPoints,
    defaultTarget2Points: row.defaultTarget2Points,
    defaultTarget3Points: row.defaultTarget3Points,
    contractMultiplier: row.contractMultiplier,
    unitLabel: row.unitLabel,
    active: row.active,
    sortOrder: row.sortOrder,
    exchange: row.exchange,
    roiModel: row.roiModel,
    leverage: row.leverage,
    brokerageModel: row.brokerageModel,
    brokerageRoundTripPct: row.brokerageRoundTripPct,
    brokerageEntryPct: row.brokerageEntryPct,
    brokerageExitPct: row.brokerageExitPct,
    brokerageFixed: row.brokerageFixed,
    lotSize: row.lotSize,
    referenceMargin: row.referenceMargin,
    regularEnabled: row.regularEnabled,
    optionsEnabled: row.optionsEnabled,
    options: row.options,
  };
}

/** The brokerage and its modelled cost to every trade's return, from the domain's own rules; never guessed. */
function brokerageFigures(config: FinancialConfig): { brokerage: string | null; impact: string | null } {
  try {
    const brokerage = combinedBrokeragePct(config);
    const impact = leveragedBrokerageImpactPct(config);
    return {
      brokerage: brokerage && !brokerage.isNegative() ? brokerage.toFixed() : null,
      impact: impact && !impact.isNegative() ? impact.toFixed(2) : null,
    };
  } catch {
    return { brokerage: null, impact: null };
  }
}

/** "Premium · 0.1%" for the options charges, or what is missing: never a guessed figure. */
function optionsSummary(row: Row): string {
  if (!row.options) return 'Not set up';
  const config = financialConfigForMethod(row, 'OPTIONS');
  const { brokerage } = brokerageFigures(config);
  const charge =
    brokerage !== null
      ? `${brokerage}%`
      : config.brokerageFixed !== null
        ? `${config.brokerageFixed} ${row.quoteCurrency} fixed`
        : 'charges not set';
  return `Premium · ${charge}`;
}

/** "170× · 0.07%", "Premium · 0.1%", or "Not set". */
function returnsSummary(row: Row): string {
  if (!row.roiModel) return 'Not set';
  const { brokerage } = brokerageFigures(row);
  const charge =
    brokerage !== null
      ? `${brokerage}%`
      : row.brokerageFixed !== null
        ? `${row.brokerageFixed} ${row.quoteCurrency} fixed`
        : 'no brokerage';
  return row.roiModel === 'OPTION_PREMIUM'
    ? `Premium · ${charge}`
    : `${row.leverage ? `${row.leverage}×` : 'no leverage'} · ${charge}`;
}

const nullable = (v: string) => (v === '' || v === null ? null : v);
/** A typed number as the domain expects it, or null while it is empty or not yet a number. */
const typed = (v: unknown): string | null => {
  const s = v === null || v === undefined ? '' : String(v).trim();
  return isDecimalLiteral(s) ? s : null;
};

/** A unit shown inside the end of an input, such as × or %. The label names the unit for screen readers. */
function WithUnit({ unit, children }: { unit: string; children: ReactNode }) {
  return (
    <div className="relative">
      {children}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm font-medium text-muted"
      >
        {unit}
      </span>
    </div>
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-t border-line pt-4 first:border-t-0 first:pt-0">
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        {description && <p className="mt-0.5 text-xs leading-relaxed text-subtle">{description}</p>}
      </div>
      {children}
    </section>
  );
}

/** Leverage 170×, round-trip brokerage 0.07%, modelled ROI impact 11.90%: what each trade gives up to brokerage. */
function ImpactPreview({
  leverage,
  brokerage,
  impact,
}: {
  leverage: string | null;
  brokerage: string | null;
  impact: string | null;
}) {
  return (
    <section
      aria-label="Brokerage impact preview"
      data-testid="brokerage-impact"
      className="rounded-lg border border-line bg-bg p-3"
    >
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 text-sm">
        <dt className="text-muted">Leverage</dt>
        <dd className="num text-right">{leverage ? `${leverage}×` : '—'}</dd>
        <dt className="text-muted">Round-trip brokerage</dt>
        <dd className="num text-right">{brokerage ? `${brokerage}%` : '—'}</dd>
        <dt className="border-t border-line pt-1.5 font-medium">Modelled ROI impact</dt>
        <dd className="num border-t border-line pt-1.5 text-right font-semibold">{impact ? `${impact}%` : '—'}</dd>
      </dl>
      <p className="mt-2 text-xs leading-relaxed text-subtle">
        {impact
          ? `Brokerage takes ${impact}% off every trade's return (${brokerage}% × ${leverage}), on wins and losses alike.`
          : 'Add a leverage and a brokerage rate to see what brokerage takes off each trade’s return.'}
      </p>
    </section>
  );
}

/** One point, its default distances and the brokerage of options: the options part of the editor. */
function OptionsSettings({
  form,
  currency,
  underlyingExchange,
}: {
  form: ReturnType<typeof useForm<Values>>;
  currency: string;
  underlyingExchange: string;
}) {
  const errors = form.formState.errors.options;
  const labels = (form.watch('options.labels') ?? 'CALL_PUT') as OptionLabels;
  const brokerageModel = form.watch('options.brokerageModel') ?? null;
  const [split, setSplit] = useState(
    form.getValues('options.brokerageEntryPct') != null || form.getValues('options.brokerageExitPct') != null,
  );
  const decimal = (name: `options.${string}`) => form.register(name as 'options.lotSize', { setValueAs: nullable });
  return (
    <div className="flex flex-col gap-4 rounded-lg border border-line p-3" data-testid="options-settings">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Venue" error={errors?.exchange?.message} hint="Where the contracts trade. Part of each contract.">
          {(c) => (
            <Input
              {...c}
              autoComplete="off"
              placeholder={underlyingExchange || 'e.g. Deribit, NSE'}
              {...form.register('options.exchange', { setValueAs: nullable })}
            />
          )}
        </Field>
        <div>
          <span className="mb-1.5 block text-[13px] font-medium text-muted">Calls and puts are written</span>
          <Segmented<OptionLabels>
            label="Calls and puts are written"
            value={labels}
            onChange={(v) => form.setValue('options.labels', v, { shouldDirty: true })}
            options={OPTION_LABEL_STYLES.map((v) => ({ value: v, label: OPTION_LABEL_STYLE_LABELS[v] }))}
          />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Field label="Premium decimals" error={errors?.pricePrecision?.message}>
          {(c) => (
            <Input
              {...c}
              className="num"
              type="number"
              inputMode="numeric"
              min={0}
              max={8}
              {...form.register('options.pricePrecision', { valueAsNumber: true })}
            />
          )}
        </Field>
        <Field label="Premium tick size" error={errors?.tickSize?.message}>
          {(c) => (
            <Input
              {...c}
              className="num"
              inputMode="decimal"
              autoComplete="off"
              {...form.register('options.tickSize')}
            />
          )}
        </Field>
        <Field label="Value of 1 point" error={errors?.pointSize?.message} hint={`Of the premium, in ${currency}.`}>
          {(c) => (
            <Input
              {...c}
              className="num"
              inputMode="decimal"
              autoComplete="off"
              {...form.register('options.pointSize')}
            />
          )}
        </Field>
      </div>
      <div>
        <p className="mb-1.5 text-[13px] font-medium text-muted">Default levels on the premium</p>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {(
            [
              ['options.defaultStopPoints', 'Stop-loss'],
              ['options.defaultTargetPoints', 'Target 1'],
              ['options.defaultTarget2Points', 'Target 2'],
              ['options.defaultTarget3Points', 'Target 3'],
            ] as const
          ).map(([name, label]) => (
            <Field key={name} label={label} error={errors?.[name.slice(8) as 'defaultStopPoints']?.message}>
              {(c) => (
                <WithUnit unit="pts">
                  <Input
                    {...c}
                    className="num pr-11"
                    inputMode="decimal"
                    autoComplete="off"
                    {...form.register(name, { setValueAs: nullable })}
                  />
                </WithUnit>
              )}
            </Field>
          ))}
        </div>
        <p className="mt-1.5 text-xs text-subtle">Optional. Left empty, levels are typed on each options signal.</p>
      </div>
      <div className="flex flex-col gap-3 border-t border-line pt-3">
        <p className="text-xs leading-relaxed text-subtle">
          Options returns: buying is measured on the premium paid, selling on the margin per lot. Only these charges
          apply; the regular leverage and brokerage never do. Anything missing shows the return as not configured, never
          zero.
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Lot size" error={errors?.lotSize?.message} hint="Units of the underlying per contract.">
            {(c) => (
              <Input {...c} className="num" inputMode="decimal" autoComplete="off" {...decimal('options.lotSize')} />
            )}
          </Field>
          <Field label="Options brokerage charged as" error={errors?.brokerageModel?.message}>
            {(c) => (
              <Select
                {...c}
                {...form.register('options.brokerageModel', {
                  setValueAs: (v: string) => (v ? (v as BrokerageModel) : null),
                })}
              >
                <option value="">Not set</option>
                {BROKERAGE_MODELS.map((m) => (
                  <option key={m} value={m}>
                    {BROKERAGE_MODEL_LABELS[m]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field
            label={`Margin per sold lot (${currency})`}
            error={errors?.referenceMargin?.message}
            hint="For selling. Without it, sold options show no return."
          >
            {(c) => (
              <Input
                {...c}
                className="num"
                inputMode="decimal"
                autoComplete="off"
                {...decimal('options.referenceMargin')}
              />
            )}
          </Field>
        </div>
        {brokerageModel === 'PERCENT' && (
          <div className="grid gap-3 sm:grid-cols-3">
            {!split ? (
              <Field
                label="Options brokerage, entry and exit (%)"
                error={errors?.brokerageRoundTripPct?.message}
                hint="Of the premium. 0.1 means 0.1%."
              >
                {(c) => (
                  <WithUnit unit="%">
                    <Input
                      {...c}
                      className="num pr-9"
                      inputMode="decimal"
                      autoComplete="off"
                      {...decimal('options.brokerageRoundTripPct')}
                    />
                  </WithUnit>
                )}
              </Field>
            ) : (
              <>
                <Field label="Entry brokerage (%)" error={errors?.brokerageEntryPct?.message}>
                  {(c) => (
                    <WithUnit unit="%">
                      <Input
                        {...c}
                        className="num pr-9"
                        inputMode="decimal"
                        autoComplete="off"
                        {...decimal('options.brokerageEntryPct')}
                      />
                    </WithUnit>
                  )}
                </Field>
                <Field label="Exit brokerage (%)" error={errors?.brokerageExitPct?.message}>
                  {(c) => (
                    <WithUnit unit="%">
                      <Input
                        {...c}
                        className="num pr-9"
                        inputMode="decimal"
                        autoComplete="off"
                        {...decimal('options.brokerageExitPct')}
                      />
                    </WithUnit>
                  )}
                </Field>
              </>
            )}
            <div className="flex items-end">
              <Button
                size="sm"
                variant="ghost"
                className="max-md:min-h-11"
                onClick={() => {
                  if (split) {
                    form.setValue('options.brokerageEntryPct', null);
                    form.setValue('options.brokerageExitPct', null);
                  } else {
                    form.setValue('options.brokerageRoundTripPct', null);
                  }
                  setSplit(!split);
                }}
              >
                {split ? 'Use one combined rate' : 'Separate entry and exit rates'}
              </Button>
            </div>
          </div>
        )}
        {(brokerageModel === 'FIXED_PER_ORDER' || brokerageModel === 'FIXED_PER_LOT') && (
          <Field
            label={`Fixed options brokerage (${currency})`}
            error={errors?.brokerageFixed?.message}
            hint={
              brokerageModel === 'FIXED_PER_LOT' ? 'Per lot, on entry and on exit.' : 'Per order, on entry and on exit.'
            }
          >
            {(c) => (
              <Input
                {...c}
                className="num"
                inputMode="decimal"
                autoComplete="off"
                {...decimal('options.brokerageFixed')}
              />
            )}
          </Field>
        )}
      </div>
    </div>
  );
}

function Editor({ row, onClose }: { row: Row | null; onClose: () => void }) {
  const client = useQueryClient();
  const formId = useId();
  const form = useForm<Values>({
    resolver: zodResolver(instrumentSchema),
    defaultValues: row ? valuesOf(row) : BLANK,
  });
  const [showReturns, setShowReturns] = useState(Boolean(row?.roiModel));
  const roiModel = form.watch('roiModel') ?? null;
  const brokerageModel = form.watch('brokerageModel') ?? null;
  const regularEnabled = form.watch('regularEnabled') ?? true;
  const optionsEnabled = form.watch('optionsEnabled') ?? false;
  const [split, setSplit] = useState(row?.brokerageEntryPct != null || row?.brokerageExitPct != null);
  const [leverage, roundTrip, entryPct, exitPct] = form.watch([
    'leverage',
    'brokerageRoundTripPct',
    'brokerageEntryPct',
    'brokerageExitPct',
  ]);
  const currency = form.watch('quoteCurrency') || 'currency';
  const figures = brokerageFigures({
    ...EMPTY_FINANCIAL_CONFIG,
    roiModel,
    brokerageModel,
    leverage: typed(leverage),
    brokerageRoundTripPct: split ? null : typed(roundTrip),
    brokerageEntryPct: split ? typed(entryPct) : null,
    brokerageExitPct: split ? typed(exitPct) : null,
  });
  const decimal = (
    name:
      | 'leverage'
      | 'brokerageRoundTripPct'
      | 'brokerageEntryPct'
      | 'brokerageExitPct'
      | 'brokerageFixed'
      | 'lotSize'
      | 'referenceMargin',
  ) => form.register(name, { setValueAs: nullable });
  const save = useMutation({
    mutationFn: (values: Values) =>
      row ? api.put(`/admin/instruments/${row.id}`, values) : api.post('/admin/instruments', values),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['admin', 'instruments'] });
      toast.success('Instrument saved');
      onClose();
    },
  });
  const errors = form.formState.errors;
  const active = form.watch('active') ?? true;
  /** Options switched on the first time: the premium starts like the underlying's prices, nothing else filled in. */
  const setOptions = (on: boolean) => {
    form.setValue('optionsEnabled', on, { shouldDirty: true });
    if (on && !form.getValues('options')) {
      form.setValue(
        'options',
        newOptionsSetup({
          pricePrecision: Number(form.getValues('pricePrecision')) || 0,
          tickSize: String(form.getValues('tickSize') || '0.01'),
          quoteCurrency: String(form.getValues('quoteCurrency') || ''),
        }),
        { shouldDirty: true },
      );
    }
  };
  const noMethod = active && !regularEnabled && !optionsEnabled;
  return (
    <Dialog
      open
      wide
      sheet
      onOpenChange={(o) => !o && onClose()}
      title={row ? `Edit ${row.symbol}` : 'New instrument'}
      description="Changes apply to new signals. Trades already published keep the settings they were published with."
      footer={
        <div className="flex w-full flex-col gap-2">
          <FormError error={save.error} />
          <Button
            type="submit"
            form={formId}
            variant="primary"
            size="lg"
            className="w-full"
            loading={save.isPending}
            disabled={noMethod}
          >
            Save
          </Button>
        </div>
      }
    >
      <form
        id={formId}
        onSubmit={(e) => void form.handleSubmit((v) => save.mutate(v))(e)}
        className="flex flex-col gap-5"
        noValidate
      >
        <Section title="Instrument">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label="Symbol"
              required
              error={errors.symbol?.message}
              hint="As the market writes it: NIFTY 50, BTC/USD, S&P 500, BRK.B."
            >
              {(c) => (
                <Input
                  {...c}
                  className="num"
                  autoFocus={!row}
                  autoCapitalize="characters"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={32}
                  placeholder="BTC/USD"
                  {...form.register('symbol')}
                />
              )}
            </Field>
            <Field label="Display name" required error={errors.displayName?.message}>
              {(c) => (
                <Input
                  {...c}
                  autoComplete="off"
                  maxLength={80}
                  placeholder="Bitcoin / US Dollar"
                  {...form.register('displayName')}
                />
              )}
            </Field>
            <Field label="Asset type" error={errors.assetClass?.message}>
              {(c) => (
                <Select {...c} {...form.register('assetClass')}>
                  {ASSET_CLASSES.map((v) => (
                    <option key={v} value={v}>
                      {ASSET_CLASS_LABELS[v]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Quote currency" required error={errors.quoteCurrency?.message}>
                {(c) => (
                  <Input {...c} autoCapitalize="characters" autoComplete="off" {...form.register('quoteCurrency')} />
                )}
              </Field>
              <Field label="Venue" error={errors.exchange?.message} hint="Optional.">
                {(c) => <Input {...c} autoComplete="off" {...form.register('exchange', { setValueAs: nullable })} />}
              </Field>
            </div>
          </div>
        </Section>

        <Section
          title="Trading capabilities"
          description="How this instrument can be traded. Switching one off only stops new signals of that kind: published trades keep everything."
        >
          <div
            className="grid gap-x-4 rounded-lg border border-line px-3 sm:grid-cols-2"
            data-testid="trading-capabilities"
          >
            <Switch
              label="Regular"
              description="Prices of the instrument itself."
              checked={regularEnabled}
              onChange={(v) => form.setValue('regularEnabled', v, { shouldDirty: true })}
            />
            <Switch
              label="Options"
              description="Calls and puts, priced as premiums."
              checked={optionsEnabled}
              onChange={setOptions}
            />
          </div>
          {noMethod && (
            <p role="alert" className="text-[13px] text-stop">
              Switch on regular or options trading, or make the instrument unavailable below.
            </p>
          )}
        </Section>

        <Section
          title="Prices and points"
          description="The instrument's own prices: regular entries and levels, and option strikes. A point is not the same size everywhere."
        >
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Field label="Price decimals" error={errors.pricePrecision?.message}>
              {(c) => (
                <Input
                  {...c}
                  className="num"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={8}
                  {...form.register('pricePrecision', { valueAsNumber: true })}
                />
              )}
            </Field>
            <Field label="Tick size" error={errors.tickSize?.message} hint="Smallest price step.">
              {(c) => (
                <Input {...c} className="num" inputMode="decimal" autoComplete="off" {...form.register('tickSize')} />
              )}
            </Field>
            <Field label="Value of 1 point" error={errors.pointSize?.message} hint={`In ${currency}.`}>
              {(c) => (
                <Input {...c} className="num" inputMode="decimal" autoComplete="off" {...form.register('pointSize')} />
              )}
            </Field>
            <Field
              label="Contract multiplier"
              error={errors.contractMultiplier?.message}
              hint="Empty means no money amounts."
            >
              {(c) => (
                <Input
                  {...c}
                  className="num"
                  inputMode="decimal"
                  autoComplete="off"
                  {...form.register('contractMultiplier', { setValueAs: nullable })}
                />
              )}
            </Field>
            <Field label="Unit label" required error={errors.unitLabel?.message} hint="oz, BTC, lot…">
              {(c) => <Input {...c} autoComplete="off" {...form.register('unitLabel')} />}
            </Field>
          </div>
        </Section>

        {regularEnabled && (
          <Section
            title="Regular: default levels"
            description="Distances from the entry, in points, that the composer starts from. Target 1 and the stop-loss are needed; targets 2 and 3 are optional."
          >
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {(
                [
                  ['defaultStopPoints', 'Stop-loss'],
                  ['defaultTargetPoints', 'Target 1'],
                  ['defaultTarget2Points', 'Target 2'],
                  ['defaultTarget3Points', 'Target 3'],
                ] as const
              ).map(([name, label]) => (
                <Field key={name} label={label} error={errors[name]?.message}>
                  {(c) => (
                    <WithUnit unit="pts">
                      <Input
                        {...c}
                        className="num pr-11"
                        inputMode="decimal"
                        autoComplete="off"
                        {...form.register(name, { setValueAs: nullable })}
                      />
                    </WithUnit>
                  )}
                </Field>
              ))}
            </div>
          </Section>
        )}

        {regularEnabled && (
          <Section
            title="Regular: leverage and brokerage"
            description="New signals keep a copy of these settings, so changing them never alters a published trade."
          >
            <div data-testid="returns-settings" className="flex flex-col gap-3">
              {!showReturns ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-line-strong p-3">
                  <p className="min-w-0 flex-1 text-sm text-muted">
                    {row ? returnsSummary(row) : 'Not set.'} Without these, trades show points only, never a guessed
                    return.
                  </p>
                  <Button
                    size="sm"
                    onClick={() => {
                      setShowReturns(true);
                      if (!form.getValues('roiModel')) form.setValue('roiModel', 'LEVERAGED_PRICE_MOVE');
                    }}
                  >
                    Set up returns
                  </Button>
                </div>
              ) : (
                <>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <Field label="Return model" error={errors.roiModel?.message}>
                      {(c) => (
                        <Select
                          {...c}
                          {...form.register('roiModel', { setValueAs: (v: string) => (v ? (v as RoiModel) : null) })}
                        >
                          <option value="">Not set</option>
                          <option value="LEVERAGED_PRICE_MOVE">{ROI_MODEL_LABELS.LEVERAGED_PRICE_MOVE}</option>
                        </Select>
                      )}
                    </Field>
                    {roiModel === 'LEVERAGED_PRICE_MOVE' && (
                      <Field label="Reference leverage (×)" error={errors.leverage?.message} hint="170 for 170×.">
                        {(c) => (
                          <WithUnit unit="×">
                            <Input
                              {...c}
                              className="num pr-9"
                              inputMode="decimal"
                              autoComplete="off"
                              placeholder="170"
                              {...decimal('leverage')}
                            />
                          </WithUnit>
                        )}
                      </Field>
                    )}
                    {roiModel && (
                      <Field label="Brokerage charged as" error={errors.brokerageModel?.message}>
                        {(c) => (
                          <Select
                            {...c}
                            {...form.register('brokerageModel', {
                              setValueAs: (v: string) => (v ? (v as BrokerageModel) : null),
                            })}
                          >
                            <option value="">Not set</option>
                            {BROKERAGE_MODELS.filter((m) => m === 'PERCENT').map((m) => (
                              <option key={m} value={m}>
                                {BROKERAGE_MODEL_LABELS[m]}
                              </option>
                            ))}
                          </Select>
                        )}
                      </Field>
                    )}
                  </div>
                  {roiModel && brokerageModel === 'PERCENT' && (
                    <div className="grid gap-3 sm:grid-cols-3">
                      {!split ? (
                        <Field
                          label="Brokerage, entry and exit together (%)"
                          error={errors.brokerageRoundTripPct?.message}
                          hint="Charged once per trade. 0.07 means 0.07%."
                        >
                          {(c) => (
                            <WithUnit unit="%">
                              <Input
                                {...c}
                                className="num pr-9"
                                inputMode="decimal"
                                autoComplete="off"
                                placeholder="0.07"
                                {...decimal('brokerageRoundTripPct')}
                              />
                            </WithUnit>
                          )}
                        </Field>
                      ) : (
                        <>
                          <Field label="Entry brokerage (%)" error={errors.brokerageEntryPct?.message}>
                            {(c) => (
                              <WithUnit unit="%">
                                <Input
                                  {...c}
                                  className="num pr-9"
                                  inputMode="decimal"
                                  autoComplete="off"
                                  {...decimal('brokerageEntryPct')}
                                />
                              </WithUnit>
                            )}
                          </Field>
                          <Field label="Exit brokerage (%)" error={errors.brokerageExitPct?.message}>
                            {(c) => (
                              <WithUnit unit="%">
                                <Input
                                  {...c}
                                  className="num pr-9"
                                  inputMode="decimal"
                                  autoComplete="off"
                                  {...decimal('brokerageExitPct')}
                                />
                              </WithUnit>
                            )}
                          </Field>
                        </>
                      )}
                      <div className="flex items-end">
                        <Button
                          size="sm"
                          variant="ghost"
                          className="max-md:min-h-11"
                          onClick={() => {
                            if (split) {
                              form.setValue('brokerageEntryPct', null);
                              form.setValue('brokerageExitPct', null);
                            } else {
                              form.setValue('brokerageRoundTripPct', null);
                            }
                            setSplit(!split);
                          }}
                        >
                          {split ? 'Use one combined rate' : 'Separate entry and exit rates'}
                        </Button>
                      </div>
                    </div>
                  )}
                  {roiModel === 'LEVERAGED_PRICE_MOVE' && (
                    <ImpactPreview leverage={typed(leverage)} brokerage={figures.brokerage} impact={figures.impact} />
                  )}
                </>
              )}
            </div>
          </Section>
        )}

        {optionsEnabled && (
          <Section
            title="Options"
            description="Premium prices, the venue, and the charges of options trades: kept apart from the regular settings."
          >
            <OptionsSettings
              form={form}
              currency={currency}
              underlyingExchange={String(form.watch('exchange') ?? '')}
            />
          </Section>
        )}
        {row && row.financialConfigVersion > 0 && (
          <p className="-mt-2 text-xs text-subtle">Financial settings version {row.financialConfigVersion}.</p>
        )}

        <Section title="Availability">
          <div className="grid gap-3 sm:grid-cols-[1fr_10rem] sm:items-start">
            <div className="rounded-lg border border-line px-3">
              <Switch
                label="Available for new signals"
                description={row?.archivedAt ? 'Archived. Restore it from the list before switching it on.' : undefined}
                checked={active && !row?.archivedAt}
                disabled={Boolean(row?.archivedAt)}
                onChange={(v) => form.setValue('active', v)}
              />
            </div>
            <Field label="Sort order" error={errors.sortOrder?.message} hint="Lower comes first.">
              {(c) => (
                <Input
                  {...c}
                  className="num"
                  type="number"
                  inputMode="numeric"
                  {...form.register('sortOrder', { valueAsNumber: true })}
                />
              )}
            </Field>
          </div>
        </Section>
      </form>
    </Dialog>
  );
}

/** On or off for new signals, straight from the list. Saves the instrument as it is with only this changed. */
function AvailabilityToggle({ row, onToggle, busy }: { row: Row; onToggle: () => void; busy: boolean }) {
  if (row.archivedAt) return <Badge>Archived</Badge>;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={row.active}
      aria-label={`${row.symbol} available for new signals`}
      disabled={busy}
      onClick={onToggle}
      className="inline-flex min-h-9 items-center gap-2 rounded-full pr-1 text-[13px] font-medium disabled:opacity-50 max-md:min-h-11"
    >
      <span
        aria-hidden
        className={clsx(
          'relative h-5 w-9 shrink-0 rounded-full border transition-colors',
          row.active ? 'border-success bg-success-soft' : 'border-line-strong bg-bg',
        )}
      >
        <span
          className={clsx(
            'absolute top-0.5 size-3.5 rounded-full transition-[left,background-color]',
            row.active ? 'left-[18px] bg-success' : 'left-0.5 bg-subtle',
          )}
        />
      </span>
      <span className={row.active ? 'text-success' : 'text-muted'}>{row.active ? 'On' : 'Off'}</span>
    </button>
  );
}

function RowActions({
  row,
  onEdit,
  onArchive,
  onRestore,
}: {
  row: Row;
  onEdit: () => void;
  onArchive: () => void;
  onRestore: () => void;
}) {
  return (
    <div className="flex flex-wrap justify-end gap-1.5">
      <Button size="sm" onClick={onEdit} aria-label={`Edit ${row.symbol}`} className="max-md:min-h-11">
        <Pencil className="size-3.5" aria-hidden /> Edit
      </Button>
      {row.archivedAt ? (
        <Button size="sm" onClick={onRestore} aria-label={`Restore ${row.symbol}`} className="max-md:min-h-11">
          <RotateCcw className="size-3.5" aria-hidden /> Restore
        </Button>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          onClick={onArchive}
          aria-label={`Archive ${row.symbol}`}
          className="max-md:min-h-11"
        >
          <Archive className="size-3.5" aria-hidden /> Archive
        </Button>
      )}
    </div>
  );
}

export default function InstrumentsPage() {
  const client = useQueryClient();
  const list = useQuery({
    queryKey: ['admin', 'instruments'],
    queryFn: () => api.get<{ instruments: Row[] }>('/admin/instruments'),
  });
  const [editing, setEditing] = useState<Row | 'new' | null>(null);
  const [archiving, setArchiving] = useState<Row | null>(null);
  const [query, setQuery] = useState('');
  const [show, setShow] = useState<'current' | 'archived' | 'all'>('current');
  const archive = useMutation({
    mutationFn: ({ row, restore }: { row: Row; restore: boolean }) =>
      api.post(`/admin/instruments/${row.id}/${restore ? 'restore' : 'archive'}`),
    onSuccess: (_d, { row, restore }) => {
      void client.invalidateQueries({ queryKey: ['admin', 'instruments'] });
      setArchiving(null);
      toast.success(
        restore ? `${row.symbol} restored. It stays off until you switch it on.` : `${row.symbol} archived`,
      );
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const toggle = useMutation({
    mutationFn: (row: Row) => api.put(`/admin/instruments/${row.id}`, { ...valuesOf(row), active: !row.active }),
    onSuccess: (_d, row) => {
      void client.invalidateQueries({ queryKey: ['admin', 'instruments'] });
      toast.success(row.active ? `${row.symbol} is off for new signals` : `${row.symbol} is on for new signals`);
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const all = useMemo(() => list.data?.instruments ?? [], [list.data]);
  const counts = {
    current: all.filter((i) => !i.archivedAt).length,
    archived: all.filter((i) => i.archivedAt).length,
  };
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const key = symbolSearchKey(q);
    return all.filter(
      (i) =>
        (show === 'all' || (show === 'archived' ? i.archivedAt : !i.archivedAt)) &&
        (!q ||
          [i.symbol, i.displayName, i.exchange ?? '', i.options?.exchange ?? ''].some((v) =>
            v.toLowerCase().includes(q),
          ) ||
          (key !== '' && symbolSearchKey(i.symbol).includes(key))),
    );
  }, [all, query, show]);
  const typeLabel = (i: Row) =>
    ASSET_CLASS_LABELS[i.assetClass as keyof typeof ASSET_CLASS_LABELS] ??
    INSTRUMENT_TYPE_LABELS[i.assetClass as keyof typeof INSTRUMENT_TYPE_LABELS];
  const methodsLabel = (i: Row) =>
    [i.regularEnabled && 'Regular', i.optionsEnabled && 'Options'].filter(Boolean).join(' · ') || 'No method on';
  const levelsLabel = (i: Row) =>
    i.regularEnabled && i.defaultStopPoints !== null && i.defaultTargetPoints !== null
      ? `SL ${formatPoints(i.defaultStopPoints)} · T1 ${formatPoints(i.defaultTargetPoints)} pts`
      : '—';
  const impactOf = (i: Row) => brokerageFigures(i).impact;
  return (
    <>
      <PageHeader
        title="Instruments"
        description="Each instrument once, with the ways it is traded: regular, options, or both, each with its own settings."
        action={
          <Button variant="primary" onClick={() => setEditing('new')}>
            <Plus className="size-4" aria-hidden /> New instrument
          </Button>
        }
      />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 sm:max-w-xs">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted"
            aria-hidden
          />
          <Input
            aria-label="Search instruments"
            type="search"
            placeholder="Search symbol, name or exchange"
            className="pl-9"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <Select
          aria-label="Show"
          value={show}
          onChange={(e) => setShow(e.target.value as typeof show)}
          className="w-auto min-w-[9.5rem]"
        >
          <option value="current">Current ({counts.current})</option>
          <option value="archived">Archived ({counts.archived})</option>
          <option value="all">All ({counts.current + counts.archived})</option>
        </Select>
      </div>
      {list.isPending && <Loading rows={2} label="Loading instruments" />}
      {list.isError && <ErrorState error={list.error} onRetry={() => void list.refetch()} />}
      {list.data && rows.length === 0 && (
        <EmptyState title={query ? 'Nothing matches' : show === 'archived' ? 'Nothing archived' : 'No instruments yet'}>
          {query ? 'Try another symbol, name or exchange.' : undefined}
        </EmptyState>
      )}
      {list.data && rows.length > 0 && (
        <>
          {/* Phones: one card per instrument. */}
          <ul className="flex flex-col gap-3 md:hidden" aria-label="Instruments">
            {rows.map((i) => {
              const impact = impactOf(i);
              return (
                <li key={i.id}>
                  <Card className="p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="num text-base font-semibold">{i.symbol}</p>
                        <p className="text-xs text-muted">
                          {[i.displayName, typeLabel(i), i.exchange].filter(Boolean).join(' · ')}
                        </p>
                        <p className="mt-0.5 text-xs font-medium" data-testid="instrument-methods">
                          {methodsLabel(i)}
                        </p>
                      </div>
                      <AvailabilityToggle row={i} busy={toggle.isPending} onToggle={() => toggle.mutate(i)} />
                    </div>
                    <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-[13px]">
                      <div>
                        <dt className="text-xs text-muted">1 point</dt>
                        <dd className="num">
                          {i.pointSize} {i.quoteCurrency}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-muted">Tick</dt>
                        <dd className="num">{i.tickSize}</dd>
                      </div>
                      <div>
                        <dt className="text-xs text-muted">Default levels</dt>
                        <dd className="num">{levelsLabel(i)}</dd>
                      </div>
                      <div>
                        <dt className="text-xs text-muted">Returns</dt>
                        <dd className="num">
                          {i.regularEnabled ? returnsSummary(i) : null}
                          {i.regularEnabled && impact && (
                            <span className="block text-xs text-muted">−{impact}% per trade</span>
                          )}
                          {i.optionsEnabled && (
                            <span className="block text-xs text-muted">Options: {optionsSummary(i)}</span>
                          )}
                        </dd>
                      </div>
                    </dl>
                    <div className="mt-3 flex items-center justify-between gap-3 border-t border-line pt-3">
                      <span className="text-xs text-muted">
                        {i.tradeCount} {i.tradeCount === 1 ? 'trade' : 'trades'}
                      </span>
                      <RowActions
                        row={i}
                        onEdit={() => setEditing(i)}
                        onArchive={() => setArchiving(i)}
                        onRestore={() => archive.mutate({ row: i, restore: true })}
                      />
                    </div>
                  </Card>
                </li>
              );
            })}
          </ul>
          {/* Tablets and desktops: a table. */}
          <Card className="overflow-x-auto max-md:hidden">
            <table className="w-full min-w-[760px] text-left text-sm">
              <caption className="sr-only">Instruments</caption>
              <thead className="text-xs text-muted">
                <tr>
                  {['Symbol', '1 point', 'Default levels', 'Returns', 'Trades', 'New signals', ''].map((h) => (
                    <th key={h} scope="col" className="px-4 py-2.5 font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((i) => {
                  const impact = impactOf(i);
                  return (
                    <tr key={i.id} className="border-t border-line">
                      <td className="px-4 py-2.5">
                        <span className="font-semibold">{i.symbol}</span>
                        <span className="block text-xs text-muted">
                          {[i.displayName, typeLabel(i), i.exchange].filter(Boolean).join(' · ')}
                        </span>
                        <span className="block text-xs font-medium">{methodsLabel(i)}</span>
                      </td>
                      <td className="num px-4 py-2.5">
                        {i.pointSize} {i.quoteCurrency}
                        <span className="block text-xs text-muted">tick {i.tickSize}</span>
                      </td>
                      <td className="num px-4 py-2.5">{levelsLabel(i)}</td>
                      <td className="num px-4 py-2.5">
                        {i.regularEnabled ? returnsSummary(i) : null}
                        {i.regularEnabled && impact && (
                          <span className="block text-xs text-muted">−{impact}% per trade</span>
                        )}
                        {i.optionsEnabled && (
                          <span className="block text-xs text-muted">Options: {optionsSummary(i)}</span>
                        )}
                      </td>
                      <td className="num px-4 py-2.5">{i.tradeCount}</td>
                      <td className="px-4 py-2.5">
                        <AvailabilityToggle row={i} busy={toggle.isPending} onToggle={() => toggle.mutate(i)} />
                      </td>
                      <td className="px-4 py-2.5">
                        <RowActions
                          row={i}
                          onEdit={() => setEditing(i)}
                          onArchive={() => setArchiving(i)}
                          onRestore={() => archive.mutate({ row: i, restore: true })}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        </>
      )}
      {editing && <Editor row={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      <Dialog
        open={archiving !== null}
        sheet
        onOpenChange={(o) => !o && setArchiving(null)}
        title={archiving ? `Archive ${archiving.symbol}?` : 'Archive'}
        description={
          archiving
            ? `It can no longer be used for new signals, and leaves the filters once it has no trades. Its ${archiving.tradeCount} published ${archiving.tradeCount === 1 ? 'trade keeps its' : 'trades keep their'} history and returns. You can restore it.`
            : undefined
        }
        footer={
          <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button size="lg" onClick={() => setArchiving(null)}>
              Keep it
            </Button>
            <Button
              size="lg"
              variant="danger"
              loading={archive.isPending}
              onClick={() => archiving && archive.mutate({ row: archiving, restore: false })}
            >
              Archive {archiving?.symbol}
            </Button>
          </div>
        }
      >
        <p className="text-sm text-muted">Nothing already published changes.</p>
      </Dialog>
    </>
  );
}
