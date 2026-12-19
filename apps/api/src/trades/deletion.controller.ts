import { Controller, HttpCode, Post } from '@nestjs/common';
import { deleteTradesSchema, restoreDeletedTradesSchema } from '@signaldesk/domain';
import type { z } from 'zod';
import { AdminOnly, Auth, type AuthContext, MasterOnly, RequestId, Summary, ZBody } from '../common/http.js';
import { TradeDeletionService } from './deletion.service.js';

@Controller('admin/trade-deletions')
@AdminOnly()
@MasterOnly()
export class TradeDeletionController {
  constructor(private readonly deletions: TradeDeletionService) {}

  @Post()
  @HttpCode(200)
  @Summary(
    'Delete finished trades: they disappear for subscribers, other administrators and the About Us page, and no ' +
      'figure counts them. All or nothing; reason and typed confirmation required. Kept in the database and ' +
      'restorable. Master Admin only.',
  )
  remove(
    @Auth() auth: AuthContext,
    @RequestId() requestId: string,
    @ZBody(deleteTradesSchema) body: z.infer<typeof deleteTradesSchema>,
  ) {
    return this.deletions.delete(body.tradeIds, body.expectedCount, body.reason, { id: auth.user.id, requestId });
  }

  @Post('restore')
  @HttpCode(200)
  @Summary('Bring deleted trades back, exactly as they were before. Master Admin only.')
  restore(
    @Auth() auth: AuthContext,
    @RequestId() requestId: string,
    @ZBody(restoreDeletedTradesSchema) body: z.infer<typeof restoreDeletedTradesSchema>,
  ) {
    return this.deletions.restore(body.tradeIds, { id: auth.user.id, requestId });
  }
}
