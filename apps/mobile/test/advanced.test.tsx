import {
  type FeedEvent,
  POSITIONAL_TRADE_DISCLAIMER,
  STANDARD_TRADE_DISCLAIMER,
  TRADE_DISCLAIMER_VERSION,
} from '@signaldesk/domain';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { useState } from 'react';
import { TradeFlags } from '@/admin/TradeFlags';
import { ThemeProvider } from '@/theme';
import { FeedCard, TradeDisclaimer } from '@/trade';

jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));

const wrap = (node: React.ReactElement) => render(<ThemeProvider>{node}</ThemeProvider>);

const published: FeedEvent = {
  seq: 9,
  id: 'e9',
  tradeId: 'trade-9',
  tradeVersion: 1,
  type: 'SIGNAL_PUBLISHED',
  category: 'NEW_SIGNAL',
  tone: 'BUY',
  priority: 'NORMAL',
  title: 'POSITIONAL · BUY XAU/USD',
  body: 'Entry: 3,300.00',
  tradeStatus: 'PUBLISHED',
  createdAt: new Date().toISOString(),
  payload: {
    ref: 'T-9',
    symbol: 'XAU/USD',
    direction: 'BUY',
    pricePrecision: 2,
    entryType: 'SINGLE',
    entryLow: '3300',
    entryHigh: '3300',
    tradeCategory: 'POSITIONAL',
    after: { status: 'PUBLISHED', stopLoss: '3120', closedFraction: '0', targets: [] },
  },
};

describe('the trade disclaimer', () => {
  it('is one closed line until tapped, then shows the exact wording and its version', async () => {
    await wrap(<TradeDisclaimer category="REGULAR" />);
    const toggle = screen.getByTestId('trade-disclaimer');
    expect(toggle.props.accessibilityState).toMatchObject({ expanded: false });
    expect(screen.queryByText(STANDARD_TRADE_DISCLAIMER)).toBeNull();
    await fireEvent.press(toggle);
    expect(screen.getByText(STANDARD_TRADE_DISCLAIMER)).toBeTruthy();
    expect(screen.getByText(`Version ${TRADE_DISCLAIMER_VERSION}`)).toBeTruthy();
    expect(screen.queryByText(POSITIONAL_TRADE_DISCLAIMER)).toBeNull();
    await fireEvent.press(toggle);
    expect(screen.queryByText(STANDARD_TRADE_DISCLAIMER)).toBeNull();
  });

  it('adds the positional wording for a positional trade', async () => {
    await wrap(<TradeDisclaimer category="POSITIONAL" />);
    await fireEvent.press(screen.getByTestId('trade-disclaimer'));
    expect(screen.getByText(STANDARD_TRADE_DISCLAIMER)).toBeTruthy();
    expect(screen.getByText(POSITIONAL_TRADE_DISCLAIMER)).toBeTruthy();
  });
});

describe('feed cards for positional and trial trades', () => {
  it('marks a positional trade', async () => {
    await wrap(<FeedCard event={published} />);
    expect(screen.getByTestId('positional-badge')).toBeTruthy();
    expect(screen.queryByTestId('trial-badge')).toBeNull();
  });

  it('a regular trade carries no mark', async () => {
    const { tradeCategory: _drop, ...regular } = published.payload;
    await wrap(<FeedCard event={{ ...published, payload: regular }} />);
    expect(screen.queryByTestId('positional-badge')).toBeNull();
  });

  it('marks a trial, which only an administrator is ever sent', async () => {
    await wrap(<FeedCard event={{ ...published, payload: { ...published.payload, trial: true } }} />);
    expect(screen.getByTestId('trial-badge')).toBeTruthy();
  });
});

function Flags({ locked }: { locked?: boolean }) {
  const [category, setCategory] = useState<'REGULAR' | 'POSITIONAL'>('REGULAR');
  const [priority, setPriority] = useState<'NORMAL' | 'PRIORITY'>('NORMAL');
  const [mode, setMode] = useState<'LIVE' | 'TRIAL'>('LIVE');
  return (
    <TradeFlags
      category={category}
      priority={priority}
      publishMode={mode}
      onCategory={setCategory}
      onPriority={setPriority}
      onPublishMode={setMode}
      trialLocked={locked}
    />
  );
}

describe('the trade options on the composer', () => {
  it('starts regular, standard and live', async () => {
    await wrap(<Flags />);
    for (const id of ['flag-positional', 'flag-priority', 'flag-trial']) {
      expect(screen.getByTestId(id).props.accessibilityState).toMatchObject({ checked: false });
    }
  });

  it('keeps the three independent: positional does not switch priority on', async () => {
    await wrap(<Flags />);
    await fireEvent.press(screen.getByTestId('flag-positional'));
    expect(screen.getByTestId('flag-positional').props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.getByTestId('flag-priority').props.accessibilityState).toMatchObject({ checked: false });
    expect(screen.getByTestId('flag-trial').props.accessibilityState).toMatchObject({ checked: false });
    await fireEvent.press(screen.getByTestId('flag-trial'));
    expect(screen.getByTestId('flag-trial').props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.getByText(/only administrators see it/)).toBeTruthy();
    expect(screen.getByText(/listed apart for subscribers/)).toBeTruthy();
  });

  it('cannot make a trade published from a trial into a trial again', async () => {
    await wrap(<Flags locked />);
    await fireEvent.press(screen.getByTestId('flag-trial'));
    expect(screen.getByTestId('flag-trial').props.accessibilityState).toMatchObject({ checked: false, disabled: true });
  });
});
