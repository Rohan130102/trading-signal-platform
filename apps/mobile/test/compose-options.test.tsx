import type { InstrumentRow } from '@signaldesk/domain';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';
import Compose from '../app/compose';
import { api } from '@/lib/api';
import { ThemeProvider } from '@/theme';
import { ToastProvider } from '@/ui';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => ({}),
}));
jest.mock('@/lib/api', () => ({
  api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() },
  ApiError: class extends Error {},
  queryString: () => '',
}));
const get = api.get as jest.Mock;
const post = api.post as jest.Mock;

const OPTIONS_SETUP = {
  exchange: null,
  pricePrecision: 2,
  tickSize: '0.01',
  pointSize: '1',
  defaultTargetPoints: null,
  defaultStopPoints: null,
  defaultTarget2Points: null,
  defaultTarget3Points: null,
  lotSize: null,
  brokerageModel: null,
  brokerageRoundTripPct: null,
  brokerageEntryPct: null,
  brokerageExitPct: null,
  brokerageFixed: null,
  referenceMargin: null,
} as const;

const BASE = {
  displayName: '',
  quoteCurrency: 'USD',
  pricePrecision: 2,
  tickSize: '0.01',
  pointSize: '1',
  defaultTarget2Points: null,
  defaultTarget3Points: null,
  contractMultiplier: '1',
  exchange: null,
  active: true,
  archivedAt: null,
  tradeCount: 0,
  financialConfigVersion: 0,
  roiModel: null,
  leverage: null,
  brokerageModel: null,
  brokerageRoundTripPct: null,
  brokerageEntryPct: null,
  brokerageExitPct: null,
  brokerageFixed: null,
  lotSize: null,
  referenceMargin: null,
};

/** One underlying, both ways: regular BTC/USD with default levels, and BTC/USD options typed by hand. */
const BTC = {
  ...BASE,
  id: 'btc',
  sortOrder: 1,
  symbol: 'BTC/USD',
  assetClass: 'CRYPTO',
  unitLabel: 'BTC',
  defaultTargetPoints: '150',
  defaultStopPoints: '180',
  regularEnabled: true,
  optionsEnabled: true,
  options: { ...OPTIONS_SETUP, labels: 'CALL_PUT' },
  optionExpiries: ['2099-06-25'],
} as unknown as InstrumentRow;

/** An index traded only as options, written the Indian way. */
const NIFTY = {
  ...BASE,
  id: 'nifty',
  sortOrder: 2,
  symbol: 'NIFTY 50',
  assetClass: 'INDEX',
  quoteCurrency: 'INR',
  unitLabel: 'lot',
  defaultTargetPoints: null,
  defaultStopPoints: null,
  regularEnabled: false,
  optionsEnabled: true,
  options: { ...OPTIONS_SETUP, labels: 'CE_PE', tickSize: '0.05' },
  optionExpiries: [],
} as unknown as InstrumentRow;

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  get.mockImplementation(async (path: string) => {
    if (path === '/admin/instruments') return { instruments: [BTC, NIFTY] };
    if (path === '/admin/templates') return { templates: [] };
    if (path === '/admin/drafts') return { drafts: [] };
    if (path === '/admin/settings') return { signalStartMode: 'AWAITING_ENTRY', entryExpiryMinutesDefault: 0 };
    throw new Error(`unexpected ${path}`);
  });
});

const wrap = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ThemeProvider>
        <ToastProvider>
          <Compose />
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );

const value = (testID: string) => screen.getByTestId(testID).props.value as string;
const checked = (testID: string) => screen.getByTestId(testID).props.accessibilityState?.checked;

describe('options on the phone composer', () => {
  it('offers Regular and Options for BTC/USD, and the four strategies in a grid once Options is chosen', async () => {
    await wrap();
    await fireEvent.press(await screen.findByTestId('instrument-BTC/USD'));
    expect(screen.getByTestId('trading-method')).toBeTruthy();
    expect(screen.getByTestId('direction-BUY')).toBeTruthy();
    expect(screen.queryByTestId('option-strategy')).toBeNull();

    await fireEvent.press(screen.getByTestId('method-OPTIONS'));
    expect(screen.queryByTestId('direction-BUY')).toBeNull();
    for (const id of ['strategy-BUY-CE', 'strategy-BUY-PE', 'strategy-SELL-CE', 'strategy-SELL-PE']) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
    expect(screen.getByTestId('entry-price').props.accessibilityLabel).toBe('Entry premium');

    // Buy Call is one choice: the side and the right, nothing else changes. The entry stays empty.
    await fireEvent.press(screen.getByTestId('strategy-BUY-CE'));
    expect(checked('strategy-BUY-CE')).toBe(true);
    expect(checked('strategy-SELL-PE')).toBe(false);
    expect(value('entry-price')).toBe('');
  });

  it('writes the contract out as it is typed: the date gets its dashes, a used expiry is one tap', async () => {
    await wrap();
    await fireEvent.press(await screen.findByTestId('instrument-BTC/USD'));
    await fireEvent.press(screen.getByTestId('method-OPTIONS'));
    await fireEvent.press(screen.getByTestId('strategy-SELL-CE'));

    await fireEvent.changeText(screen.getByTestId('option-expiry'), '20991231');
    expect(value('option-expiry')).toBe('2099-12-31');
    await fireEvent.changeText(screen.getByTestId('option-strike'), '100000');
    expect(screen.getByTestId('contract-preview').props.children).toBe(
      'SELL BTC/USD 100000 CALL · Expiry Thu 31 Dec 2099',
    );

    await fireEvent.press(screen.getByTestId('expiry-2099-06-25'));
    expect(value('option-expiry')).toBe('2099-06-25');
    expect(screen.getByTestId('contract-preview').props.children).toBe(
      'SELL BTC/USD 100000 CALL · Expiry Thu 25 Jun 2099',
    );
  });

  it('never reads the price of BTC/USD as a premium: each method keeps its own prices', async () => {
    await wrap();
    await fireEvent.press(await screen.findByTestId('instrument-BTC/USD'));
    await fireEvent.press(screen.getByTestId('direction-BUY'));
    await fireEvent.changeText(screen.getByTestId('entry-price'), '100000');

    await fireEvent.press(screen.getByTestId('method-OPTIONS'));
    expect(value('entry-price')).toBe('');
    await fireEvent.changeText(screen.getByTestId('entry-price'), '512.5');

    await fireEvent.press(screen.getByTestId('method-REGULAR'));
    expect(value('entry-price')).toBe('100000');
    await fireEvent.press(screen.getByTestId('method-OPTIONS'));
    expect(value('entry-price')).toBe('512.5');
  });

  it('says what is missing, in order, when Review is pressed too early, and publishes nothing', async () => {
    await wrap();
    await fireEvent.press(await screen.findByTestId('instrument-BTC/USD'));
    await fireEvent.press(screen.getByTestId('method-OPTIONS'));

    await fireEvent.press(screen.getByTestId('compose-review'));
    expect(screen.getByTestId('compose-blocker').props.children).toBe(
      'Choose Buy Call, Buy Put, Sell Call or Sell Put.',
    );
    await fireEvent.press(screen.getByTestId('strategy-BUY-PE'));
    // Any change answers the message.
    expect(screen.queryByTestId('compose-blocker')).toBeNull();

    await fireEvent.press(screen.getByTestId('compose-review'));
    expect(screen.getByTestId('compose-blocker').props.children).toBe('Choose the expiry date.');
    await fireEvent.changeText(screen.getByTestId('option-expiry'), '2099-12-31');
    await fireEvent.press(screen.getByTestId('compose-review'));
    expect(screen.getByTestId('compose-blocker').props.children).toBe('Enter the strike.');
    await fireEvent.changeText(screen.getByTestId('option-strike'), '90000');
    await fireEvent.press(screen.getByTestId('compose-review'));
    expect(screen.getByTestId('compose-blocker').props.children).toBe('Enter the entry premium.');
    await fireEvent.changeText(screen.getByTestId('entry-price'), '850');
    // Options levels are typed by hand: the stop-loss comes before the targets.
    await fireEvent.press(screen.getByTestId('compose-review'));
    expect(screen.getByTestId('compose-blocker').props.children).toBe('Enter the stop-loss.');
    await fireEvent.changeText(screen.getByTestId('custom-stop'), '600');
    await fireEvent.press(screen.getByTestId('compose-review'));
    expect(screen.getByTestId('compose-blocker').props.children).toBe('Enter Target 1.');
    await fireEvent.changeText(screen.getByTestId('custom-target-1'), '1200');

    await fireEvent.press(screen.getByTestId('compose-review'));
    expect(screen.queryByTestId('compose-blocker')).toBeNull();
    expect(screen.getByTestId('compose-review-sheet')).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it('chooses Options by itself for an instrument traded only as options, with CE and PE when it uses them', async () => {
    await wrap();
    await fireEvent.press(await screen.findByTestId('instrument-NIFTY 50'));
    expect(screen.queryByTestId('method-REGULAR')).toBeNull();
    expect(screen.getByTestId('trading-method').props.children).toBe('NIFTY 50 is traded as options.');
    expect(screen.getByTestId('option-strategy')).toBeTruthy();
    // Buy Call and Sell Call both show CE; Buy Put and Sell Put show PE.
    expect(screen.getAllByText('CE')).toHaveLength(2);
    expect(screen.getAllByText('PE')).toHaveLength(2);
    // No default distances: the levels are typed by hand, and the switch to calculated levels is not offered.
    expect(screen.queryByTestId('compose-custom')).toBeNull();
    expect(screen.getByTestId('custom-stop')).toBeTruthy();
  });
});
