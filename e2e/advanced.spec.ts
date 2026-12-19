import { randomUUID } from 'node:crypto';
import { type APIRequestContext, expect, type Page, test } from '@playwright/test';
import {
  POSITIONAL_RISK_NOTE,
  POSITIONAL_TRADE_DISCLAIMER,
  STANDARD_TRADE_DISCLAIMER,
  TRADE_DISCLAIMER_VERSION,
} from '@signaldesk/domain';
import { ADMIN_STATE, actViaApi, adminApi, createSubscriberViaApi, subscriberPage, type TradeBody } from './helpers.js';

test.use({ storageState: ADMIN_STATE });

interface Detail extends TradeBody {
  publishMode: 'LIVE' | 'TRIAL';
  category: 'REGULAR' | 'POSITIONAL';
  priority: 'NORMAL' | 'PRIORITY';
  targets: { index: number; price: string; originalPrice?: string | null }[];
  events: { type: string; title: string }[];
}

async function detail(api: APIRequestContext, id: string): Promise<Detail> {
  const res = await api.get(`/api/v1/admin/trades/${id}`);
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as Detail;
}

/** Publishes from the review dialog, accepting the duplicate warning: the trial and the live trade share levels. */
async function confirmPublish(page: Page, button: string): Promise<string> {
  await page.getByRole('button', { name: button, exact: true }).click();
  const done = page.getByRole('heading', { name: /Published as/ });
  const anyway = page.getByRole('button', { name: 'Publish anyway' });
  await expect(done.or(anyway)).toBeVisible();
  if (await anyway.isVisible()) await anyway.click();
  await expect(done).toBeVisible();
  await page.getByRole('link', { name: 'Open trade' }).click();
  await expect(page).toHaveURL(/\/admin\/trades\/[0-9a-f-]{36}$/);
  return page.url().split('/').pop() as string;
}

async function chartPng(): Promise<Buffer> {
  const { default: sharp } = await import('sharp');
  return sharp({ create: { width: 400, height: 300, channels: 3, background: '#203040' } })
    .png()
    .toBuffer();
}

async function quickActivate(page: Page, ref: string, notice: RegExp): Promise<void> {
  await page.goto('/admin');
  const row = page.getByRole('listitem').filter({ hasText: ref });
  await expect(row.getByRole('link', { name: 'Open Trade' })).toBeVisible();
  await row.getByRole('button', { name: 'Activate Trade' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/becomes active as published/)).toBeVisible();
  await expect(dialog.getByText(notice)).toBeVisible();
  // Nothing more is asked: the optional details stay folded away.
  await expect(dialog.getByLabel('Your entry')).toBeHidden();
  await dialog.getByRole('button', { name: 'Activate and notify' }).click();
  await expect(dialog).toBeHidden();
}

test('acceptance: targets follow the entry; a trial runs its whole life unseen; then the same trade for real', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const api = await adminApi();
  const member = await subscriberPage(browser, await createSubscriberViaApi(api));
  let trialId = '';
  let trialRef = '';

  await test.step('entry 100 with targets 130, 160 and 200, changed to 110, gives 140, 170 and 210', async () => {
    await page.goto('/admin/compose');
    await page.getByRole('radio', { name: /XAU\/USD/ }).check({ force: true });
    await page.getByRole('radio', { name: /BUY/ }).check({ force: true });
    await page.getByLabel('Entry price').fill('100');
    await page.getByRole('radio', { name: 'Manual', exact: true }).check({ force: true });
    await page.getByLabel('Target 1').fill('130');
    await page.getByLabel('Target 2').fill('160');
    await page.getByLabel('Target 3').fill('200');
    await page.getByLabel('Stop-loss').fill('80');
    // Typed one key at a time, as a person would: no flicker through odd values, no dialog.
    await page.getByLabel('Entry price').clear();
    await expect(page.getByLabel('Target 1')).toHaveValue('130');
    await page.getByLabel('Entry price').pressSequentially('110');
    await expect(page.getByLabel('Target 1')).toHaveValue('140');
    await expect(page.getByLabel('Target 2')).toHaveValue('170');
    await expect(page.getByLabel('Target 3')).toHaveValue('210');
    await expect(page.getByLabel('Stop-loss')).toHaveValue('80');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // A target typed by hand keeps its own distance from then on.
    await page.getByLabel('Target 2').fill('175');
    await page.getByLabel('Entry price').fill('100');
    await expect(page.getByLabel('Target 1')).toHaveValue('130');
    await expect(page.getByLabel('Target 2')).toHaveValue('165');
    await page.getByLabel('Entry price').fill('110');
    await page.getByLabel('Target 2').fill('170');
    await expect(page.getByLabel('Target 3')).toHaveValue('210');
  });

  await test.step('published as a trial, positional and priority: three independent choices', async () => {
    const flags = page.getByRole('group', { name: 'Trade options' });
    for (const name of ['Positional', 'Priority']) {
      await expect(flags.getByRole('switch', { name })).toHaveAttribute('aria-checked', 'false');
    }
    const to = page.getByRole('group', { name: 'Publish to' });
    await expect(to.getByRole('radio', { name: /^Subscribers/ })).toBeChecked();
    await expect(to.getByRole('radio', { name: /^Trial/ })).not.toBeChecked();
    await flags.getByRole('switch', { name: 'Positional' }).click();
    await expect(flags.getByRole('switch', { name: 'Priority' })).toHaveAttribute('aria-checked', 'false');
    await flags.getByRole('switch', { name: 'Priority' }).click();
    await to.getByRole('radio', { name: /^Trial/ }).check({ force: true });
    await expect(page.getByRole('heading', { name: 'New trial trade' })).toBeVisible();
    await expect(page.getByRole('radio', { name: /Awaiting entry \(default\)/ })).toBeChecked();
    await page.getByRole('button', { name: /Review and publish/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Publish this trial?' })).toBeVisible();
    await expect(dialog.getByText(/^TRIAL · POSITIONAL · /)).toBeVisible();
    trialId = await confirmPublish(page, 'Publish Trial Trade');
    const trial = await detail(api, trialId);
    trialRef = trial.ref;
    expect(trial).toMatchObject({ publishMode: 'TRIAL', category: 'POSITIONAL', priority: 'PRIORITY' });
    expect(trial.ref).toMatch(/^TT-/);
    expect(trial.targets.map((t) => t.price)).toEqual(['140', '170', '210']);
    expect(trial.stopLoss).toBe('80');
    await expect(page.getByText(/Only administrators see this trade/)).toBeVisible();
  });

  await test.step('a subscriber sees nothing of it, by any route', async () => {
    const signals = await member.request.get('/api/v1/signals?limit=50');
    expect(signals.status()).toBe(200);
    expect(await signals.text()).not.toContain(trialId);
    expect((await member.request.get(`/api/v1/trades/${trialId}`)).status()).toBe(404);
    await member.goto('/app');
    await member.getByRole('radio', { name: /Positional/ }).check({ force: true });
    await expect(member.getByText(POSITIONAL_RISK_NOTE)).toBeVisible();
    await expect(member.getByText(trialRef)).toHaveCount(0);
  });

  await test.step('screenshot, quick activation from the overview, trailing stop and close, as on a live trade', async () => {
    const shot = await api.put(`/api/v1/admin/trades/${trialId}/attachments/${randomUUID()}`, {
      headers: { 'content-type': 'image/png' },
      data: await chartPng(),
    });
    expect(shot.status(), await shot.text()).toBe(200);
    await quickActivate(page, trialRef, /Administrators are notified/);
    await expect(page.getByText('Done. Trial: only administrators are notified.')).toBeVisible();
    let trial = await detail(api, trialId);
    expect(trial.status).toBe('ACTIVE');
    expect(trial.events.filter((e) => e.type === 'ENTRY_ACTIVATED')).toHaveLength(1);
    const trailed = await actViaApi(api, trial, 'TRAIL_STOP', { price: '95' });
    const closed = await actViaApi(api, trailed, 'CLOSE', { exitPrice: '150', reason: 'MANUAL', confirm: true });
    expect(closed.status).toBe('CLOSED');
    trial = await detail(api, trialId);
    expect(trial.events.every((e) => e.title.startsWith('TRIAL · '))).toBe(true);
    expect(await (await member.request.get('/api/v1/trades/history?pageSize=100')).text()).not.toContain(trialId);
  });

  let liveId = '';
  await test.step('published for real as a new trade, with its own reference, after a confirmation', async () => {
    await page.goto(`/admin/trades/${trialId}`);
    await page.getByRole('link', { name: 'Publish for real as a new trade' }).click();
    await expect(page).toHaveURL(/\/admin\/compose\?from=/);
    // The setup as published: the original levels, not the trailed stop.
    await expect(page.getByLabel('Entry price')).toHaveValue('110');
    await expect(page.getByLabel('Target 1')).toHaveValue('140');
    await expect(page.getByLabel('Target 3')).toHaveValue('210');
    await expect(page.getByLabel('Stop-loss')).toHaveValue('80');
    const flags = page.getByRole('group', { name: 'Trade options' });
    const to = page.getByRole('group', { name: 'Publish to' });
    await expect(to.getByRole('radio', { name: /^Trial/ })).not.toBeChecked();
    await expect(to.getByRole('radio', { name: /^Trial/ })).toBeDisabled();
    await expect(to.getByRole('radio', { name: /^Subscribers/ })).toBeChecked();
    await expect(flags.getByRole('switch', { name: 'Positional' })).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('button', { name: /Review and publish/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: `Publish ${trialRef} for real?` })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Publish live trade' })).toBeDisabled();
    await dialog.getByRole('checkbox').check();
    liveId = await confirmPublish(page, 'Publish live trade');
    expect(liveId).not.toBe(trialId);
    const live = await detail(api, liveId);
    expect(live).toMatchObject({ publishMode: 'LIVE', category: 'POSITIONAL' });
    expect(live.ref).not.toMatch(/^TT-/);
    expect(live.events[0]?.title).toMatch(/^POSITIONAL · /);
    expect((await detail(api, trialId)).publishMode).toBe('TRIAL');
  });

  await test.step('the subscriber gets it under Positional, with the risk note and the disclaimer', async () => {
    const live = await detail(api, liveId);
    await member.goto('/app');
    await member.getByRole('radio', { name: /Positional/ }).check({ force: true });
    await expect(member.getByText(live.ref).first()).toBeVisible();
    await member.goto(`/app/trades/${liveId}`);
    await expect(member.getByText(POSITIONAL_RISK_NOTE)).toBeVisible();
    await expect(member.getByText(STANDARD_TRADE_DISCLAIMER)).toBeHidden();
    await member.getByText('Positional trade disclaimer').click();
    await expect(member.getByText(STANDARD_TRADE_DISCLAIMER)).toBeVisible();
    await expect(member.getByText(POSITIONAL_TRADE_DISCLAIMER)).toBeVisible();
    await expect(member.getByText(`Version ${TRADE_DISCLAIMER_VERSION}`)).toBeVisible();
  });

  await test.step('the real trade runs the same way: quick activation, trailing stop, close', async () => {
    const live = await detail(api, liveId);
    await quickActivate(page, live.ref, /Subscribers are notified/);
    const active = await detail(api, liveId);
    expect(active.status).toBe('ACTIVE');
    expect(active.events.filter((e) => e.type === 'ENTRY_ACTIVATED')).toHaveLength(1);
    const trailed = await actViaApi(api, active, 'TRAIL_STOP', { price: '95' });
    expect((await actViaApi(api, trailed, 'CLOSE', { exitPrice: '150', reason: 'MANUAL', confirm: true })).status).toBe(
      'CLOSED',
    );
    await expect
      .poll(async () => (await member.request.get('/api/v1/trades/history?pageSize=100')).text())
      .toContain(liveId);
  });

  await test.step('the finished trial can be deleted from the lists; its record is archived, not erased', async () => {
    await page.goto(`/admin/trades/${trialId}`);
    await page.getByRole('button', { name: 'Delete trial' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: `Delete trial ${trialRef}?` })).toBeVisible();
    await dialog.getByRole('button', { name: 'Delete trial' }).click();
    await expect(page).toHaveURL(/\/admin\/trades$/);
    const archived = await detail(api, trialId);
    expect(archived.events.length).toBeGreaterThan(0);
  });
});

async function awaitingTrial(api: APIRequestContext, entry: string): Promise<TradeBody> {
  const instruments = (await (await api.get('/api/v1/admin/instruments')).json()) as {
    instruments: { id: string; symbol: string }[];
  };
  const res = await api.post('/api/v1/admin/signals', {
    data: {
      instrumentId: instruments.instruments.find((i) => i.symbol === 'XAU/USD')?.id,
      direction: 'SELL',
      entryType: 'SINGLE',
      entryLow: entry,
      entryHigh: entry,
      targets: [String(Number(entry) - 20)],
      stopLoss: String(Number(entry) + 20),
      publishMode: 'TRIAL',
      idempotencyKey: randomUUID(),
      activateOnPublish: false,
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { trade: TradeBody }).trade;
}

test('a trade activated elsewhere loses its Activate button at once, without a refresh', async ({ page }) => {
  const api = await adminApi();
  const trade = await awaitingTrial(api, '4321.5');
  await page.goto('/admin');
  const row = page.getByRole('listitem').filter({ hasText: trade.ref });
  await expect(row.getByRole('button', { name: 'Activate Trade' })).toBeVisible();
  // Another administrator activates it from their own screen.
  await actViaApi(api, trade, 'ACTIVATE');
  await expect(row.getByRole('button', { name: 'Activate Trade' })).toHaveCount(0);
});

test('a stale screen cannot activate a trade twice: it is read fresh before anything is sent', async ({ page }) => {
  const api = await adminApi();
  const trade = await awaitingTrial(api, '4333.5');
  // Live updates are held back, so this screen still shows the trade as awaiting entry.
  await page.routeWebSocket(/\/ws/, () => {});
  await page.goto('/admin');
  const row = page.getByRole('listitem').filter({ hasText: trade.ref });
  await expect(row.getByRole('button', { name: 'Activate Trade' })).toBeVisible();
  await actViaApi(api, trade, 'ACTIVATE');
  await row.getByRole('button', { name: 'Activate Trade' }).click();
  await expect(page.getByText(`${trade.ref} can no longer be activated. It is active.`)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const after = await detail(api, trade.id);
  expect(after.events.filter((e) => e.type === 'ENTRY_ACTIVATED')).toHaveLength(1);
});

test('a trade awaiting entry can be activated straight from the composer, beside Open trade', async ({ page }) => {
  const api = await adminApi();
  await page.goto('/admin/compose');
  await page.getByRole('radio', { name: /XAU\/USD/ }).check({ force: true });
  await page.getByRole('radio', { name: /BUY/ }).check({ force: true });
  await page.getByLabel('Entry price').fill('4187.25');
  await page
    .getByRole('group', { name: 'Publish to' })
    .getByRole('radio', { name: /^Trial/ })
    .check({ force: true });
  await expect(page.getByRole('radio', { name: /Awaiting entry \(default\)/ })).toBeChecked();
  await page.getByRole('button', { name: /Review and publish/ }).click();
  await page.getByRole('button', { name: 'Publish Trial Trade', exact: true }).click();
  const done = page.getByRole('heading', { name: /Published as/ });
  const anyway = page.getByRole('button', { name: 'Publish anyway' });
  await expect(done.or(anyway)).toBeVisible();
  if (await anyway.isVisible()) await anyway.click();
  await expect(done).toBeVisible();

  const open = page.getByRole('link', { name: 'Open trade' });
  const id = ((await open.getAttribute('href')) ?? '').split('/').pop() as string;
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  expect((await detail(api, id)).status).toBe('PUBLISHED');
  await page.getByRole('button', { name: 'Activate Trade' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/becomes active as published/)).toBeVisible();
  await expect(dialog.getByText(/Administrators are notified/)).toBeVisible();
  // Typing an "n" in the dialog is just typing: the page's N shortcut (Publish another) stays out of the way.
  await dialog.getByText('Add your entry, quantity or a comment').click();
  await dialog.getByLabel('Comment').pressSequentially('Entry reached on the ope');
  await page.keyboard.press('n');
  await expect(dialog.getByLabel('Comment')).toHaveValue('Entry reached on the open');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Activate and notify' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Done. Trial: only administrators are notified.')).toBeVisible();
  // Activated once; the button goes, and the page stays where it was with Open trade still there.
  await expect(page.getByRole('button', { name: 'Activate Trade' })).toHaveCount(0);
  await expect(done).toBeVisible();
  await expect(open).toBeVisible();
  const after = await detail(api, id);
  expect(after.status).toBe('ACTIVE');
  expect(after.events.filter((e) => e.type === 'ENTRY_ACTIVATED')).toHaveLength(1);
});

test('manual levels: typing the entry fills in the targets from the default distances, ready to change', async ({
  page,
}) => {
  await page.goto('/admin/compose');
  await page.getByRole('radio', { name: /XAU\/USD/ }).check({ force: true });
  await page.getByRole('radio', { name: /BUY/ }).check({ force: true });
  // Manual levels chosen before any price is typed.
  await page.getByRole('radio', { name: 'Manual', exact: true }).check({ force: true });
  await expect(page.getByLabel('Target 1')).toHaveValue('');
  await page.getByLabel('Entry price').pressSequentially('3300');
  // 150 points is XAU/USD's Target 1 distance here; it has none for Target 2 or 3, and the stop-loss is left to you.
  await expect(page.getByLabel('Target 1')).toHaveValue('3450');
  await expect(page.getByLabel('Target 2')).toHaveValue('');
  await expect(page.getByLabel('Stop-loss')).toHaveValue('');
  await expect(page.getByText(/Targets start at the default distances from the entry/)).toBeVisible();
  // Not typed over yet, so it follows the direction.
  await page.getByRole('radio', { name: /SELL/ }).check({ force: true });
  await expect(page.getByLabel('Target 1')).toHaveValue('3150');
  await page.getByRole('radio', { name: /BUY/ }).check({ force: true });
  await expect(page.getByLabel('Target 1')).toHaveValue('3450');
  // Typed over: it keeps its own distance from the entry from then on.
  await page.getByLabel('Target 1').fill('3500');
  await page.getByLabel('Entry price').fill('3310');
  await expect(page.getByLabel('Target 1')).toHaveValue('3510');
});

test.describe('the SignalEx brand', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('every icon, the manifest and the offline worker carry the current brand version', async ({ page, request }) => {
    const manifest = (await (await request.get('/manifest.webmanifest')).json()) as {
      name: string;
      icons: { src: string }[];
    };
    expect(manifest.name).toMatch(/SignalEx/);
    expect(manifest.icons.length).toBeGreaterThan(0);
    for (const icon of manifest.icons) expect(icon.src).toMatch(/\?v=sx2$/);
    const worker = await (await request.get('/sw.js')).text();
    expect(worker).toContain('signalex-offline-v2');
    expect(worker).toContain('/icon-192.png?v=sx2');
    const icon = await request.get('/icon-192.png');
    expect(icon.status()).toBe(200);
    expect(icon.headers()['cache-control']).toContain('must-revalidate');
    await page.goto('/login');
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', /\?v=sx2$/);
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', /\?v=sx2$/);
    const logo = page.locator('img[src*="icon-192.png?v=sx2"]').first();
    await expect(logo).toBeVisible();
    expect(await logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  });
});
