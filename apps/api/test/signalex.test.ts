import { randomUUID } from 'node:crypto';
import http from 'node:http';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  act,
  activeTrade,
  admin,
  Client,
  ctx,
  headSeq,
  LiveClient,
  newSubscriber,
  publish,
  signalBody,
  waitUntil,
  withDb,
} from './helpers.js';

/** A chart-like image with fine text-sized detail, as an admin would attach. */
async function chartPng(width = 1200, height = 800): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="#101418"/>
    <polyline points="0,600 200,500 400,560 600,300 800,350 1000,200 1200,240" stroke="#3fcf8e" stroke-width="4" fill="none"/>
    <text x="40" y="60" font-size="28" fill="#ffffff" font-family="sans-serif">XAU/USD 15m</text>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function upload(
  client: Client,
  tradeId: string,
  body: Buffer,
  { id = randomUUID(), caption, type = 'image/png' }: { id?: string; caption?: string; type?: string } = {},
) {
  const res = await fetch(`${ctx().api}/admin/trades/${tradeId}/attachments/${id}`, {
    method: 'PUT',
    headers: {
      origin: ctx().origin,
      'content-type': type,
      ...(client.cookie ? { cookie: client.cookie } : {}),
      ...(caption !== undefined ? { 'x-attachment-caption': encodeURIComponent(caption) } : {}),
    },
    body: new Uint8Array(body),
  });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Keep the text.
  }
  return { status: res.status, body: parsed, id };
}

async function fetchImage(client: Client, path: string) {
  const res = await fetch(`${ctx().api}${path}`, { headers: client.cookie ? { cookie: client.cookie } : {} });
  return { status: res.status, type: res.headers.get('content-type'), bytes: Buffer.from(await res.arrayBuffer()) };
}

describe('trade types', () => {
  it('are stored, shown first in the alert, and filter what members see', async () => {
    const member = await newSubscriber(30);
    const scalp = await publish({ tradeType: 'SCALPING' });
    const swing = await publish({ tradeType: 'SWING' });
    expect(scalp.tradeType).toBe('SCALPING');
    expect(scalp.events[0].title).toBe('SCALPING · BUY XAU/USD');
    expect(swing.events[0].title).toBe('SWING · BUY XAU/USD');

    const cards = (await member.client.get('/signals?status=ALL&tradeType=SCALPING&limit=50')).body.cards as {
      id: string;
      tradeType: string;
    }[];
    const ids = cards.map((c) => c.id);
    expect(ids).toContain(scalp.id);
    expect(ids).not.toContain(swing.id);
    expect(cards.every((c) => c.tradeType === 'SCALPING')).toBe(true);

    const active = (await member.client.get('/trades/active')).body.trades as { id: string; tradeType: string }[];
    expect(active.find((t) => t.id === swing.id)?.tradeType).toBe('SWING');
  });

  it('refuses a type that does not exist', async () => {
    const res = await admin().post('/admin/signals', await signalBody({ tradeType: 'POSITIONAL' }));
    expect(res.status).toBe(422);
  });

  it('can be corrected afterwards, with the change on record', async () => {
    const trade = await activeTrade({ tradeType: 'INTRADAY' });
    const res = await act(trade, 'CORRECT', { tradeType: 'SWING', reason: 'Held overnight by design' });
    expect(res.status).toBe(201);
    expect(res.body.trade.tradeType).toBe('SWING');
    const correction = res.body.trade.events.at(-1);
    expect(correction.type).toBe('CORRECTION');
    expect(correction.payload.changes).toContainEqual({ field: 'Trade type', from: 'Intraday', to: 'Swing' });
    // The original alert stays as it was sent.
    expect(res.body.trade.events[0].title).toBe('INTRADAY · BUY XAU/USD');
    const audit = await withDb((db) =>
      db.query(
        "SELECT metadata FROM audit_logs WHERE target_id = $1 AND action = 'TRADE_CORRECT' ORDER BY created_at DESC LIMIT 1",
        [trade.id],
      ),
    );
    expect(audit.rows[0]?.metadata).toMatchObject({ tradeTypeFrom: 'INTRADAY', tradeTypeTo: 'SWING' });
  });

  it('leaves trades published before types existed unclassified', async () => {
    const trade = await publish();
    await withDb((db) => db.query('UPDATE trades SET trade_type = NULL WHERE id = $1', [trade.id]));
    const detail = (await admin().get(`/admin/trades/${trade.id}`)).body;
    expect(detail.tradeType).toBeNull();
    const listed = (await admin().get('/admin/trades?tradeType=INTRADAY&pageSize=100')).body.trades as {
      id: string;
    }[];
    expect(listed.map((t) => t.id)).not.toContain(trade.id);
  });
});

describe('stop-loss updates and trailing instructions', () => {
  it('a new stop keeps the original, and reads as old → new', async () => {
    const trade = await activeTrade();
    const res = await act(trade, 'MOVE_STOP', { price: String(Number(trade.stopLoss) + 40) });
    expect(res.status).toBe(201);
    const after = res.body.trade;
    expect(after.originalStopLoss).toBe(trade.stopLoss);
    expect(after.stopLoss).toBe(String(Number(trade.stopLoss) + 40));
    expect(after.stopUpdatedAt).not.toBeNull();
    expect(after.events.at(-1).body).toMatch(/SL: \$[\d,.]+ → \$[\d,.]+/);
  });

  it('moving to entry when the stop is already past it needs confirming', async () => {
    const trade = await activeTrade();
    const beyond = (await act(trade, 'MOVE_STOP', { price: String(Number(trade.entryLow) + 30) })).body.trade;
    const refused = await act(beyond, 'MOVE_STOP_BREAKEVEN');
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('WIDENS_RISK');
    const confirmed = await act(beyond, 'MOVE_STOP_BREAKEVEN', { allowWiden: true });
    expect(confirmed.status).toBe(201);
    expect(confirmed.body.trade.stopLoss).toBe(trade.entryLow);
  });

  it('a trailing instruction changes no level, is sent once however often it is retried, and shows on the trade', async () => {
    const member = await newSubscriber(30);
    const trade = await activeTrade();
    const key = randomUUID();
    const body = {
      action: 'TRAIL_INSTRUCTION',
      expectedVersion: trade.version,
      idempotencyKey: key,
      message: 'Trail the stop-loss below the recent swing low.',
      preset: 'TRAIL_BELOW_SWING',
    };
    const [first, second] = await Promise.all([
      admin().post(`/admin/trades/${trade.id}/events`, body),
      admin().post(`/admin/trades/${trade.id}/events`, body),
    ]);
    const statuses = [first.status, second.status];
    expect(statuses.every((s) => s === 200 || s === 201)).toBe(true);
    const detail = (await admin().get(`/admin/trades/${trade.id}`)).body;
    expect(detail.events.filter((e: { type: string }) => e.type === 'TRAIL_INSTRUCTION')).toHaveLength(1);
    expect(detail.stopLoss).toBe(trade.stopLoss);
    expect(detail.version).toBe(trade.version + 1);
    const seen = (await member.client.get(`/trades/${trade.id}`)).body;
    expect(seen.latestInstruction).toMatchObject({ message: body.message, urgent: false });
    const title = detail.events.at(-1).title as string;
    expect(title).toBe('INTRADAY · Trailing Instruction');
  });

  it('a trailing instruction needs an open position', async () => {
    const trade = await publish();
    const res = await act(trade, 'TRAIL_INSTRUCTION', { message: 'Trail closely.' });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });
});

describe('activation, live', () => {
  it('reaches a connected member as the same trade, in order, quickly', async () => {
    const member = await newSubscriber(30);
    const live = await LiveClient.connect(member.client.cookie);
    live.hello(await headSeq(member.client));
    const samples: number[] = [];
    for (let i = 0; i < 5; i++) {
      const trade = await publish();
      await live.waitForEvent((e) => e.tradeId === trade.id && e.type === 'SIGNAL_PUBLISHED');
      const started = performance.now();
      const res = await act(trade, 'ACTIVATE');
      expect(res.status).toBe(201);
      const event = await live.waitForEvent((e) => e.tradeId === trade.id && e.type === 'ENTRY_ACTIVATED');
      samples.push(performance.now() - started);
      const raw = event as unknown as { tradeVersion: number; payload: { after: { status: string } } };
      expect(raw.tradeVersion).toBe(2);
      expect(raw.payload.after.status).toBe('ACTIVE');
      // The same trade, not a replacement: one id from publication to activation.
      expect(res.body.trade.id).toBe(trade.id);
    }
    live.close();
    samples.sort((a, b) => a - b);
    const median = samples[Math.floor(samples.length / 2)] as number;
    const worst = samples.at(-1) as number;
    console.info(
      `activation → live event, ms: median ${median.toFixed(0)}, worst ${worst.toFixed(0)} (n=${samples.length})`,
    );
    expect(worst).toBeLessThan(1500);
  });

  it('activation and cancellation racing on one version: exactly one wins', async () => {
    const trade = await publish();
    const [activate, cancel] = await Promise.all([
      act(trade, 'ACTIVATE'),
      act(trade, 'CANCEL', { reason: 'Setup invalidated' }),
    ]);
    const wins = [activate, cancel].filter((r) => r.status === 201);
    expect(wins).toHaveLength(1);
    const detail = (await admin().get(`/admin/trades/${trade.id}`)).body;
    expect(detail.version).toBe(2);
    expect(detail.events).toHaveLength(2);
    expect(['ACTIVE', 'CANCELLED']).toContain(detail.status);
  });
});

describe('screenshots on trades', () => {
  it('attach after publishing, once per id, and reach members who may see the trade', async () => {
    const member = await newSubscriber(30);
    const trade = await activeTrade();
    const png = await chartPng();
    const first = await upload(admin(), trade.id, png, { caption: 'Breakout on the 15-minute chart — ₹ levels' });
    expect(first.status).toBe(200);
    expect(first.body.replayed).toBe(false);
    expect(first.body.attachment).toMatchObject({
      caption: 'Breakout on the 15-minute chart — ₹ levels',
      width: 1200,
      height: 800,
    });
    const again = await upload(admin(), trade.id, png, { id: first.id });
    expect(again.body).toMatchObject({ replayed: true, attachment: { id: first.id } });

    const seen = (await member.client.get(`/trades/${trade.id}`)).body;
    expect(seen.attachments).toHaveLength(1);
    expect(seen.attachmentCount).toBe(1);
    const thumb = await fetchImage(member.client, seen.attachments[0].thumbUrl);
    expect(thumb.status).toBe(200);
    expect(thumb.type).toBe('image/jpeg');
    expect((await sharp(thumb.bytes).metadata()).width).toBeLessThanOrEqual(480);
    const full = await fetchImage(member.client, seen.attachments[0].url);
    expect(full.status).toBe(200);
    expect((await sharp(full.bytes).metadata()).width).toBe(1200);
    // Rows hold no image data; only the dedicated table does.
    const row = await withDb((db) => db.query('SELECT * FROM trades WHERE id = $1', [trade.id]));
    expect(JSON.stringify(row.rows[0])).not.toMatch(/base64|iVBORw0/);
  });

  it('removes location and camera data from photos', async () => {
    const trade = await activeTrade();
    const photo = await sharp(await chartPng(800, 600))
      .jpeg()
      .withExif({ IFD0: { Make: 'TestCam', Model: 'X1' }, IFD3: { GPSLatitudeRef: 'N' } })
      .toBuffer();
    expect((await sharp(photo).metadata()).exif).toBeDefined();
    const res = await upload(admin(), trade.id, photo, { type: 'image/jpeg' });
    expect(res.status).toBe(200);
    const stored = await fetchImage(admin(), res.body.attachment.url);
    expect((await sharp(stored.bytes).metadata()).exif).toBeUndefined();
  });

  it('refuses what is not an image, by content rather than by name', async () => {
    const trade = await activeTrade();
    const fake = Buffer.concat([Buffer.from('<html><script>alert(1)</script></html>')]);
    const res = await upload(admin(), trade.id, fake, { type: 'image/png' });
    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe('UNSUPPORTED_IMAGE');
    const truncated = (await chartPng()).subarray(0, 200);
    expect((await upload(admin(), trade.id, truncated)).status).toBe(415);
  });

  it('refuses a file over the size limit before reading it', async () => {
    const trade = await activeTrade();
    const url = new URL(`${ctx().api}/admin/trades/${trade.id}/attachments/${randomUUID()}`);
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        url,
        {
          method: 'PUT',
          headers: {
            origin: ctx().origin,
            cookie: admin().cookie ?? '',
            'content-type': 'image/png',
            'content-length': String(64 * 1024 * 1024),
          },
        },
        (res) => {
          resolve(res.statusCode ?? 0);
          res.resume();
          req.destroy();
        },
      );
      req.on('error', (error) => (error.message.includes('socket hang up') ? undefined : reject(error)));
      req.write(Buffer.alloc(1024));
    });
    expect(status).toBe(413);
  });

  it('keeps to the limit per trade, even when uploads arrive together', async () => {
    const trade = await activeTrade();
    const png = await chartPng(320, 200);
    const limits = (await admin().get('/admin/attachments/limits')).body;
    const results = await Promise.all(
      Array.from({ length: limits.maxCount + 2 }, () => upload(admin(), trade.id, png)),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(limits.maxCount);
    const refused = results.filter((r) => r.status !== 200);
    expect(refused.every((r) => r.status === 409 && r.body.error.code === 'TOO_MANY_ATTACHMENTS')).toBe(true);
  });

  it('only administrators add them; members who may not see the trade cannot open them', async () => {
    const trade = await activeTrade();
    const done = await upload(admin(), trade.id, await chartPng(320, 200));
    const member = await newSubscriber(30);
    expect((await upload(member.client, trade.id, await chartPng(320, 200))).status).toBe(403);
    // Joined after the trade was published: the trade, and so its screenshots, are not theirs to see.
    expect((await fetchImage(member.client, done.body.attachment.url)).status).toBe(404);
    // Not signed in.
    expect((await fetchImage(new Client(), done.body.attachment.url)).status).toBe(401);
  });

  it('a member whose subscription ended cannot open them', async () => {
    const member = await newSubscriber(30);
    const trade = await activeTrade();
    const done = await upload(admin(), trade.id, await chartPng(320, 200));
    expect((await fetchImage(member.client, done.body.attachment.url)).status).toBe(200);
    await admin().post(`/admin/subscribers/${member.id}/adjust`, {
      expiresAt: new Date(Date.now() - 1000).toISOString(),
      activationDate: '2026-01-01',
      note: 'ended for the test',
      idempotencyKey: randomUUID(),
    });
    expect((await fetchImage(member.client, done.body.attachment.url)).status).toBe(403);
  });

  it('captions can change; removal deletes the image and keeps the record', async () => {
    const trade = await activeTrade();
    const done = await upload(admin(), trade.id, await chartPng(320, 200));
    const path = `/admin/trades/${trade.id}/attachments/${done.id}`;
    const long = await admin().req('PATCH', path, { caption: 'x'.repeat(201) });
    expect(long.status).toBe(422);
    const captioned = await admin().req('PATCH', path, { caption: 'Retest of the breakout' });
    expect(captioned.body.attachment.caption).toBe('Retest of the breakout');
    expect((await admin().req('DELETE', path)).status).toBe(200);
    expect((await admin().req('DELETE', path)).status).toBe(200);
    expect((await fetchImage(admin(), done.body.attachment.url)).status).toBe(404);
    const stored = await withDb((db) =>
      db.query('SELECT image IS NULL AS gone, removed_at IS NOT NULL AS removed FROM trade_attachments WHERE id = $1', [
        done.id,
      ]),
    );
    expect(stored.rows[0]).toEqual({ gone: true, removed: true });
    const audit = await withDb((db) =>
      db.query("SELECT action FROM audit_logs WHERE target_id = $1 AND action LIKE 'TRADE_ATTACHMENT_%'", [trade.id]),
    );
    expect(audit.rows.map((r) => r.action).sort()).toEqual([
      'TRADE_ATTACHMENT_ADDED',
      'TRADE_ATTACHMENT_CAPTIONED',
      'TRADE_ATTACHMENT_REMOVED',
    ]);
    expect((await admin().get(`/admin/trades/${trade.id}`)).body.attachments).toHaveLength(0);
  });

  it('tells open apps to reload that trade', async () => {
    const member = await newSubscriber(30);
    const trade = await activeTrade();
    const live = await LiveClient.connect(member.client.cookie);
    live.hello(await headSeq(member.client));
    await upload(admin(), trade.id, await chartPng(320, 200));
    await waitUntil(
      () => live.messages.find((m) => m.type === 'refresh' && m.reason === `TRADE_ATTACHMENTS:${trade.id}`),
      5000,
      'refresh',
    );
    live.close();
  });
});

describe('private feedback', () => {
  const feedback = (overrides: Record<string, unknown> = {}) => ({
    category: 'FEATURE_REQUEST',
    rating: 4,
    message: 'A weekly summary of closed trades would help.',
    idempotencyKey: randomUUID(),
    platform: 'web',
    ...overrides,
  });

  it('is sent once however often it is retried, and reaches the desk with who sent it', async () => {
    const member = await newSubscriber(30);
    const body = feedback();
    const [a, b] = await Promise.all([
      member.client.post('/me/feedback', body),
      member.client.post('/me/feedback', body),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.id).toBe(b.body.id);
    const inbox = (await admin().get(`/admin/feedback?q=${encodeURIComponent(member.loginId)}`)).body;
    expect(inbox.items).toHaveLength(1);
    expect(inbox.items[0]).toMatchObject({
      category: 'FEATURE_REQUEST',
      rating: 4,
      status: 'NEW',
      member: { loginId: member.loginId },
    });
    expect(inbox.newCount).toBeGreaterThan(0);
    expect((await admin().get('/admin/inbox')).body.newFeedback).toBe(inbox.newCount);
    const mine = (await member.client.get('/me/feedback')).body.items;
    expect(mine[0]).toMatchObject({ id: a.body.id, status: 'NEW' });
  });

  it('checks what is sent', async () => {
    const member = await newSubscriber(30);
    expect((await member.client.post('/me/feedback', feedback({ message: 'hi' }))).status).toBe(422);
    expect((await member.client.post('/me/feedback', feedback({ rating: 6 }))).status).toBe(422);
    expect((await member.client.post('/me/feedback', feedback({ category: 'PRAISE' }))).status).toBe(422);
    expect((await member.client.post('/me/feedback', feedback({ rating: null }))).status).toBe(200);
  });

  it('moves through new, reviewed and resolved, can be reopened, and every change is on record', async () => {
    const member = await newSubscriber(30);
    const sent = (await member.client.post('/me/feedback', feedback({ category: 'BUG' }))).body;
    for (const status of ['REVIEWED', 'RESOLVED', 'NEW']) {
      const res = await admin().req('PUT', `/admin/feedback/${sent.id}/status`, { status });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe(status);
    }
    const audit = await withDb((db) =>
      db.query(
        "SELECT metadata FROM audit_logs WHERE target_id = $1 AND action = 'FEEDBACK_STATUS' ORDER BY created_at",
        [sent.id],
      ),
    );
    expect(audit.rows.map((r) => r.metadata.to)).toEqual(['REVIEWED', 'RESOLVED', 'NEW']);
    const filtered = (await admin().get(`/admin/feedback?category=BUG&status=NEW&q=${member.loginId}`)).body.items;
    expect(filtered.map((f: { id: string }) => f.id)).toEqual([sent.id]);
  });

  it('a screenshot is added by its author only, and only administrators can open it', async () => {
    const member = await newSubscriber(30);
    const other = await newSubscriber(30);
    const sent = (await member.client.post('/me/feedback', feedback({ category: 'DESIGN' }))).body;
    const png = await chartPng(640, 400);
    const put = (client: Client) =>
      fetch(`${ctx().api}/me/feedback/${sent.id}/screenshot`, {
        method: 'PUT',
        headers: { origin: ctx().origin, 'content-type': 'image/png', cookie: client.cookie ?? '' },
        body: new Uint8Array(png),
      });
    expect((await put(other.client)).status).toBe(404);
    expect((await put(member.client)).status).toBe(200);
    const row = (await admin().get(`/admin/feedback?q=${member.loginId}`)).body.items[0];
    expect(row.screenshot).not.toBeNull();
    expect((await fetchImage(admin(), row.screenshot.thumbUrl)).status).toBe(200);
    expect((await fetchImage(member.client, row.screenshot.url)).status).toBe(403);
  });

  it('is for members: administrators do not appear as senders, and members cannot read the inbox', async () => {
    const member = await newSubscriber(30);
    const asAdmin = await admin().post('/me/feedback', feedback());
    expect(asAdmin.status).toBe(403);
    expect(asAdmin.body.error.code).toBe('MEMBERS_ONLY');
    expect((await member.client.get('/admin/feedback')).status).toBe(403);
  });

  it('is limited per day', async () => {
    const member = await newSubscriber(30);
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await member.client.post('/me/feedback', feedback())).status);
    expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  it('can still be sent after a subscription ends', async () => {
    const member = await newSubscriber(30);
    await admin().post(`/admin/subscribers/${member.id}/adjust`, {
      expiresAt: new Date(Date.now() - 1000).toISOString(),
      activationDate: '2026-01-01',
      note: 'ended for the test',
      idempotencyKey: randomUUID(),
    });
    expect((await member.client.post('/me/feedback', feedback({ category: 'GENERAL' }))).status).toBe(200);
  });
});
