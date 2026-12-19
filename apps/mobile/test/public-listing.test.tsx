import type { AdminTradeDetail } from '@signaldesk/domain';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { PublicListing } from '@/admin/PublicListing';
import { api } from '@/lib/api';
import { ThemeProvider } from '@/theme';
import { ToastProvider } from '@/ui';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('@/lib/api', () => ({
  api: { get: jest.fn(), post: jest.fn(async () => ({})), put: jest.fn(), delete: jest.fn() },
  ApiError: class extends Error {},
  queryString: () => '',
}));
const post = api.post as jest.Mock;
let mockMaster = true;
jest.mock('@/lib/session', () => ({ useSession: () => ({ me: { isMasterAdmin: mockMaster } }) }));

const wrap = (node: React.ReactElement) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ThemeProvider>
        <ToastProvider>{node}</ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );

const trade = (overrides: Partial<AdminTradeDetail> = {}) =>
  ({
    id: 't1',
    ref: 'T-0054',
    symbol: 'XAU/USD',
    status: 'CLOSED',
    publishMode: 'LIVE',
    publicUnlisting: null,
    removal: null,
    ...overrides,
  }) as unknown as AdminTradeDetail;

beforeEach(() => {
  post.mockClear();
  mockMaster = true;
});

describe('the About Us control on the admin trade screen', () => {
  it('says a finished trade is listed and counted, and takes it off only with a reason', async () => {
    await wrap(<PublicListing trade={trade()} />);
    expect(screen.getByText('Listed and counted with the other finished signals.')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('public-unlist-open'));
    expect(screen.getByText(/no figure there counts it/)).toBeTruthy();
    expect(screen.getByTestId('public-unlist-confirm')).toBeDisabled();
    await fireEvent.changeText(screen.getByTestId('public-unlist-reason'), 'Published by mistake');
    expect(screen.getByTestId('public-unlist-confirm')).toBeEnabled();
    await fireEvent.press(screen.getByTestId('public-unlist-confirm'));
    expect(post).toHaveBeenCalledWith('/admin/public-record/unlist', { tradeId: 't1', reason: 'Published by mistake' });
  });

  it('a live trade will be listed when it finishes', async () => {
    await wrap(<PublicListing trade={trade({ status: 'ACTIVE' })} />);
    expect(screen.getByText('It will be listed and counted by itself when it finishes.')).toBeTruthy();
  });

  it('shows who took it off and why, and puts it back', async () => {
    await wrap(
      <PublicListing
        trade={trade({
          publicUnlisting: {
            unlistedAt: '2026-12-06T08:00:00.000Z',
            unlistedBy: 'Desk Admin',
            reason: 'Published by mistake',
          },
        })}
      />,
    );
    expect(screen.getByText(/Taken off by Desk Admin/)).toBeTruthy();
    expect(screen.getByText(/Not listed or counted/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('public-relist'));
    expect(post).toHaveBeenCalledWith('/admin/public-record/relist', { tradeId: 't1' });
  });

  it('shows other administrators where it stands, with no control', async () => {
    mockMaster = false;
    await wrap(<PublicListing trade={trade()} />);
    expect(screen.getByText('Listed and counted with the other finished signals.')).toBeTruthy();
    expect(screen.queryByTestId('public-unlist-open')).toBeNull();
  });

  it('says a trade off subscriber screens is off the page too', async () => {
    await wrap(
      <PublicListing
        trade={trade({ removal: { removedAt: '2026-12-19T19:23:00.000Z', removedBy: 'Owner', reason: 'trial' } })}
      />,
    );
    expect(screen.getByText('Not listed or counted while it is off subscriber screens.')).toBeTruthy();
    expect(screen.queryByTestId('public-unlist-open')).toBeNull();
  });

  it('shows nothing for a trial trade, which is never on the About Us page', async () => {
    await wrap(<PublicListing trade={trade({ publishMode: 'TRIAL' })} />);
    expect(screen.queryByTestId('public-listing')).toBeNull();
  });
});
