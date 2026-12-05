import { Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Put, Query, Req, Res } from '@nestjs/common';
import { updateAttachmentSchema } from '@signaldesk/domain';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import {
  AdminOnly,
  AppError,
  Auth,
  type AuthContext,
  RequestId,
  RequireSignalAccess,
  Summary,
  ZBody,
} from '../common/http.js';
import { env } from '../config/env.js';
import { AttachmentsService } from './attachments.service.js';
import { readUpload } from './image.js';

/** Captions travel URI-encoded in a header, so the image itself can be the whole request body. */
function captionHeader(req: Request): string | null {
  const raw = req.headers['x-attachment-caption'];
  if (typeof raw !== 'string' || raw.length === 0) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new AppError(422, 'VALIDATION', 'The caption could not be read.');
  }
}

@Controller()
@RequireSignalAccess()
export class AttachmentsController {
  constructor(private readonly attachments: AttachmentsService) {}

  @Get('trades/:id/attachments/:attachmentId')
  @Summary('A screenshot on a trade (?size=thumb for the small version). Same visibility as the trade.')
  async image(
    @Auth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) tradeId: string,
    @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
    @Query('size') size: string | undefined,
    @Res() res: Response,
  ) {
    const found = await this.attachments.read(tradeId, attachmentId, size === 'thumb' ? 'thumb' : 'full', auth.user);
    res.setHeader('Content-Type', found.mimeType);
    res.setHeader('Content-Length', String(found.data.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    // Each id always names the same image, so a short private cache saves reloading thumbnails while scrolling.
    res.setHeader('Cache-Control', 'private, max-age=600');
    res.end(found.data);
  }
}

@Controller('admin')
@AdminOnly()
export class AdminAttachmentsController {
  constructor(private readonly attachments: AttachmentsService) {}

  @Get('attachments/limits')
  @Summary('How many screenshots a trade may have, and the largest file accepted')
  limits() {
    return this.attachments.limits();
  }

  @Put('trades/:id/attachments/:attachmentId')
  @Summary(
    'Attach a screenshot. The body is the image itself; the id is chosen by the app so a retry is safe. Optional caption in X-Attachment-Caption (URI-encoded).',
  )
  async upload(
    @Auth() auth: AuthContext,
    @RequestId() requestId: string,
    @Param('id', ParseUUIDPipe) tradeId: string,
    @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
    @Req() req: Request,
  ) {
    const caption = captionHeader(req);
    const body = await readUpload(req, env.ATTACHMENT_MAX_MB * 1024 * 1024);
    return this.attachments.upload(tradeId, attachmentId, body, caption, { id: auth.user.id, requestId });
  }

  @Patch('trades/:id/attachments/:attachmentId')
  @Summary('Change or clear a screenshot caption')
  async caption(
    @Auth() auth: AuthContext,
    @RequestId() requestId: string,
    @Param('id', ParseUUIDPipe) tradeId: string,
    @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
    @ZBody(updateAttachmentSchema) body: z.infer<typeof updateAttachmentSchema>,
  ) {
    return {
      attachment: await this.attachments.updateCaption(tradeId, attachmentId, body.caption, {
        id: auth.user.id,
        requestId,
      }),
    };
  }

  @Delete('trades/:id/attachments/:attachmentId')
  @HttpCode(200)
  @Summary('Take a screenshot off a trade. The image is deleted; the record of it stays in the audit log.')
  async remove(
    @Auth() auth: AuthContext,
    @RequestId() requestId: string,
    @Param('id', ParseUUIDPipe) tradeId: string,
    @Param('attachmentId', ParseUUIDPipe) attachmentId: string,
  ) {
    await this.attachments.remove(tradeId, attachmentId, { id: auth.user.id, requestId });
    return { ok: true };
  }
}
