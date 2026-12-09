import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { AppConfigModule } from './config/config.module';
import { ChatModule } from './chat/chat.module';
import { HealthModule } from './health/health.module';
import { TelemetryModule } from './telemetry/telemetry.module';
import type { Env } from './config/config.schema';

@Module({
  imports: [
    AppConfigModule,

    /**
     * Rate limiting is CONFIGURED here and APPLIED per-route later.
     *
     * Registering ThrottlerGuard globally would also throttle /health, which
     * the Docker healthcheck polls every 15 seconds and the CD pipeline hits
     * on every deploy — a liveness probe that can be rate-limited will
     * eventually report a healthy service as dead.
     *
     * So the guard goes on the chat controller alone, when that exists.
     */
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        throttlers: [
          {
            name: 'chat',
            /**
             * ttl is MILLISECONDS. Our env var is named ...TTL_SECONDS and
             * holds 60, so passing it straight through would create a 60ms
             * window — which is not a rate limit, it is the absence of one,
             * announced by nothing.
             */
            ttl: config.get('RATE_LIMIT_TTL_SECONDS', { infer: true }) * 1000,
            limit: config.get('RATE_LIMIT_MAX_REQUESTS', { infer: true }),
          },
        ],
      }),
    }),

    HealthModule,
    ChatModule,
    TelemetryModule,
  ],
})
export class AppModule {}
