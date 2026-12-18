import type { PrismaService } from '../db/prisma.service.js';

/**
 * The highest broadcast sequence, which a page hands to the client as the point its live connection resumes
 * from. It must be read before the page's own rows. Events are numbered under a lock, so they commit in
 * order: anything missing from rows read afterwards is then newer than this head, and the live connection
 * delivers it. Read the other way round, a signal committed in between is counted in the head yet missing
 * from the page, and the subscriber never sees it.
 */
export async function broadcastHead(prisma: PrismaService): Promise<number> {
  const head = await prisma.signalEvent.aggregate({ where: { broadcast: true }, _max: { seq: true } });
  return Number(head._max.seq ?? 0);
}
