import { randomBytes, randomUUID } from 'node:crypto';
import { generate } from 'otplib';
import { afterAll, describe, expect, it, onTestFinished } from 'vitest';
import {
  act,
  activeTrade,
  admin,
  Client,
  control,
  ctx,
  LiveClient,
  newSubscriber,
  PASSWORD,
  publish,
  signalBody,
  uniqueId,
  waitUntil,
  withDb,
} from './helpers.js';
import { NativeClient } from './native.js';

/* Master Admin, platform rules, Awaiting Entry, trailing wording, removing trades from subscriber screens,
 * per-subscriber history and screenshot permission. */

/** Registers an administrator through the Master Admin and takes them through first sign-in, as a person would. */
async function newAdmin() {
  const loginId = uniqueId('adm');
  const created = await admin().post('/admin/admins', { name: 'Desk Admin', loginId, idempotencyKey: randomUUID() });
  expect(created.status).toBe(201);
  const client = new Client();
  const temp = created.body.temporaryPassword as string;
  expect((await client.post('/auth/login', { identifier: loginId, password: temp })).status).toBe(200);
  expect((await client.post('/auth/change-password', { currentPassword: temp, newPassword: PASSWORD })).status).toBe(
    200,
  );
  const setup = await client.post('/auth/mfa/setup', {});
  const enabled = await client.post('/auth/mfa/enable', { code: await generate({ secret: setup.body.secret }) });
  expect(enabled.status).toBe(200);
  expect((await client.get('/auth/me')).body.next).toBeNull();
  return { client, id: created.body.admin.id as string, loginId };
}

type Settings = Record<string, unknown>;
async function settings(): Promise<Settings> {
  const { id: _i, updatedAt: _u, dataResetAt: _r, ...fields } = (await admin().get('/admin/settings')).body;
  return fields;
}
async function setRules(changes: Settings) {
  const res = await admin().req('PUT', '/admin/settings', { ...(await settings()), ...changes });
  expect(res.status).toBe(200);
  return res;
}

const DEFAULT_RULES = {
  signalStartMode: 'AWAITING_ENTRY',
  entryExpiryMinutesDefault: 240,
  trailingStopWording: 'GENERAL',
  screenshotsAllowedDefault: false,
  historyScope: 'MEMBERSHIP',
};
// Every other test file relies on the defaults.
afterAll(async () => {
  await setRules(DEFAULT_RULES);
});

async function closedTrade() {
  const trade = await activeTrade();
  const res = await act(trade, 'CLOSE', {
    exitPrice: trade.stopLoss,
    basis: 'HYPOTHETICAL_OUTCOME',
    reason: 'STOP_LOSS_HIT',
    confirm: true,
  });
  expect(res.status).toBe(201);
  return res.body.trade as { id: string; ref: string; version: number; status: string };
}

const removeBody = (ids: string[], extra: Record<string, unknown> = {}) => ({
  tradeIds: ids,
  expectedCount: ids.length,
  reason: 'Published by mistake during testing',
  confirm: 'REMOVE',
  ...extra,
});

const deleteBody = (ids: string[], extra: Record<string, unknown> = {}) => ({
  tradeIds: ids,
  expectedCount: ids.length,
  reason: 'Test trade published as live',
  confirm: 'DELETE',
  ...extra,
});

describe('Master Admin', () => {
  it('is the first administrator, and says so', async () => {
    expect((await admin().get('/auth/me')).body.isMasterAdmin).toBe(true);
  });

  it('registers administrators, who can run the desk but cannot manage administrators or platform rules', async () => {
    const { client, id } = await newAdmin();
    const me = (await client.get('/auth/me')).body;
    expect(me).toMatchObject({ role: 'ADMIN', isMasterAdmin: false });

    // The desk works.
    const published = await client.post('/admin/signals', await signalBody());
    expect(published.status).toBe(201);
    expect((await client.get('/admin/settings')).status).toBe(200);

    // Master Admin territory does not.
    const denied = [
      await client.get('/admin/admins'),
      await client.post('/admin/admins', { name: 'X', loginId: uniqueId('adm'), idempotencyKey: randomUUID() }),
      await client.req('PUT', '/admin/settings', await settings()),
      await client.post('/admin/trade-removals', removeBody([published.body.trade.id])),
      await client.post('/admin/trade-removals/restore', { tradeIds: [published.body.trade.id] }),
      await client.post('/admin/trade-deletions', deleteBody([published.body.trade.id])),
      await client.post('/admin/trade-deletions/restore', { tradeIds: [published.body.trade.id] }),
      await client.post('/admin/public-record/unlist', {
        tradeId: published.body.trade.id,
        reason: 'Published by mistake',
      }),
      await client.post('/admin/public-record/relist', { tradeId: published.body.trade.id }),
      await client.req('PUT', `/admin/subscribers/${(await newSubscriber()).id}/screenshots`, {
        screenshotsAllowed: true,
      }),
      await client.post(`/admin/admins/${id}/master`, { isMasterAdmin: true }),
      await client.get('/admin/settings/email'),
      await client.req('PUT', '/admin/settings/email', { enabled: false }),
      await client.post('/admin/settings/email/test', { to: 'someone@example.test' }),
      await client.req('PUT', '/admin/settings/support', {
        supportWhatsapp: '+919876543210',
        supportEmail: 'x@example.test',
      }),
    ];
    for (const res of denied) {
      expect(res.status).toBe(403);
      // The ordinary refusal, which says nothing about who could do this.
      expect(res.body.error.code).toBe('FORBIDDEN');
      expect(JSON.stringify(res.body)).not.toMatch(/master|super/i);
    }

    // Nothing on their screens mentions a higher role or what it did.
    const dashboard = await client.get('/admin/dashboard');
    expect(JSON.stringify(dashboard.body)).not.toMatch(/master admin|super admin/i);
    const audit = await client.get('/admin/audit?pageSize=100');
    expect(audit.status).toBe(200);
    const actions = audit.body.entries.map((e: { action: string }) => e.action);
    expect(actions.some((a: string) => /^ADMIN_|^MASTER_ADMIN|SETTINGS_UPDATED|TRADES_REMOVED/.test(a))).toBe(false);
    const rootAudit = await admin().get('/admin/audit?action=ADMIN_CREATED');
    expect(rootAudit.body.entries.length).toBeGreaterThan(0);
    const list = await admin().get('/admin/admins');
    const row = list.body.admins.find((a: { id: string }) => a.id === id);
    expect(row).toMatchObject({ isMasterAdmin: false, mfaEnabled: true, status: 'ACTIVE', createdBy: 'Root Admin' });
  });

  it('a repeated registration returns the same administrator once, and a taken login is refused', async () => {
    const loginId = uniqueId('adm');
    const body = { name: 'Twice', loginId, idempotencyKey: randomUUID() };
    const first = await admin().post('/admin/admins', body);
    const second = await admin().post('/admin/admins', body);
    expect(second.body.admin.id).toBe(first.body.admin.id);
    expect(second.body.temporaryPassword).toBeNull();
    const taken = await admin().post('/admin/admins', { ...body, idempotencyKey: randomUUID() });
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe('LOGIN_ID_TAKEN');
  });

  it('there is always a Master Admin, and nobody suspends themself', async () => {
    const rootId = ctx().adminId;
    const demote = await admin().post(`/admin/admins/${rootId}/master`, { isMasterAdmin: false });
    expect(demote.status).toBe(409);
    expect(demote.body.error.code).toBe('LAST_MASTER_ADMIN');
    const self = await admin().post(`/admin/admins/${rootId}/status`, { status: 'SUSPENDED' });
    expect(self.status).toBe(422);

    // With a second Master Admin, one can be removed again.
    const { id } = await newAdmin();
    expect((await admin().post(`/admin/admins/${id}/master`, { isMasterAdmin: true })).body.isMasterAdmin).toBe(true);
    expect((await admin().post(`/admin/admins/${id}/master`, { isMasterAdmin: false })).body.isMasterAdmin).toBe(false);
  });

  it('suspending signs the administrator out everywhere; a reset issues a new temporary password', async () => {
    const { client, id, loginId } = await newAdmin();
    const suspended = await admin().post(`/admin/admins/${id}/status`, { status: 'SUSPENDED', note: 'Left' });
    expect(suspended.body.status).toBe('SUSPENDED');
    expect((await client.get('/auth/me')).status).toBe(401);
    await admin().post(`/admin/admins/${id}/status`, { status: 'ACTIVE' });

    const reset = await admin().post(`/admin/admins/${id}/reset`, {});
    expect(reset.status).toBe(200);
    const fresh = new Client();
    const login = await fresh.post('/auth/login', { identifier: loginId, password: reset.body.temporaryPassword });
    expect(login.status).toBe(200);
    expect((await fresh.get('/auth/me')).body.next).toBe('CHANGE_PASSWORD');

    const actions = await withDb(async (db) =>
      (await db.query('SELECT action FROM audit_logs WHERE target_id = $1 ORDER BY id', [id])).rows.map(
        (r: { action: string }) => r.action,
      ),
    );
    expect(actions).toEqual(
      expect.arrayContaining(['ADMIN_CREATED', 'ADMIN_SUSPENDED', 'ADMIN_REACTIVATED', 'ADMIN_ACCESS_RESET']),
    );
  });
});

describe('platform rules', () => {
  it('decide how a signal starts, with the change audited from and to', async () => {
    await setRules({ signalStartMode: 'ACTIVE' });
    const { activateOnPublish: _flag, ...body } = await signalBody();
    const res = await admin().post('/admin/signals', body);
    expect(res.body.trade.status).toBe('ACTIVE');
    expect(res.body.trade.entryExpiresAt).toBeNull();
    const log = await admin().get('/admin/audit?action=SETTINGS_UPDATED');
    expect(log.body.entries[0].metadata.rules.signalStartMode).toEqual({ from: 'AWAITING_ENTRY', to: 'ACTIVE' });
    await setRules({ signalStartMode: 'AWAITING_ENTRY' });
  });

  it('refuse an entry window too short to act on', async () => {
    const res = await admin().req('PUT', '/admin/settings', { ...(await settings()), entryExpiryMinutesDefault: 3 });
    expect(res.status).toBe(422);
  });
});

describe('Awaiting Entry', () => {
  it('a signal that never becomes active is cancelled automatically, once, and subscribers are told', async () => {
    const created = await newSubscriber(30);
    const app = new NativeClient(null);
    expect((await app.login(created.loginId, PASSWORD)).status).toBe(200);
    const token = `ExponentPushToken[ok${randomBytes(10).toString('hex')}]`;
    expect((await app.post('/push/devices', { token, platform: 'android' })).status).toBe(201);

    const trade = await publish({ entryExpiresAt: new Date(Date.now() + 60_000).toISOString() });
    expect(trade.status).toBe('PUBLISHED');
    await withDb((db) =>
      db.query("UPDATE trades SET entry_expires_at = now() - interval '1 second' WHERE id = $1", [trade.id]),
    );
    const expired = await waitUntil(
      async () => {
        const detail = (await admin().get(`/admin/trades/${trade.id}`)).body;
        return detail.status === 'EXPIRED' ? detail : false;
      },
      25_000,
      'automatic expiry',
    );
    expect(expired.events.filter((e: { type: string }) => e.type === 'ENTRY_EXPIRED')).toHaveLength(1);

    // The new signal and its cancellation both reach the phone.
    const sent = await waitUntil(
      async () => {
        const log = (await control('/expo-log')) as { message: Record<string, any> }[];
        const mine = log.filter((e) => e.message.to === token);
        return mine.length >= 2 ? mine : false;
      },
      15_000,
      'two pushes',
    );
    expect(sent.map((e) => e.message.data.category)).toEqual(['NEW_SIGNAL', 'CLOSURE']);
    expect(sent[1]?.message.body).toMatch(/expired before the entry was reached/i);
  });
});

describe('trailing stop wording', () => {
  it('is general by default: the new stop without the distance arithmetic', async () => {
    const trade = await activeTrade();
    const entry = Number(trade.entryLow);
    const res = await act(trade, 'TRAIL_STOP', { referencePrice: String(entry + 150), trailPoints: '20' });
    expect(res.status).toBe(201);
    const event = res.body.trade.events.at(-1);
    expect(event.title).toBe('INTRADAY · SL Trailed');
    expect(event.body).toMatch(/^BUY XAU\/USD\nSL: \$[\d,.]+ → \$[\d,.]+$/);
    expect(`${event.title} ${event.body}`).not.toMatch(/pts|points/i);
  });

  it('states the distance when asked, and accepts a plain new stop', async () => {
    let trade = await activeTrade();
    const entry = Number(trade.entryLow);
    const detailed = await act(trade, 'TRAIL_STOP', {
      referencePrice: String(entry + 150),
      trailPoints: '20',
      wording: 'DETAILED',
    });
    expect(detailed.body.trade.events.at(-1).body).toMatch(/pts from/);
    trade = detailed.body.trade;

    const byPrice = await act(trade, 'TRAIL_STOP', { price: String(entry + 140) });
    expect(byPrice.status).toBe(201);
    expect(Number(byPrice.body.trade.stopLoss)).toBe(entry + 140);
    expect(byPrice.body.trade.events.at(-1).body).not.toMatch(/pts/);

    const both = await act(byPrice.body.trade, 'TRAIL_STOP', {
      price: String(entry + 145),
      referencePrice: String(entry + 160),
      trailPoints: '10',
    });
    expect(both.status).toBe(422);
  });
});

describe('removing trades from subscriber screens', () => {
  it('is all or nothing, needs a reason and the typed confirmation, and never applies to live trades', async () => {
    const closed = await closedTrade();
    const live = await activeTrade();
    const withLive = await admin().post('/admin/trade-removals', removeBody([closed.id, live.id]));
    expect(withLive.status).toBe(409);
    expect(withLive.body.error.message).toMatch(/still live/);
    expect((await admin().post('/admin/trade-removals', removeBody([closed.id], { confirm: 'yes' }))).status).toBe(422);
    expect((await admin().post('/admin/trade-removals', removeBody([closed.id], { reason: 'x' }))).status).toBe(422);
    expect((await admin().post('/admin/trade-removals', removeBody([closed.id], { expectedCount: 2 }))).status).toBe(
      409,
    );
    expect((await admin().get(`/admin/trades/${closed.id}`)).body.removal).toBeNull();
  });

  it('takes a trade off every subscriber screen and out of every figure, and keeps it for administrators', async () => {
    const sub = await newSubscriber(30);
    const closed = await closedTrade();
    const before = (await admin().get('/admin/performance')).body;
    expect((await sub.client.get('/trades/history?pageSize=100')).body.trades.map((t: any) => t.id)).toContain(
      closed.id,
    );
    const live = await LiveClient.connect(sub.client.cookie);
    live.hello(0);
    onTestFinished(() => live.close());

    const removed = await admin().post('/admin/trade-removals', removeBody([closed.id]));
    expect(removed.body).toEqual({ removed: 1 });
    await waitUntil(() => live.messages.find((m) => m.type === 'refresh'), 8000, 'refresh notice');

    // Gone for the subscriber: lists, the trade page, alerts and the unread count.
    expect((await sub.client.get('/trades/history?pageSize=100')).body.trades.map((t: any) => t.id)).not.toContain(
      closed.id,
    );
    const cards = (await sub.client.get('/signals?status=ALL&limit=50')).body.cards;
    expect(cards.map((c: { id: string }) => c.id)).not.toContain(closed.id);
    expect((await sub.client.get(`/trades/${closed.id}`)).status).toBe(404);
    const alerts = (await sub.client.get('/notifications?limit=50')).body.items;
    expect(alerts.map((a: { tradeId: string }) => a.tradeId)).not.toContain(closed.id);

    // Still there for administrators, frozen, and no longer counted.
    const detail = (await admin().get(`/admin/trades/${closed.id}`)).body;
    expect(detail.removal).toMatchObject({ removedBy: 'Root Admin', reason: 'Published by mistake during testing' });
    expect(detail.allowedActions).toEqual([]);
    const listed = (await admin().get('/admin/trades?removed=REMOVED&pageSize=100')).body.trades;
    expect(listed.find((t: { id: string }) => t.id === closed.id)?.removedAt).toEqual(expect.any(String));
    const after = (await admin().get('/admin/performance')).body;
    // Off the record: the losing trade leaves the figures, and the audit log below keeps its outcome.
    expect(after.results.losses).toBe(before.results.losses - 1);
    expect(after.counts.total).toBe(before.counts.total - 1);
    const correct = await act(detail, 'CORRECT', { reason: 'Should not alert anyone', exitPrice: '1' });
    expect(correct.status).toBe(409);
    expect(correct.body.error.code).toBe('TRADE_REMOVED');

    // The audit entry names the trade and its losing outcome.
    const entry = (await admin().get('/admin/audit?action=TRADES_REMOVED_FROM_SCREENS')).body.entries[0];
    expect(entry.metadata.trades).toEqual([
      expect.objectContaining({ id: closed.id, ref: closed.ref, status: 'CLOSED', outcome: 'LOSS' }),
    ]);

    // And it comes back, counted again.
    expect((await admin().post('/admin/trade-removals/restore', { tradeIds: [closed.id] })).body).toEqual({
      restored: 1,
    });
    expect((await sub.client.get(`/trades/${closed.id}`)).status).toBe(200);
    expect((await admin().get('/admin/performance')).body.counts.total).toBe(before.counts.total);
  });
});

describe('deleting trades', () => {
  it('is the Master Admin’s alone, all or nothing, needs a reason and the typed word, and never live trades', async () => {
    const closed = await closedTrade();
    const live = await activeTrade();
    const withLive = await admin().post('/admin/trade-deletions', deleteBody([closed.id, live.id]));
    expect(withLive.status).toBe(409);
    expect(withLive.body.error.message).toMatch(/still live/);
    expect((await admin().post('/admin/trade-deletions', deleteBody([closed.id], { confirm: 'REMOVE' }))).status).toBe(
      422,
    );
    expect((await admin().post('/admin/trade-deletions', deleteBody([closed.id], { reason: 'x' }))).status).toBe(422);
    expect((await admin().post('/admin/trade-deletions', deleteBody([closed.id], { expectedCount: 2 }))).status).toBe(
      409,
    );
    expect((await admin().get(`/admin/trades/${closed.id}`)).body.deletion).toBeNull();
  });

  it('hides a trade from everyone and every figure, and restoring puts back exactly what was there', async () => {
    const sub = await newSubscriber(30);
    const desk = (await newAdmin()).client;
    const closed = await closedTrade();
    const approval = await admin().post('/admin/compliance/public-performance/approvals', {
      jurisdiction: 'Test jurisdiction',
      scope: 'Automated test only',
      reviewerName: 'Test Reviewer',
      documentReference: 'TEST-DOC-DELETE',
      effectiveFrom: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    onTestFinished(async () => {
      await admin().post(`/admin/compliance/public-performance/approvals/${approval.body.id}/revoke`);
    });
    const gated = new Client(null, ctx().gatedApi);
    const publicBefore = (await gated.get('/public/performance')).body;
    const internalBefore = (await admin().get('/admin/performance')).body;
    expect(publicBefore.records.map((r: { ref: string }) => r.ref)).toContain(closed.ref);
    const ids = async (client: Client, query = '') =>
      (await client.get(`/admin/trades?pageSize=100&status=CLOSED${query}`)).body.trades.map(
        (t: { id: string }) => t.id,
      );
    expect(await ids(desk)).toContain(closed.id);

    const deleted = await admin().post('/admin/trade-deletions', deleteBody([closed.id]));
    expect(deleted.body).toEqual({ deleted: 1 });

    // Subscribers: gone everywhere.
    expect((await sub.client.get(`/trades/${closed.id}`)).status).toBe(404);
    expect((await sub.client.get('/trades/history?pageSize=100')).body.trades.map((t: any) => t.id)).not.toContain(
      closed.id,
    );
    // Other administrators: not in any list, not even when they ask for deleted ones, and no trade page.
    expect(await ids(desk)).not.toContain(closed.id);
    expect(await ids(desk, '&deleted=DELETED')).not.toContain(closed.id);
    expect((await desk.get(`/admin/trades/${closed.id}`)).status).toBe(404);
    expect(
      (await desk.get('/admin/audit?action=TRADES_DELETED')).body.entries.some(
        (e: { metadata: { trades?: { id: string }[] } }) => e.metadata.trades?.some((t) => t.id === closed.id),
      ),
    ).toBe(false);
    // The Master Admin: only in the Deleted list, frozen, with who, when and why.
    expect(await ids(admin())).not.toContain(closed.id);
    expect(await ids(admin(), '&deleted=DELETED')).toContain(closed.id);
    const detail = (await admin().get(`/admin/trades/${closed.id}`)).body;
    expect(detail.deletion).toMatchObject({ deletedBy: 'Root Admin', reason: 'Test trade published as live' });
    expect(detail.allowedActions).toEqual([]);
    // Every figure, internal and public, without it.
    const internalAfter = (await admin().get('/admin/performance')).body;
    expect(internalAfter.counts.total).toBe(internalBefore.counts.total - 1);
    expect(internalAfter.results.losses).toBe(internalBefore.results.losses - 1);
    const publicAfter = (await gated.get('/public/performance')).body;
    expect(publicAfter.records.map((r: { ref: string }) => r.ref)).not.toContain(closed.ref);
    expect(publicAfter.counts.total).toBe(publicBefore.counts.total - 1);
    expect(publicAfter.results.losses).toBe(publicBefore.results.losses - 1);
    // Nothing else can bring it back to screens, or touch it.
    expect((await admin().post('/admin/trade-removals/restore', { tradeIds: [closed.id] })).body).toEqual({
      restored: 0,
    });
    expect((await sub.client.get(`/trades/${closed.id}`)).status).toBe(404);
    expect(
      (await admin().post('/admin/public-record/unlist', { tradeId: closed.id, reason: 'Already deleted' })).status,
    ).toBe(404);
    expect((await admin().post('/admin/trade-deletions', deleteBody([closed.id]))).status).toBe(409);
    // The audit entry names the trade and its losing outcome.
    const entry = (await admin().get('/admin/audit?action=TRADES_DELETED')).body.entries[0];
    expect(entry.metadata.trades).toEqual([
      expect.objectContaining({ id: closed.id, ref: closed.ref, status: 'CLOSED', outcome: 'LOSS' }),
    ]);

    // Restored: back for everyone and in every figure, exactly as before.
    expect((await admin().post('/admin/trade-deletions/restore', { tradeIds: [closed.id] })).body).toEqual({
      restored: 1,
    });
    expect((await sub.client.get(`/trades/${closed.id}`)).status).toBe(200);
    expect(await ids(desk)).toContain(closed.id);
    expect((await admin().get(`/admin/trades/${closed.id}`)).body).toMatchObject({ deletion: null, removal: null });
    expect((await admin().get('/admin/performance')).body.counts).toEqual(internalBefore.counts);
    expect((await gated.get('/public/performance')).body.counts).toEqual(publicBefore.counts);
  });

  it('keeps a trade that was already off subscriber screens off them after it is restored', async () => {
    const closed = await closedTrade();
    expect((await admin().post('/admin/trade-removals', removeBody([closed.id]))).status).toBe(200);
    expect((await admin().post('/admin/trade-deletions', deleteBody([closed.id]))).status).toBe(200);
    expect((await admin().post('/admin/trade-deletions/restore', { tradeIds: [closed.id] })).status).toBe(200);
    const detail = (await admin().get(`/admin/trades/${closed.id}`)).body;
    expect(detail.deletion).toBeNull();
    expect(detail.removal).toMatchObject({ reason: 'Published by mistake during testing' });
    await admin().post('/admin/trade-removals/restore', { tradeIds: [closed.id] });
  });
});

describe('each subscriber’s own history', () => {
  it('starts with their membership, live trades included; the ALL scope shows everything', async () => {
    const earlier = await closedTrade();
    const stillLive = await activeTrade();
    const sub = await newSubscriber(30);
    const ids = async () =>
      (await sub.client.get('/trades/history?pageSize=100')).body.trades.map((t: { id: string }) => t.id);

    expect(await ids()).not.toContain(earlier.id);
    // A trade published before they joined stays out even while it is live: its updates would have no context.
    expect(await ids()).not.toContain(stillLive.id);
    expect((await sub.client.get(`/trades/${earlier.id}`)).status).toBe(404);
    const alerts = (await sub.client.get('/notifications?limit=50')).body;
    expect(alerts.items).toHaveLength(0);
    expect(alerts.unread).toBe(0);

    await setRules({ historyScope: 'ALL' });
    expect(await ids()).toContain(earlier.id);
    expect(await ids()).toContain(stillLive.id);
    await setRules({ historyScope: 'MEMBERSHIP' });
  });

  it('can be cleared by the subscriber alone, leaving live trades and everyone else untouched', async () => {
    const a = await newSubscriber(30);
    const b = await newSubscriber(30);
    const finished = await closedTrade();
    const live = await activeTrade();

    const cleared = await a.client.post('/me/history/clear', { confirm: true });
    expect(cleared.body.cleared).toBeGreaterThanOrEqual(1);
    const aView = (await a.client.get('/trades/history?pageSize=100')).body.trades;
    expect(aView.find((t: { id: string }) => t.id === finished.id)?.hidden).toBe(true);
    const aShown = (await a.client.get('/trades/history?pageSize=100&visibility=SHOWN')).body.trades;
    expect(aShown.map((t: { id: string }) => t.id)).not.toContain(finished.id);
    expect(aShown.map((t: { id: string }) => t.id)).toContain(live.id);
    const aCards = (await a.client.get('/signals?status=ALL&limit=50')).body.cards.map((c: { id: string }) => c.id);
    expect(aCards).not.toContain(finished.id);
    expect(aCards).toContain(live.id);
    const bCards = (await b.client.get('/signals?status=ALL&limit=50')).body.cards.map((c: { id: string }) => c.id);
    expect(bCards).toContain(finished.id);

    expect((await a.client.post('/me/history/restore', {})).body.restored).toBeGreaterThanOrEqual(1);
    const restored = (await a.client.get('/signals?status=ALL&limit=50')).body.cards.map((c: { id: string }) => c.id);
    expect(restored).toContain(finished.id);
  });
});

describe('screenshot permission', () => {
  it('is blocked by default, can be allowed per subscriber or for everyone, and only by the Master Admin', async () => {
    const sub = await newSubscriber(30);
    const allowed = async () => (await sub.client.get('/auth/me')).body.security.screenshotsAllowed;
    expect(await allowed()).toBe(false);

    const set = await admin().req('PUT', `/admin/subscribers/${sub.id}/screenshots`, { screenshotsAllowed: true });
    expect(set.body).toMatchObject({ screenshotsAllowed: true, screenshotsEffective: true });
    expect(await allowed()).toBe(true);

    await admin().req('PUT', `/admin/subscribers/${sub.id}/screenshots`, { screenshotsAllowed: null });
    expect(await allowed()).toBe(false);
    await setRules({ screenshotsAllowedDefault: true });
    expect(await allowed()).toBe(true);
    await setRules({ screenshotsAllowedDefault: false });

    const audit = (await admin().get(`/admin/audit?targetId=${sub.id}`)).body.entries.map(
      (e: { action: string }) => e.action,
    );
    expect(audit).toContain('SUBSCRIBER_SCREENSHOT_PERMISSION_SET');
  });
});

describe('public results page', () => {
  it('shows times and definitions, leaves removed trades out, and never filters figures by outcome', async () => {
    const closed = await closedTrade();
    await admin().post('/admin/trade-removals', removeBody([closed.id]));
    onTestFinished(async () => {
      await admin().post('/admin/trade-removals/restore', { tradeIds: [closed.id] });
    });
    const approval = await admin().post('/admin/compliance/public-performance/approvals', {
      jurisdiction: 'Test jurisdiction',
      scope: 'Automated test only',
      reviewerName: 'Test Reviewer',
      documentReference: 'TEST-DOC-2',
      effectiveFrom: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    onTestFinished(async () => {
      await admin().post(`/admin/compliance/public-performance/approvals/${approval.body.id}/revoke`);
    });
    const gated = new Client(null, ctx().gatedApi);
    const all = (await gated.get('/public/performance')).body;
    // Taken off subscriber screens, so off the record: neither listed nor counted.
    expect(all.records.map((r: { ref: string }) => r.ref)).not.toContain(closed.ref);
    const shown = await closedTrade();
    const listed = (await gated.get('/public/performance')).body;
    expect(listed.records.find((r: { ref: string }) => r.ref === shown.ref)).toMatchObject({
      status: 'CLOSED',
      outcome: 'LOSS',
      publishedAt: expect.any(String),
      finishedAt: expect.any(String),
    });
    expect(listed.results.losses).toBe(all.results.losses + 1);
    // One set of results, the same calculation as the administrators' dashboard.
    const internal = (await admin().get('/admin/performance')).body;
    expect(listed.counts).toEqual(internal.counts);
    expect(listed.results).toEqual(internal.results);
    expect(JSON.stringify(listed)).not.toMatch(/basis|HYPOTHETICAL|DECLARED|verified/i);

    // Asking for winners only changes nothing: figures are never chosen by outcome.
    const wins = (await gated.get('/public/performance?outcome=WIN')).body;
    expect(wins.results).toEqual(listed.results);
    expect(wins.records).toHaveLength(listed.records.length);

    const info = (await new Client().get('/public/info')).body;
    expect(info).toHaveProperty('aboutBody');
    expect(info).toHaveProperty('dataResetAt');
  });
});
