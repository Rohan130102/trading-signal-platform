import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req, Res } from '@nestjs/common';
import { feedbackListQuery, feedbackStatusSchema, submitFeedbackSchema } from '@signaldesk/domain';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { readUpload } from '../attachments/image.js';
import { AdminOnly, Auth, type AuthContext, forbidden, RequestId, Summary, ZBody, ZQuery } from '../common/http.js';
import { FeedbackService } from './feedback.service.js';

/** Members' own feedback. Open to any signed-in member, including one whose subscription has ended. */
@Controller('me/feedback')
export class FeedbackController {
  constructor(private readonly feedback: FeedbackService) {}

  private member(auth: AuthContext): string {
    // Administrators do not send feedback here, so no administrator's identity ever appears in the inbox.
    if (auth.user.role !== 'SUBSCRIBER') throw forbidden('MEMBERS_ONLY', 'Feedback is sent from a member account.');
    return auth.user.id;
  }

  @Post()
  @HttpCode(200)
  @Summary('Send private feedback to the desk. Only administrators can read it.')
  submit(@Auth() auth: AuthContext, @ZBody(submitFeedbackSchema) body: z.output<typeof submitFeedbackSchema>) {
    return this.feedback.submit(this.member(auth), body);
  }

  @Put(':id/screenshot')
  @Summary('Add the optional screenshot to feedback just sent. The body is the image itself.')
  async screenshot(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const userId = this.member(auth);
    const body = await readUpload(req, this.feedback.screenshotLimit());
    return this.feedback.attachScreenshot(userId, id, body);
  }

  @Get()
  @Summary('Feedback you have sent recently, with where it stands')
  async mine(@Auth() auth: AuthContext) {
    return { items: await this.feedback.mine(this.member(auth)) };
  }
}

@Controller('admin/feedback')
@AdminOnly()
export class AdminFeedbackController {
  constructor(private readonly feedback: FeedbackService) {}

  @Get()
  @Summary('Member feedback, newest first, with filters and search')
  list(@ZQuery(feedbackListQuery) query: z.infer<typeof feedbackListQuery>) {
    return this.feedback.list(query);
  }

  @Put(':id/status')
  @Summary('Mark feedback as new (reopen), reviewed or resolved')
  status(
    @Auth() auth: AuthContext,
    @RequestId() requestId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @ZBody(feedbackStatusSchema) body: z.infer<typeof feedbackStatusSchema>,
  ) {
    return this.feedback.setStatus(id, body.status, { id: auth.user.id, requestId });
  }

  @Get(':id/screenshot')
  @Summary('The screenshot sent with a piece of feedback (?size=thumb for the small version)')
  async image(@Param('id', ParseUUIDPipe) id: string, @Query('size') size: string | undefined, @Res() res: Response) {
    const found = await this.feedback.screenshot(id, size === 'thumb' ? 'thumb' : 'full');
    res.setHeader('Content-Type', found.mimeType);
    res.setHeader('Content-Length', String(found.data.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(found.data);
  }
}
