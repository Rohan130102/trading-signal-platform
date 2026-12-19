import { Controller, HttpCode, Post } from '@nestjs/common';
import { relistPublicTradeSchema, unlistPublicTradeSchema } from '@signaldesk/domain';
import type { z } from 'zod';
import { AdminOnly, Auth, type AuthContext, MasterOnly, RequestId, Summary, ZBody } from '../common/http.js';
import { PublicListingService } from './public-listing.service.js';

@Controller('admin/public-record')
@AdminOnly()
@MasterOnly()
export class PublicListingController {
  constructor(private readonly listing: PublicListingService) {}

  @Post('unlist')
  @HttpCode(200)
  @Summary(
    'Take a trade off the public About Us page: it is no longer listed there or counted in any figure. Reason ' +
      'required. Subscribers still see it. Master Admin only.',
  )
  unlist(
    @Auth() auth: AuthContext,
    @RequestId() requestId: string,
    @ZBody(unlistPublicTradeSchema) body: z.infer<typeof unlistPublicTradeSchema>,
  ) {
    return this.listing.unlist(body.tradeId, body.reason, { id: auth.user.id, requestId });
  }

  @Post('relist')
  @HttpCode(200)
  @Summary('Put a trade back on the public About Us page, listed and counted. Master Admin only.')
  relist(
    @Auth() auth: AuthContext,
    @RequestId() requestId: string,
    @ZBody(relistPublicTradeSchema) body: z.infer<typeof relistPublicTradeSchema>,
  ) {
    return this.listing.relist(body.tradeId, { id: auth.user.id, requestId });
  }
}
