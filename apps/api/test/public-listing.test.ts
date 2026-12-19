import { randomUUID } from 'node:crypto';
import { generate } from 'otplib';
import { describe, expect, it, onTestFinished } from 'vitest';
import {
  act,
  activeTrade,
  admin,
  Client,
  ctx,
  newSubscriber,
  nextEntry,
  PASSWORD,
  publish,
  uniqueId,
} from './helpers.js';

/* Taking a trade off the public About Us page, and putting it back. Only the Master Admin can, and the page counts
 * exactly what it lists: a trade taken off leaves every figure, and the audit log keeps its outcome. */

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
  it('lists every finished trade by itself; the Master Admin can take one off, and it leaves every figure', async () => {
    const sub = await newSubscriber(30);
    const trade = await losingTrade();
    const gated = await openRecord();
    const desk = await ordinaryAdmin();

    const before = (await gated.get('/public/performance')).body;
    expect(refs(before)).toContain(trade.ref);
    const symbolBefore = (await gated.get(`/public/performance?symbol=${encodeURIComponent(trade.symbol)}`)).body;
    expect(symbolBefore.running.map((p: { ref: string }) => p.ref)).toContain(trade.ref);
    const internalBefore = (await admin().get('/admin/performance')).body;

    // Other administrators cannot: it changes the public figures.
    const refused = await desk.post('/admin/public-record/unlist', { tradeId: trade.id, reason: 'Not on the page' });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('FORBIDDEN');

    const off = await admin().post('/admin/public-record/unlist', {
      tradeId: trade.id,
      reason: 'Published by mistake during setup',
    });
    expect(off.status).toBe(200);
    expect(off.body).toEqual({ unlisted: true });

    // Neither listed nor counted: the page counts exactly what it lists.
    const after = (await gated.get('/public/performance')).body;
    expect(refs(after)).not.toContain(trade.ref);
    expect(after).not.toHaveProperty('unlisted');
    expect(after.counts.total).toBe(before.counts.total - 1);
    expect(after.results.losses).toBe(before.results.losses - 1);
    const symbolAfter = (await gated.get(`/public/performance?symbol=${encodeURIComponent(trade.symbol)}`)).body;
    expect(symbolAfter.running).toHaveLength(symbolBefore.running.length - 1);
    expect(symbolAfter.running.map((p: { ref: string }) => p.ref)).not.toContain(trade.ref);
    // Administrators' figures are the same figures.
    const internalAfter = (await admin().get('/admin/performance')).body;
    expect(internalAfter.counts.total).toBe(internalBefore.counts.total - 1);

    // Subscribers still see it, and so do administrators, marked.
    expect((await sub.client.get(`/trades/${trade.id}`)).status).toBe(200);
    const detail = (await desk.get(`/admin/trades/${trade.id}`)).body;
    expect(detail.publicUnlisting).toMatchObject({
      unlistedBy: 'Root Admin',
      reason: 'Published by mistake during setup',
      unlistedAt: expect.any(String),
    });
    expect(detail.removal).toBeNull();

    // The audit log names the trade and its losing outcome, for the Master Admin.
    const entry = (await admin().get('/admin/audit?action=TRADE_UNLISTED_FROM_PUBLIC_RECORD')).body.entries[0];
    expect(entry).toMatchObject({ targetId: trade.id });
    expect(entry.metadata).toMatchObject({ ref: trade.ref, status: 'CLOSED', outcome: 'LOSS' });

    const twice = await admin().post('/admin/public-record/unlist', { tradeId: trade.id, reason: 'Second attempt' });
    expect(twice.status).toBe(409);
    expect(twice.body.error.code).toBe('ALREADY_UNLISTED');

    // And it goes back on the page, counted again.
    expect((await desk.post('/admin/public-record/relist', { tradeId: trade.id })).status).toBe(403);
    expect((await admin().post('/admin/public-record/relist', { tradeId: trade.id })).body).toEqual({
      unlisted: false,
    });
    const restored = (await gated.get('/public/performance')).body;
    expect(refs(restored)).toContain(trade.ref);
    expect(restored.counts).toEqual(before.counts);
    expect(restored.results).toEqual(before.results);
    expect((await admin().get(`/admin/trades/${trade.id}`)).body.publicUnlisting).toBeNull();
    expect((await admin().get('/admin/audit?action=TRADE_RELISTED_ON_PUBLIC_RECORD')).body.entries[0]).toMatchObject({
      targetId: trade.id,
    });
    expect((await admin().post('/admin/public-record/relist', { tradeId: trade.id })).status).toBe(409);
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
    // Its close changes no figure either.
    expect(after.counts.closed).toBe(before.counts.closed);
    expect(after.results.wins).toBe(before.results.wins);
    await admin().post('/admin/public-record/relist', { tradeId: trade.id });
  });

  it('needs the Master Admin, a reason and a live trade', async () => {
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

interface Group {
  key: string | null;
  signals: number;
  wins: number;
  losses: number;
  breakevens: number;
  measured: number;
}
interface Bucket {
  start: string;
  wins: number;
  losses: number;
  breakevens: number;
}

describe('charts and filters on the public About Us page', () => {
  it('splits the same figures by week or month, direction, type and instrument, and filters by direction', async () => {
    const entry = nextEntry();
    const sell = await activeTrade({
      entry,
      direction: 'SELL',
      tradeType: 'SWING',
      targets: [String(entry - 150)],
      stopLoss: String(entry + 180),
    });
    const closed = await act(sell, 'CLOSE', {
      exitPrice: String(entry - 150),
      basis: 'HYPOTHETICAL_OUTCOME',
      reason: 'TARGET_ACHIEVED',
      confirm: true,
    });
    expect(closed.status).toBe(201);
    const loss = await losingTrade();
    const gated = await openRecord();

    const all = (await gated.get('/public/performance')).body;
    // The timeline adds up to exactly the results.
    const sum = (k: keyof Omit<Bucket, 'start'>) => (all.timeline.buckets as Bucket[]).reduce((a, b) => a + b[k], 0);
    expect(['WEEK', 'MONTH']).toContain(all.timeline.granularity);
    expect([sum('wins'), sum('losses'), sum('breakevens')]).toEqual([
      all.results.wins,
      all.results.losses,
      all.results.breakevens,
    ]);
    // Every signal is in exactly one direction and one type group, counted the same way as the whole record.
    for (const groups of [all.byDirection, all.byTradeType] as Group[][]) {
      expect(groups.reduce((a, g) => a + g.signals, 0)).toBe(all.counts.total);
      expect(groups.reduce((a, g) => a + g.wins, 0)).toBe(all.results.wins);
      expect(groups.reduce((a, g) => a + g.losses, 0)).toBe(all.results.losses);
    }
    expect((all.byDirection as Group[]).map((g) => g.key)).toEqual(['BUY', 'SELL']);
    expect((all.byTradeType as Group[]).some((g) => g.key === 'SWING')).toBe(true);

    // One running total per instrument, the same as the single-instrument chart.
    const symbol = await gated.get(`/public/performance?symbol=${encodeURIComponent(loss.symbol)}`);
    const line = (all.runningByInstrument as { symbol: string; points: { ref: string; total: string }[] }[]).find(
      (r) => r.symbol === loss.symbol,
    );
    expect(line?.points).toEqual(symbol.body.running);
    expect(line?.points.map((p) => p.ref)).toContain(loss.ref);

    // A trade taken off the page leaves every chart too, and the charts still add up.
    expect(
      (await admin().post('/admin/public-record/unlist', { tradeId: loss.id, reason: 'Testing the charts' })).status,
    ).toBe(200);
    const unlisted = (await gated.get('/public/performance')).body;
    const after = (unlisted.runningByInstrument as { symbol: string; points: { ref: string; total: string }[] }[]).find(
      (r) => r.symbol === loss.symbol,
    );
    expect(after?.points ?? []).toHaveLength((line?.points.length ?? 0) - 1);
    expect((after?.points ?? []).map((p) => p.ref)).not.toContain(loss.ref);
    expect(unlisted.results.losses).toBe(all.results.losses - 1);
    const sumAfter = (k: keyof Omit<Bucket, 'start'>) =>
      (unlisted.timeline.buckets as Bucket[]).reduce((a, b) => a + b[k], 0);
    expect(sumAfter('losses')).toBe(unlisted.results.losses);
    expect((unlisted.byDirection as Group[]).reduce((a, g) => a + g.losses, 0)).toBe(unlisted.results.losses);
    await admin().post('/admin/public-record/relist', { tradeId: loss.id });

    // The direction filter narrows every figure to that direction's signals.
    const sells = (await gated.get('/public/performance?direction=SELL')).body;
    const sellGroup = (all.byDirection as Group[]).find((g) => g.key === 'SELL');
    expect(sells.counts.total).toBe(sellGroup?.signals);
    expect(sells.results.wins).toBe(sellGroup?.wins);
    expect((sells.records as { direction: string }[]).every((r) => r.direction === 'SELL')).toBe(true);
    expect(refs(sells)).toContain(sell.ref);
    expect(refs(sells)).not.toContain(loss.ref);
    expect((sells.byDirection as Group[]).map((g) => g.key)).toEqual(['SELL']);
    expect((await gated.get('/public/performance?direction=SIDEWAYS')).status).toBe(422);
  });
});
