import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';
import type { Env } from './config/config.schema';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  /**
   * The second type argument marks the config as "always defined", which is
   * true because validateEnv throws otherwise. Without it, `get` returns
   * `T | undefined` and every call site needs a `!` it has not earned.
   */
  const config = app.get(ConfigService<Env, true>);
  const port = config.get('GATEWAY_PORT', { infer: true });

  /**
   * '0.0.0.0' rather than the default: inside a container, bound to localhost
   * the process accepts nothing from outside itself and the Docker healthcheck
   * fails with a connection refused that reads like a crash.
   */
  await app.listen(port, '0.0.0.0');
}

void bootstrap();
