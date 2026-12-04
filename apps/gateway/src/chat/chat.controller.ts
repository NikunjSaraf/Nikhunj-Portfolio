import { Body, Controller, Post, Res, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Response } from 'express';
import { ChatRequestPipe } from './chat-request.pipe';
import { ChatService } from './chat.service';
import type { ChatRequestBody } from './chat.schema';

/**
 * POST /api/chat
 *
 * The guard is here rather than global: /health is polled by Docker every 15
 * seconds and by CI on every deploy, and a liveness probe that can be
 * rate-limited will eventually report a healthy service as dead. Chat is the
 * only route that costs money to serve.
 */
@Controller('chat')
@UseGuards(ThrottlerGuard)
export class ChatController {
  constructor(private readonly chat: ChatService) {}

  /**
   * @Res() rather than Nest's @Sse() decorator.
   *
   * @Sse() wraps an Observable<MessageEvent> and is the right tool for events
   * you GENERATE. This relays a stream whose frames already exist, and it
   * needs control over flushing, aborting and the exact bytes. Taking the
   * response means giving up Nest's response handling for this one route,
   * which is the correct trade here.
   */
  @Post()
  async ask(@Body(ChatRequestPipe) body: ChatRequestBody, @Res() res: Response): Promise<void> {
    await this.chat.relay(body, res);
  }
}
