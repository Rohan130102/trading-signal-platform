import type { InstrumentSpec } from '@signaldesk/domain';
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

/** Two default targets, as BTC/USD has: 150 and 220 points, 1 point = 1 USD; stop 180 points. */
const BTC: InstrumentSpec & {
  id: string;
  active: boolean;
  sortOrder: number;
  regularEnabled: boolean;
  optionsEnabled: boolean;
  options: null;
  optionExpiries: string[];
} = {
  id: 'btc',
  active: true,
  sortOrder: 1,
  symbol: 'BTC/USD',
  displayName: 'Bitcoin',
  assetClass: 'CRYPTO',
  quoteCurrency: 'USD',
  pricePrecision: 2,
  tickSize: '0.01',
  pointSize: '1',
  defaultTargetPoints: '150',
  defaultTarget2Points: '220',
  defaultTarget3Points: null,
  defaultStopPoints: '180',
  contractMultiplier: '1',
  unitLabel: 'BTC',
  regularEnabled: true,
  optionsEnabled: false,
  options: null,
  optionExpiries: [],
};

beforeEach(() => {
  get.mockReset();
  get.mockImplementation(async (path: string) => {
    if (path === '/admin/instruments') return { instruments: [BTC] };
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

describe('manual levels on the phone composer', () => {
  it('fills Target 1 and Target 2 from the entry; anything typed over is kept; the stop-loss is left alone', async () => {
    await wrap();
    await screen.findByTestId('instrument-BTC/USD');
    await fireEvent.press(screen.getByTestId('direction-BUY'));
    // Manual levels chosen before any price is typed: nothing to fill in yet.
    await fireEvent.press(screen.getByTestId('compose-custom'));
    expect(value('custom-target-1')).toBe('');
    expect(screen.queryByTestId('compose-default-targets')).toBeNull();

    await fireEvent.changeText(screen.getByTestId('entry-price'), '3300');
    expect(value('custom-target-1')).toBe('3450');
    expect(value('custom-target-2')).toBe('3520');
    expect(value('custom-target-3')).toBe('');
    expect(value('custom-stop')).toBe('');
    expect(screen.getByTestId('compose-default-targets')).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('custom-target-2'), '3600');
    await fireEvent.changeText(screen.getByTestId('entry-price'), '3310');
    expect(value('custom-target-1')).toBe('3460');
    expect(value('custom-target-2')).toBe('3610');

    // Changing the direction moves only the target that was not typed by hand.
    await fireEvent.press(screen.getByTestId('direction-SELL'));
    expect(value('custom-target-1')).toBe('3160');
    expect(value('custom-target-2')).toBe('3610');
  });
});

describe('where a new signal goes', () => {
  it('asks "Publish to" first: Subscribers by default, Trial changes the title and says who sees it', async () => {
    await wrap();
    await screen.findByTestId('instrument-BTC/USD');
    expect(screen.getByText('New signal')).toBeTruthy();
    expect(screen.getByTestId('publish-to-live').props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.getByTestId('publish-to-note').props.children).toMatch(/Every active subscriber/);
    // The Trial flag is not repeated among the trade options.
    expect(screen.queryByTestId('flag-trial')).toBeNull();
    expect(screen.getByTestId('flag-positional')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('publish-to-trial'));
    expect(screen.getByText('New trial trade')).toBeTruthy();
    expect(screen.getByTestId('publish-to-trial').props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.getByTestId('publish-to-note').props.children).toMatch(/Only administrators/);
  });
});
