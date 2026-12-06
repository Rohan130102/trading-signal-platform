import { randomUUID } from 'node:crypto';
import { generate } from 'otplib';
import { describe, expect, it, onTestFinished } from 'vitest';
import { act, activeTrade, admin, Client, ctx, newSubscriber, PASSWORD, publish, uniqueId } from './helpers.js';

/* Taking a trade off the list on the public About Us page, and putting it back. Every public figure keeps
 * counting it, so leaving a losing trade off the list never improves the results. */

async function ordinaryAdmin() {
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
  expect((await client.post('/auth/mfa/enable', { code: await generate({ secret: setup.body.secret }) })).status).toBe(
    200,
  );
  expect((await client.get('/auth/me')).body.isMasterAdmin).toBe(false);
  return client;
}

async function losingTrade() {
  const trade = await activeTrade();
  const res = await act(trade, 'CLOSE', {
    exitPrice: trade.stopLoss,
    basis: 'HYPOTHETICAL_OUTCOME',
    reason: 'STOP_LOSS_HIT',
    confirm: true,
  });
  expect(res.status).toBe(201);
  return res.body.trade as { id: string; ref: string; symbol: string };
}

async function openRecord() {
  const approval = await admin().post('/admin/compliance/public-performance/approvals', {
    jurisdiction: 'Test jurisdiction',
    scope: 'Automated test only',
    reviewerName: 'Test Reviewer',
    documentReference: 'TEST-DOC-LISTING',
    effectiveFrom: new Date(Date.now() - 60_000).toISOString(),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
  expect(approval.status).toBe(201);
  onTestFinished(async () => {
    await admin().post(`/admin/compliance/public-performance/approvals/${approval.body.id}/revoke`);
  });
  return new Client(null, ctx().gatedApi);
}

const refs = (body: { records: { ref: string }[] }) => body.records.map((r) => r.ref);

describe('the list on the public About Us page', () => {
  it('lists every finished trade by itself; an administrator can take one off, and every figure still counts it', async () => {
    const sub = await newSubscriber(30);
    const trade = await losingTrade();
    const gated = await openRecord();
    const desk = await ordinaryAdmin();

    const before = (await gated.get('/public/performance')).body;
    expect(refs(before)).toContain(trade.ref);
    const symbolBefore = (await gated.get(`/public/performance?symbol=${encodeURIComponent(trade.symbol)}`)).body;
    expect(symbolBefore.running.map((p: { ref: string }) => p.ref)).toContain(trade.ref);

    // Any administrator, not only the Master Admin.
    const off = await desk.post('/admin/public-record/unlist', {
      tradeId: trade.id,
      reason: 'Published by mistake during setup',
    });
    expect(off.status).toBe(200);
    expect(off.body).toEqual({ unlisted: true });

    const after = (await gated.get('/public/performance')).body;
    expect(refs(after)).not.toContain(trade.ref);
    expect(after.unlisted).toBe(before.unlisted + 1);
    // Every figure is unchanged: the losing trade is still counted.
    expect(after.counts).toEqual(before.counts);
    expect(after.results).toEqual(before.results);
    expect(after.instruments).toEqual(before.instruments);
    const symbolAfter = (await gated.get(`/public/performance?symbol=${encodeURIComponent(trade.symbol)}`)).body;
    expect(symbolAfter.running).toHaveLength(symbolBefore.running.length);
    expect(symbolAfter.running.at(-1).total).toBe(symbolBefore.running.at(-1).total);
    expect(symbolAfter.running.map((p: { ref: string }) => p.ref)).not.toContain(trade.ref);

    // Nothing changes for subscribers or for the internal figures.
    expect((await sub.client.get(`/trades/${trade.id}`)).status).toBe(200);
    const detail = (await admin().get(`/admin/trades/${trade.id}`)).body;
    expect(detail.publicUnlisting).toMatchObject({
      unlistedBy: 'Desk Admin',
      reason: 'Published by mistake during setup',
      unlistedAt: expect.any(String),
    });
    expect(detail.removal).toBeNull();

    // The audit log names the trade and its losing outcome.
    const entry = (await admin().get('/admin/audit?action=TRADE_UNLISTED_FROM_PUBLIC_RECORD')).body.entries[0];
    expect(entry).toMatchObject({ targetId: trade.id });
    expect(entry.metadata).toMatchObject({ ref: trade.ref, status: 'CLOSED', outcome: 'LOSS' });

    const twice = await desk.post('/admin/public-record/unlist', { tradeId: trade.id, reason: 'Second attempt here' });
    expect(twice.status).toBe(409);
    expect(twice.body.error.code).toBe('ALREADY_UNLISTED');

    // And it goes back on the list.
    expect((await desk.post('/admin/public-record/relist', { tradeId: trade.id })).body).toEqual({ unlisted: false });
    const restored = (await gated.get('/public/performance')).body;
    expect(refs(restored)).toContain(trade.ref);
    expect(restored.unlisted).toBe(before.unlisted);
    expect((await admin().get(`/admin/trades/${trade.id}`)).body.publicUnlisting).toBeNull();
    expect((await admin().get('/admin/audit?action=TRADE_RELISTED_ON_PUBLIC_RECORD')).body.entries[0]).toMatchObject({
      targetId: trade.id,
    });
    expect((await desk.post('/admin/public-record/relist', { tradeId: trade.id })).status).toBe(409);
  });

  it('can leave out a trade before it finishes; it then never appears', async () => {
    const trade = await activeTrade();
    const gated = await openRecord();
    expect(
      (await admin().post('/admin/public-record/unlist', { tradeId: trade.id, reason: 'Not for the public list' }))
        .status,
    ).toBe(200);
    const before = (await gated.get('/public/performance')).body;
    expect(
      (
        await act(trade, 'CLOSE', {
          exitPrice: trade.targets[0].price,
          basis: 'HYPOTHETICAL_OUTCOME',
          reason: 'TARGET_ACHIEVED',
          confirm: true,
        })
      ).status,
    ).toBe(201);
    const after = (await gated.get('/public/performance')).body;
    expect(refs(after)).not.toContain(trade.ref);
    expect(after.unlisted).toBe(before.unlisted + 1);
    expect(after.counts.closed).toBe(before.counts.closed + 1);
    expect(after.results.wins).toBe(before.results.wins + 1);
  });

  it('needs an administrator, a reason and a live trade', async () => {
    const trade = await losingTrade();
    const sub = await newSubscriber(30);
    const body = { tradeId: trade.id, reason: 'Published by mistake' };
    expect((await new Client().post('/admin/public-record/unlist', body)).status).toBe(401);
    expect((await sub.client.post('/admin/public-record/unlist', body)).status).toBe(403);
    expect((await admin().post('/admin/public-record/unlist', { tradeId: trade.id, reason: 'no' })).status).toBe(422);
    expect((await admin().post('/admin/public-record/unlist', { tradeId: trade.id })).status).toBe(422);
    expect(
      (await admin().post('/admin/public-record/unlist', { tradeId: randomUUID(), reason: 'Does not exist' })).status,
    ).toBe(404);

    // Trial trades are never on the public record, so there is nothing to take off.
    const trial = await publish({ publishMode: 'TRIAL' });
    const refused = await admin().post('/admin/public-record/unlist', { tradeId: trial.id, reason: 'Trial trade' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('NOT_ON_PUBLIC_RECORD');
    expect((await admin().get(`/admin/trades/${trade.id}`)).body.publicUnlisting).toBeNull();
  });
});
