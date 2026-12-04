import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnv } from './config.schema';

/**
 * Wraps Nest's ConfigModule with our validation.
 *
 * It exists as its own module rather than being inlined into AppModule so the
 * four options below have somewhere to be explained — each one is load-bearing
 * and none of them is obvious.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
      envFilePath: ['.env', '../../.env'],
      ignoreEnvFile: process.env.NODE_ENV === 'production',
      cache: true,
    }),
  ],
})
export class AppConfigModule {}
