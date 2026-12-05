import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it, onTestFinished } from 'vitest';
import {
  act,
  admin,
  Client,
  control,
  ctx,
  headSeq,
  LiveClient,
  newSubscriber,
  nextEntry,
  PASSWORD,
  publish,
  signalBody,
  waitUntil,
  withDb,
} from './helpers.js';
import { NativeClient, newInstallationId } from './native.js';

/* Trial (test) trades, positional trades, and priority on every publishing path. Every subscriber check runs as a
 * real subscriber account through the same API the apps use. */

const expoToken = () => `ExponentPushToken[tp${randomBytes(10).toString('hex')}]`;

async function expoMessagesFor(token: string): Promise<{ message: Record<string, any> }[]> {
  const log = (await control('/expo-log')) as { message: Record<string, any> }[];
  return log.filter((e) => e.message.to === token);
}

async function appSubscriber() {
  const created = await newSubscriber(30);
  const app = new NativeClient(null, newInstallationId());
  expect((await app.login(created.loginId, PASSWORD)).status).toBe(200);
  return { ...created, app };
}

/** Everything a subscriber can list or open, flattened to the trade ids and refs it mentions. */
async function everythingVisibleTo(client: Client): Promise<string> {
  const [signals, active, history, feed, notifications] = await Promise.all([
    client.get('/signals?limit=50'),
    client.get('/trades/active'),
    client.get('/trades/history?pageSize=100'),
    client.get('/feed?limit=100'),
    client.get('/notifications?limit=50'),
  ]);
  for (const res of [signals, active, history, feed, notifications]) expect(res.status).toBe(200);
  return JSON.stringify([signals.body, active.body, history.body, feed.body, notifications.body]);
}

async function chartPng(): Promise<Buffer> {
  const { default: sharp } = await import('sharp');
  return sharp({ create: { width: 400, height: 300, channels: 3, background: '#203040' } })
    .png()
    .toBuffer();
}

describe('trial trades', () => {
  it('reach administrators only: no subscriber list, detail, count, image or live update shows them', async () => {
    const member = await newSubscriber(30);
    const live = await LiveClient.connect(member.client.cookie);
    const adminLive = await LiveClient.connect(ctx().adminCookie);
    onTestFinished(() => {
      live.close();
      adminLive.close();
    });
    const head = await headSeq(member.client);
    live.hello(head);
    adminLive.hello(head);
    const unreadBefore = (await member.client.get('/feed?limit=1')).body.unread;

    const trial = await publish({ publishMode: 'TRIAL', priority: 'PRIORITY', category: 'POSITIONAL' });
    expect(trial.ref).toMatch(/^TT-\d{4,}$/);
    expect(trial).toMatchObject({ publishMode: 'TRIAL', category: 'POSITIONAL', priority: 'PRIORITY' });
    expect(trial.events[0].title).toMatch(/^TRIAL · POSITIONAL · /);

    // Administrators: every list and the live stream.
    const adminList = await admin().get('/admin/trades?mode=TRIAL&pageSize=100');
    expect(adminList.body.trades.some((t: { id: string }) => t.id === trial.id)).toBe(true);
    const liveOnly = await admin().get('/admin/trades?mode=LIVE&pageSize=100');
    expect(liveOnly.body.trades.some((t: { id: string }) => t.id === trial.id)).toBe(false);
    await adminLive.waitForEvent((e) => e.tradeId === trial.id);

    // A screenshot and the whole lifecycle, as on a real trade.
    const png = await chartPng();
    const shotId = randomUUID();
    const uploaded = await fetch(`${ctx().api}/admin/trades/${trial.id}/attachments/${shotId}`, {
      method: 'PUT',
      headers: { origin: ctx().origin, 'content-type': 'image/png', cookie: ctx().adminCookie as string },
      body: new Uint8Array(png),
    });
    expect(uploaded.status).toBe(200);
    const activated = await act(trial, 'ACTIVATE');
    expect(activated.status).toBe(201);
    expect(activated.body.trade.id).toBe(trial.id);
    const moved = await act(activated.body.trade, 'MOVE_STOP', {
      price: String(Number(trial.entryLow) - 100),
      comment: 'Testing the SL update.',
    });
    expect(moved.status).toBe(201);
    const trailed = await act(moved.body.trade, 'TRAIL_INSTRUCTION', {
      message: 'Trail your stop-loss to cost.',
      preset: 'TRAIL_TO_COST',
    });
    expect(trailed.status).toBe(201);
    const closed = await act(trailed.body.trade, 'CLOSE', {
      exitPrice: trial.targets[0].price,
      basis: 'HYPOTHETICAL_OUTCOME',
      reason: 'TARGET_ACHIEVED',
      confirm: true,
    });
    expect(closed.status).toBe(201);
    expect(closed.body.trade.status).toBe('CLOSED');
    await adminLive.waitForEvent((e) => e.tradeId === trial.id && e.type === 'TRADE_CLOSED');

    // The subscriber: nothing at all, through every endpoint, and the unread count did not move.
    const seen = await everythingVisibleTo(member.client);
    expect(seen).not.toContain(trial.id);
    expect(seen).not.toContain(trial.ref);
    expect((await member.client.get(`/trades/${trial.id}`)).status).toBe(404);
    expect((await member.client.get(`/trades/history?q=${trial.ref}`)).body.trades).toHaveLength(0);
    expect((await member.client.get(`/signals?category=POSITIONAL&limit=50`)).body.cards).not.toContainEqual(
      expect.objectContaining({ id: trial.id }),
    );
    const image = await fetch(`${ctx().api}/trades/${trial.id}/attachments/${shotId}?size=thumb`, {
      headers: { cookie: member.client.cookie as string },
    });
    expect(image.status).toBe(404);
    const adminImage = await fetch(`${ctx().api}/trades/${trial.id}/attachments/${shotId}?size=thumb`, {
      headers: { cookie: ctx().adminCookie as string },
    });
    expect(adminImage.status).toBe(200);
    expect((await member.client.get('/feed?limit=1')).body.unread).toBe(unreadBefore);

    // A live trade published afterwards does reach the member's stream, so the silence above is meaningful.
    const real = await publish();
    await live.waitForEvent((e) => e.tradeId === real.id);
    expect(live.events.some((e) => e.tradeId === trial.id)).toBe(false);
    expect(live.messages.some((m) => m.reason?.includes(trial.id))).toBe(false);
    expect(adminLive.messages.some((m) => m.type === 'refresh' && m.reason?.includes(trial.id))).toBe(true);
  });

  it('push alerts go to administrators’ devices only, marked TRIAL', async () => {
    const { app } = await appSubscriber();
    const memberToken = expoToken();
    const adminToken = expoToken();
    expect((await app.post('/push/devices', { token: memberToken, platform: 'android' })).status).toBe(201);
    expect((await admin().post('/push/devices', { token: adminToken, platform: 'android' })).status).toBe(201);
    onTestFinished(async () => {
      await admin().req('DELETE', '/push/devices', { token: adminToken });
    });

    const trial = await publish({ publishMode: 'TRIAL', priority: 'PRIORITY' });
    const real = await publish();
    const adminMessages = await waitUntil(
      async () => {
        const mine = await expoMessagesFor(adminToken);
        return mine.some((m) => m.message.data?.tradeId === trial.id) &&
          mine.some((m) => m.message.data?.tradeId === real.id)
          ? mine
          : false;
      },
      15_000,
      'administrator alerts',
    );
    const trialAlert = adminMessages.find((m) => m.message.data?.tradeId === trial.id);
    expect(trialAlert?.message.title).toMatch(/^TRIAL · /);
    // The member gets the real trade, and never the trial.
    const memberMessages = await waitUntil(
      async () => {
        const mine = await expoMessagesFor(memberToken);
        return mine.some((m) => m.message.data?.tradeId === real.id) ? mine : false;
      },
      15_000,
      'member alert',
    );
    expect(memberMessages.some((m) => m.message.data?.tradeId === trial.id)).toBe(false);
    const deliveries = await withDb((db) =>
      db.query(
        `SELECT u.role FROM push_deliveries d JOIN signal_events e ON e.id = d.event_id JOIN users u ON u.id = d.user_id
         WHERE e.trade_id = $1`,
        [trial.id],
      ),
    );
    expect(deliveries.rows.length).toBeGreaterThan(0);
    expect(deliveries.rows.every((r: { role: string }) => r.role === 'ADMIN')).toBe(true);
  });

  it('cannot become live: the database refuses, and publishing for real makes a new trade', async () => {
    const trial = await publish({ publishMode: 'TRIAL' });
    await expect(
      withDb((db) => db.query("UPDATE trades SET publish_mode = 'LIVE' WHERE id = $1", [trial.id])),
    ).rejects.toThrow(/publishing mode of a published trade cannot change/);

    // A live trade with the same entry is not a duplicate of the test.
    const member = await newSubscriber(30);
    const real = await publish({
      entry: Number(trial.entryLow),
      basedOnTrialId: trial.id,
      category: trial.category,
    });
    expect(real.id).not.toBe(trial.id);
    expect(real.ref).toMatch(/^T-\d{4,}$/);
    expect(real.publishMode).toBe('LIVE');
    expect(real.events.map((e: { type: string }) => e.type)).toEqual(['SIGNAL_PUBLISHED']);
    const detail = await member.client.get(`/trades/${real.id}`);
    expect(detail.status).toBe(200);
    expect(JSON.stringify(detail.body)).not.toContain(trial.id);
    const audit = await withDb((db) =>
      db.query("SELECT metadata FROM audit_logs WHERE action = 'SIGNAL_PUBLISHED' AND target_id = $1", [real.id]),
    );
    expect(audit.rows[0].metadata).toMatchObject({ basedOnTrialId: trial.id, publishMode: 'LIVE' });

    // Only a trial can be the source, and only of a live trade.
    const refused = await admin().post('/admin/signals', {
      ...(await signalBody()),
      basedOnTrialId: real.id,
    });
    expect(refused.status).toBe(422);
  });

  it('expires like any trade while waiting for entry, unseen by subscribers', async () => {
    const member = await newSubscriber(30);
    const trial = await publish({ publishMode: 'TRIAL', entryExpiresAt: new Date(Date.now() + 500).toISOString() });
    await withDb((db) =>
      db.query("UPDATE trades SET entry_expires_at = now() - interval '1 second' WHERE id = $1", [trial.id]),
    );
    const expired = await waitUntil(
      async () => {
        const res = await admin().get(`/admin/trades/${trial.id}`);
        return res.body.status === 'EXPIRED' ? res.body : false;
      },
      25_000,
      'trial expiry',
    );
    expect(expired.events.at(-1).title).toMatch(/^TRIAL · /);
    expect(await everythingVisibleTo(member.client)).not.toContain(trial.id);
  });

  it('never changes a performance figure, admin or public', async () => {
    const before = (await admin().get('/admin/performance')).body;
    const trial = await publish({ publishMode: 'TRIAL' });
    const active = (await act(trial, 'ACTIVATE')).body.trade;
    await act(active, 'CLOSE', {
      exitPrice: trial.targets[0].price,
      basis: 'HYPOTHETICAL_OUTCOME',
      reason: 'TARGET_ACHIEVED',
      confirm: true,
    });
    const after = (await admin().get('/admin/performance')).body;
    expect(after.counts).toEqual(before.counts);
    expect(after.results).toEqual(before.results);
    expect(JSON.stringify(after.trades)).not.toContain(trial.id);
    const positional = (await admin().get('/admin/performance?category=POSITIONAL')).body;
    expect(JSON.stringify(positional.trades)).not.toContain(trial.id);
  });
});

describe('positional trades', () => {
  it('are listed, alerted and measured on their own, apart from regular trades', async () => {
    const { app } = await appSubscriber();
    const token = expoToken();
    expect((await app.post('/push/devices', { token, platform: 'ios' })).status).toBe(201);

    const big = await publish({ category: 'POSITIONAL', tradeType: 'SWING' });
    expect(big.category).toBe('POSITIONAL');
    expect(big.events[0].title).toMatch(/^POSITIONAL · /);
    expect(big.events[0].payload.tradeCategory).toBe('POSITIONAL');
    // Positional is not priority unless chosen.
    expect(big.priority).toBe('NORMAL');

    const positionalCards = (await app.get('/signals?category=POSITIONAL&limit=50')).body.cards;
    const regularCards = (await app.get('/signals?category=REGULAR&limit=50')).body.cards;
    expect(positionalCards.some((c: { id: string }) => c.id === big.id)).toBe(true);
    expect(regularCards.some((c: { id: string }) => c.id === big.id)).toBe(false);
    expect((await app.get('/trades/history?category=POSITIONAL&pageSize=100')).body.trades).toContainEqual(
      expect.objectContaining({ id: big.id, category: 'POSITIONAL' }),
    );

    const alert = await waitUntil(
      async () => (await expoMessagesFor(token)).find((m) => m.message.data?.tradeId === big.id),
      15_000,
      'positional alert',
    );
    expect(alert.message.title).toMatch(/^POSITIONAL · /);

    // The member's positional setting silences positional alerts only.
    const prefs = (await app.get('/me/notification-preferences')).body;
    expect(prefs.pushPositional).toBe(true);
    expect((await app.req('PUT', '/me/notification-preferences', { ...prefs, pushPositional: false })).status).toBe(
      200,
    );
    // An older app that does not know the setting leaves it alone.
    const { pushPositional: _omit, ...older } = prefs;
    expect((await app.req('PUT', '/me/notification-preferences', older)).body.pushPositional).toBe(false);
    const quiet = await publish({ category: 'POSITIONAL' });
    const regular = await publish();
    await waitUntil(
      async () => (await expoMessagesFor(token)).some((m) => m.message.data?.tradeId === regular.id),
      15_000,
      'regular alert',
    );
    expect((await expoMessagesFor(token)).some((m) => m.message.data?.tradeId === quiet.id)).toBe(false);
  });

  it('have their own performance record, which regular figures never include', async () => {
    const big = await publish({ category: 'POSITIONAL' });
    const active = (await act(big, 'ACTIVATE')).body.trade;
    const closed = await act(active, 'CLOSE', {
      exitPrice: big.targets[0].price,
      basis: 'HYPOTHETICAL_OUTCOME',
      reason: 'TARGET_ACHIEVED',
      confirm: true,
    });
    expect(closed.status).toBe(201);
    const positional = (await admin().get('/admin/performance?category=POSITIONAL')).body;
    const regular = (await admin().get('/admin/performance')).body;
    expect(positional.trades.some((t: { id: string }) => t.id === big.id)).toBe(true);
    expect(regular.trades.some((t: { id: string }) => t.id === big.id)).toBe(false);

    // The public record, behind the compliance gate, splits the same way, with no approval for any trade.
    const approval = await admin().post('/admin/compliance/public-performance/approvals', {
      jurisdiction: 'Test jurisdiction',
      scope: 'Automated test only',
      reviewerName: 'Test Reviewer',
      documentReference: 'TEST-DOC-POSITIONAL',
      effectiveFrom: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(approval.status).toBe(201);
    onTestFinished(async () => {
      await admin().post(`/admin/compliance/public-performance/approvals/${approval.body.id}/revoke`);
    });
    const gated = new Client(null, ctx().gatedApi);
    const publicPositional = await gated.get('/public/performance?category=POSITIONAL');
    const publicRegular = await gated.get('/public/performance');
    expect(publicPositional.status).toBe(200);
    expect(publicPositional.body.records).toContainEqual(
      expect.objectContaining({ ref: big.ref, category: 'POSITIONAL' }),
    );
    expect(publicRegular.body.records.some((r: { ref: string }) => r.ref === big.ref)).toBe(false);
    expect(JSON.stringify(publicPositional.body)).not.toMatch(/TT-\d/);
    expect(JSON.stringify(publicRegular.body)).not.toMatch(/TT-\d/);
  });
});

describe('priority on every publishing path', () => {
  it('is kept with automatic levels, a range, waiting for entry or active at once', async () => {
    const automatic = await publish({ priority: 'PRIORITY' });
    const low = nextEntry();
    const ranged = await publish({ priority: 'PRIORITY', entryType: 'RANGE', entry: low, entryHigh: String(low + 40) });
    const immediate = await publish({ priority: 'PRIORITY', activateOnPublish: true });
    for (const trade of [automatic, ranged, immediate]) {
      expect(trade.priority).toBe('PRIORITY');
      expect(trade.events[0].priority).toBe('PRIORITY');
    }
    expect(immediate.status).toBe('ACTIVE');
  });
});

describe('activating an awaiting trade', () => {
  it('two administrators at once: one activation, the same trade, and a stale second press is refused', async () => {
    const trade = await publish();
    const [first, second] = await Promise.all([act(trade, 'ACTIVATE'), act(trade, 'ACTIVATE')]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([201, 409]);
    const winner = first.status === 201 ? first : second;
    expect(winner.body.trade).toMatchObject({ id: trade.id, ref: trade.ref, status: 'ACTIVE' });
    const events = (await admin().get(`/admin/trades/${trade.id}`)).body.events;
    expect(events.filter((e: { type: string }) => e.type === 'ENTRY_ACTIVATED')).toHaveLength(1);
  });

  it('a retried press (lost answer, double tap) is applied once', async () => {
    const trade = await publish();
    const press = { action: 'ACTIVATE', expectedVersion: trade.version, idempotencyKey: randomUUID() };
    const [a, b] = await Promise.all([
      admin().post(`/admin/trades/${trade.id}/events`, press),
      admin().post(`/admin/trades/${trade.id}/events`, press),
    ]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect([a.body.replayed, b.body.replayed].sort()).toEqual([false, true]);
    const events = (await admin().get(`/admin/trades/${trade.id}`)).body.events;
    expect(events.filter((e: { type: string }) => e.type === 'ENTRY_ACTIVATED')).toHaveLength(1);
  });
});
