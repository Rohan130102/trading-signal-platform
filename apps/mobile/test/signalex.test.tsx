import type { AdminTradeDetail, FeedEvent } from '@signaldesk/domain';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { FeedbackSection } from '@/account/Feedback';
import { StopLossSheet } from '@/admin/StopLossSheet';
import { admitImages, imageType } from '@/lib/screenshots';
import { StopPanel, TradeTypeBadge } from '@/trade';
import { ScreenshotViewer } from '@/trade/ScreenshotViewer';
import { ThemeProvider } from '@/theme';
import { ToastProvider } from '@/ui';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => ({}),
}));
jest.mock('@/lib/config', () => ({
  API: { origin: 'https://api.test', problem: null },
  IN_EXPO_GO: true,
  APP_VERSION: '1.2.3',
}));
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: jest.fn(async () => ({ canceled: true, assets: [] })),
  UIImagePickerPreferredAssetRepresentationMode: { Compatible: 'compatible' },
}));
jest.mock('@/lib/api', () => ({
  api: {
    get: jest.fn(async () => ({ items: [] })),
    post: jest.fn(),
    put: jest.fn(),
    patch: jest.fn(),
    delete: jest.fn(),
  },
  apiImageSource: (path: string) => ({ uri: `https://api.test/api/v1${path}` }),
  uploadImage: jest.fn(),
  queryString: () => '',
  ApiError: class MockApiError extends Error {
    code = 'ERROR';
  },
}));
const mockApi = (jest.requireMock('@/lib/api') as { api: { get: jest.Mock; post: jest.Mock } }).api;

const clients: QueryClient[] = [];
afterEach(() => {
  for (const c of clients.splice(0)) c.clear();
  jest.clearAllMocks();
});

const wrap = (node: React.ReactElement) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <ToastProvider>{node}</ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
};

function stopEvent(seq: number, stop: string, kind: 'MANUAL' | 'TRAIL' | 'BREAKEVEN' = 'MANUAL'): FeedEvent {
  return {
    seq,
    id: `e${seq}`,
    tradeId: 't1',
    tradeVersion: seq,
    type: seq === 1 ? 'SIGNAL_PUBLISHED' : 'STOP_MOVED',
    category: seq === 1 ? 'NEW_SIGNAL' : 'UPDATE',
    tone: 'UPDATE',
    priority: 'NORMAL',
    title: 'x',
    body: '',
    tradeStatus: 'ACTIVE',
    createdAt: new Date(Date.UTC(2026, 10, 5, 9, seq)).toISOString(),
    payload: {
      stopKind: kind,
      after: { status: 'ACTIVE', stopLoss: stop, closedFraction: '0', targets: [] },
    },
  };
}

const trade = {
  id: 't1',
  ref: 'T-9',
  symbol: 'NIFTY',
  displayName: 'Nifty',
  pricePrecision: 2,
  quoteCurrency: 'INR',
  unitLabel: 'lot',
  pointSize: '1',
  tickSize: '0.05',
  contractMultiplier: '1',
  direction: 'BUY',
  entryType: 'SINGLE',
  entryLow: '100',
  entryHigh: '100',
  stopLoss: '80',
  originalStopLoss: '80',
  targets: [{ index: 1, price: '150', originalPrice: '150', status: 'OPEN', hitAt: null }],
  status: 'ACTIVE',
  version: 4,
  tradeType: 'SCALPING',
  execution: null,
  allowedActions: ['MOVE_STOP', 'MOVE_STOP_BREAKEVEN', 'TRAIL_INSTRUCTION'],
} as unknown as AdminTradeDetail;

describe('trade type label', () => {
  it('names the type, and shows nothing for trades from before types existed', async () => {
    await wrap(<TradeTypeBadge type="SWING" />);
    expect(screen.getByText('SWING')).toBeTruthy();
    expect(screen.getByLabelText('Swing trade')).toBeTruthy();
    await screen.unmount();
    await wrap(<TradeTypeBadge type={null} />);
    expect(screen.queryByText(/SWING|INTRADAY|SCALPING/)).toBeNull();
  });
});

describe('stop-loss panel for members', () => {
  it('shows the current stop large, the original kept, the latest instruction and the history on request', async () => {
    await wrap(
      <StopPanel
        stopLoss="110"
        originalStopLoss="80"
        stopUpdatedAt={new Date().toISOString()}
        latestInstruction={{ message: 'Trail your stop-loss to cost.', at: new Date().toISOString(), urgent: false }}
        precision={2}
        quoteCurrency="INR"
        events={[stopEvent(1, '80'), stopEvent(2, '95', 'TRAIL'), stopEvent(3, '110')]}
      />,
    );
    expect(screen.getByTestId('stop-current')).toHaveTextContent('₹110.00');
    expect(screen.getByTestId('stop-original')).toHaveTextContent('₹80.00');
    expect(screen.getByText('Trail your stop-loss to cost.')).toBeTruthy();
    expect(screen.getByText(/No order at any broker/)).toBeTruthy();
    expect(screen.queryByText('Trailed')).toBeNull();
    await fireEvent.press(screen.getByTestId('stop-history-toggle'));
    expect(screen.getByText('Stop-loss history (2)')).toBeTruthy();
    expect(screen.getByText('Trailed')).toBeTruthy();
    expect(screen.getByText('Updated')).toBeTruthy();
  });
});

describe('Update SL / Trail SL on the phone', () => {
  it('tightening sends a MOVE_STOP with the version on screen and the members preview', async () => {
    mockApi.post.mockResolvedValueOnce({ trade });
    await wrap(<StopLossSheet trade={trade} initialMode="CUSTOM" onClose={jest.fn()} />);
    await fireEvent.changeText(screen.getByTestId('stop-price'), '95');
    expect(screen.getByText(/less risk on the position/)).toBeTruthy();
    expect(screen.getByText('SCALPING · SL Updated')).toBeTruthy();
    expect(screen.getByText(/SL: ₹80.00 → ₹95.00/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('action-submit'));
    expect(mockApi.post).toHaveBeenCalledWith(
      '/admin/trades/t1/events',
      expect.objectContaining({ action: 'MOVE_STOP', expectedVersion: 4, price: '95' }),
    );
    expect(mockApi.post.mock.calls[0][1].allowWiden).toBeUndefined();
  });

  it('loosening is held until confirmed, then sends allowWiden', async () => {
    mockApi.post.mockResolvedValueOnce({ trade });
    await wrap(<StopLossSheet trade={trade} initialMode="CUSTOM" onClose={jest.fn()} />);
    await fireEvent.changeText(screen.getByTestId('stop-price'), '70');
    expect(screen.getByText('This loosens the stop-loss')).toBeTruthy();
    const submit = screen.getByTestId('action-submit');
    expect(submit).toBeDisabled();
    await fireEvent.press(screen.getByTestId('confirm-loosen'));
    expect(screen.getByTestId('action-submit')).toBeEnabled();
    await fireEvent.press(screen.getByTestId('action-submit'));
    expect(mockApi.post.mock.calls[0][1]).toMatchObject({ action: 'MOVE_STOP', price: '70', allowWiden: true });
  });

  it('a trailing instruction changes no price and keeps one key for retries', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ trade });
    await wrap(<StopLossSheet trade={trade} initialMode="INSTRUCTION" onClose={jest.fn()} />);
    await fireEvent.press(screen.getByTestId('preset-TRAIL_TO_COST'));
    await fireEvent.press(screen.getByTestId('action-submit'));
    await fireEvent.press(screen.getByTestId('action-submit'));
    const [first, second] = mockApi.post.mock.calls.map((call) => call[1]);
    expect(first).toMatchObject({
      action: 'TRAIL_INSTRUCTION',
      preset: 'TRAIL_TO_COST',
      message: 'Trail your stop-loss to cost.',
    });
    expect(first.price).toBeUndefined();
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
  });
});

describe('choosing screenshots', () => {
  const limits = { maxCount: 2, maxBytes: 1000, mimeTypes: ['image/jpeg', 'image/png', 'image/webp'] };
  it('keeps what the server accepts and says why the rest were left out', async () => {
    const { ok, problems } = admitImages(
      [
        { uri: 'file:///a.jpg', mimeType: 'image/jpeg', fileName: 'a.jpg', fileSize: 500 },
        { uri: 'file:///b.heic', mimeType: undefined, fileName: 'b.heic', fileSize: 500 },
        { uri: 'file:///c.png', mimeType: 'image/png', fileName: 'c.png', fileSize: 5000 },
        { uri: 'file:///d.gif', mimeType: 'image/gif', fileName: 'd.gif', fileSize: 10 },
        { uri: 'file:///e.webp', mimeType: 'image/webp', fileName: 'e.webp', fileSize: 10 },
        { uri: 'file:///f.png', mimeType: 'image/png', fileName: 'f.png', fileSize: 10 },
      ],
      2,
      limits,
    );
    expect(ok.map((i) => i.uri)).toEqual(['file:///a.jpg', 'file:///e.webp']);
    expect(problems).toEqual([
      expect.stringContaining('HEIC'),
      expect.stringContaining('the limit is'),
      expect.stringContaining('JPEG, PNG or WebP'),
      expect.stringContaining('Only 2 screenshots'),
    ]);
  });

  it('reads the type from the name when the picker does not say', async () => {
    expect(imageType({ uri: 'file:///x/y/Shot.PNG', mimeType: undefined, fileName: undefined })).toBe('image/png');
    expect(imageType({ uri: 'file:///x', mimeType: 'IMAGE/JPEG', fileName: null })).toBe('image/jpeg');
  });
});

describe('the screenshot viewer', () => {
  const images = [
    { id: 'a', url: '/trades/t1/attachments/a', caption: 'Breakout above resistance', width: 1200, height: 800 },
    { id: 'b', url: '/trades/t1/attachments/b', caption: null, width: 800, height: 1200 },
  ];
  it('shows the picture with its caption and position, and closes', async () => {
    const onClose = jest.fn();
    await wrap(<ScreenshotViewer images={images} initialIndex={0} onClose={onClose} />);
    expect(screen.getByText('1 of 2')).toBeTruthy();
    expect(screen.getByTestId('viewer-caption')).toHaveTextContent('Breakout above resistance');
    expect(screen.getByLabelText('Screenshot: Breakout above resistance')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('viewer-close'));
    expect(onClose).toHaveBeenCalled();
  });

  it('opens at the screenshot that was tapped', async () => {
    await wrap(<ScreenshotViewer images={images} initialIndex={1} onClose={jest.fn()} />);
    expect(screen.getByText('2 of 2')).toBeTruthy();
    expect(screen.getByTestId('viewer-image-b')).toBeTruthy();
    expect(screen.queryByTestId('viewer-caption')).toBeNull();
  });
});

describe('private feedback from a member', () => {
  it('sends only once it says what it is about, with one key and the platform, and is thanked', async () => {
    mockApi.get.mockResolvedValue({ items: [] });
    mockApi.post.mockResolvedValueOnce({ id: 'f1', replayed: false });
    await wrap(<FeedbackSection />);
    await fireEvent.press(screen.getByTestId('feedback-open'));
    expect(screen.getByText(/only the SignalEx team reads it/)).toBeTruthy();
    expect(screen.getByTestId('feedback-submit')).toBeDisabled();
    await fireEvent.changeText(screen.getByTestId('feedback-message'), 'The alerts arrive fast.');
    expect(screen.getByTestId('feedback-submit')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('feedback-category-SIGNALS'));
    await fireEvent.press(screen.getByTestId('rating-4'));
    expect(screen.getByTestId('feedback-submit')).toBeEnabled();
    await fireEvent.press(screen.getByTestId('feedback-submit'));
    expect(mockApi.post).toHaveBeenCalledWith(
      '/me/feedback',
      expect.objectContaining({
        category: 'SIGNALS',
        rating: 4,
        message: 'The alerts arrive fast.',
        appVersion: '1.2.3',
        idempotencyKey: expect.any(String),
      }),
    );
    await waitFor(() => expect(screen.getByTestId('feedback-sent')).toBeTruthy());
  });

  it('lists what was sent and where it stands', async () => {
    mockApi.get.mockResolvedValue({
      items: [
        {
          id: 'f1',
          category: 'BUG',
          rating: null,
          message: 'Chart did not load',
          status: 'RESOLVED',
          hasScreenshot: false,
          createdAt: '2026-11-05T09:00:00Z',
        },
      ],
    });
    await wrap(<FeedbackSection />);
    await waitFor(() => expect(screen.getByText('Chart did not load')).toBeTruthy());
    expect(screen.getByText('Report a Bug')).toBeTruthy();
    expect(screen.getByText('Resolved')).toBeTruthy();
  });
});
