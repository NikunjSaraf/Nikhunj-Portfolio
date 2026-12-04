import { Module } from '@nestjs/common';
import { CacheModule } from '../cache/cache.module';
import { AiClientService } from './ai-client.service';
import { ChatController } from './chat.controller';
import { ChatRequestPipe } from './chat-request.pipe';
import { ChatService } from './chat.service';

@Module({
  imports: [CacheModule],
  controllers: [ChatController],
  providers: [ChatService, AiClientService, ChatRequestPipe],
})
export class ChatModule {}
