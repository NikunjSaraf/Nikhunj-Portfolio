import { Module } from '@nestjs/common';
import { AnswerCacheService } from './answer-cache.service';

/**
 * Exported so ChatModule can inject it. A single shared instance is the point
 * — Nest providers are singletons by default, so every request sees the same
 * cache without any explicit wiring.
 */
@Module({
  providers: [AnswerCacheService],
  exports: [AnswerCacheService],
})
export class CacheModule {}
