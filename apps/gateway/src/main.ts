import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import process from 'process';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  await app.listen(process.env.GATEWAY_PORT ?? 3000);
}

bootstrap();
