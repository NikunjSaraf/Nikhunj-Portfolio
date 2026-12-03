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
      /**
       * Available everywhere without each module importing ConfigModule.
       * Normally global state is a smell; configuration is the exception,
       * because it is read-only and fixed before the first request.
       */
      isGlobal: true,

      /** Throws on bad config, and returns the COERCED values on success. */
      validate: validateEnv,

      /**
       * .env lives at the repository root, not beside this app, and
       * `npm run -w @portfolio/gateway` sets cwd to apps/gateway. Both paths
       * are listed so the app starts whether you run it from the workspace
       * directory or from the root.
       */
      envFilePath: ['.env', '../../.env'],

      /**
       * In production there is no .env file — compose injects the environment
       * directly (see compose.yaml). Reading a file that will not exist is
       * harmless, but being explicit documents where production config comes
       * from, which is the question someone will actually have.
       */
      ignoreEnvFile: process.env.NODE_ENV === 'production',

      /** Config cannot change at runtime, so there is nothing to re-read. */
      cache: true,
    }),
  ],
})
export class AppConfigModule {}
