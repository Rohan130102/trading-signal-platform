import type { AdminTradeDetail } from '@signaldesk/domain';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { ActivateTradeButton } from '@/admin/parts';
import { api } from '@/lib/api';
import { ThemeProvider } from '@/theme';
import { ToastProvider } from '@/ui';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('@/lib/api', () => ({
  api: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() },
  ApiError: class extends Error {},
  queryString: () => '',
}));
const get = api.get as jest.Mock;
const post = api.post as jest.Mock;

const wrap = (node: React.ReactElement) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ThemeProvider>
        <ToastProvider>{node}</ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );

const fresh = (overrides: Partial<AdminTradeDetail> = {}) =>
  ({
    id: 't1',
    ref: 'TT-0007',
    version: 3,
    symbol: 'BTC/USD',
    direction: 'SELL',
    status: 'PUBLISHED',
    publishMode: 'TRIAL',
    entryType: 'SINGLE',
    entryLow: '3349',
    entryHigh: '3349',
    stopLoss: '3529',
    targets: [{ index: 1, price: '3199' }],
    pricePrecision: 2,
    quoteCurrency: 'USD',
    unitLabel: 'BTC',
    allowedActions: ['ACTIVATE', 'CANCEL'],
    ...overrides,
  }) as unknown as AdminTradeDetail;

beforeEach(() => {
  get.mockReset();
  post.mockReset();
});

describe('Activate Trade outside the trade screen (overview cards and the composer’s Published screen)', () => {
  it('reads the trade fresh, then activates it once through the same sheet as the trade screen', async () => {
    get.mockResolvedValue(fresh());
    post.mockResolvedValue({ trade: fresh({ status: 'ACTIVE', version: 4, allowedActions: [] }) });
    await wrap(<ActivateTradeButton trade={{ id: 't1' }} testID="published-activate" />);
    await fireEvent.press(screen.getByTestId('published-activate'));
    expect(get).toHaveBeenCalledWith('/admin/trades/t1');
    const summary = await screen.findByTestId('activate-summary');
    expect(summary).toHaveTextContent(/becomes active as published/);
    expect(summary).toHaveTextContent(/Administrators are notified/);
    await fireEvent.press(screen.getByText('Activate and notify'));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(
      '/admin/trades/t1/events',
      expect.objectContaining({ action: 'ACTIVATE', expectedVersion: 3, idempotencyKey: expect.any(String) }),
    );
    expect(await screen.findByText('Done. Trial: only administrators are notified.')).toBeTruthy();
  });

  it('sends nothing when the trade was activated elsewhere meanwhile', async () => {
    get.mockResolvedValue(fresh({ status: 'ACTIVE', allowedActions: [] }));
    await wrap(<ActivateTradeButton trade={{ id: 't1' }} testID="published-activate" />);
    await fireEvent.press(screen.getByTestId('published-activate'));
    expect(await screen.findByText('TT-0007 can no longer be activated')).toBeTruthy();
    expect(screen.getByText('It is active.')).toBeTruthy();
    expect(screen.queryByTestId('activate-summary')).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });
});
