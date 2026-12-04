import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import compression from 'compression';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import type { Env } from './config/config.schema';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  const config = app.get(ConfigService<Env, true>);

  // ---------------------------------------------------------------------
  // Trusted proxy
  //
  // Caddy terminates TLS and forwards to us, so req.ip is Caddy's address
  // unless Express is told to read the forwarded header. Caddy already sets
  // X-Real-IP (see infra/caddy/Caddyfile).
  //
  // Getting this wrong is the kind of bug that passes every local test:
  // without it EVERY visitor shares one rate-limit bucket, because they all
  // look like the same IP. The first person to ask a few questions locks out
  // the world, and on your laptop — where there is no proxy — it behaves
  // perfectly.
  //
  // `1` means "trust exactly one hop". Trusting all hops would let a client
  // forge X-Forwarded-For and dodge the limit entirely.
  // ---------------------------------------------------------------------
  app.set('trust proxy', 1);

  // ---------------------------------------------------------------------
  // Security headers
  //
  // helmet's defaults assume a site that serves its own HTML. Two of them
  // need attention for an API consumed from another origin:
  //
  //   crossOriginResourcePolicy defaults to 'same-origin', which is exactly
  //   wrong here — the browser app is served from GitHub Pages and the
  //   gateway from a different host, so every response must be readable
  //   cross-origin. This is set explicitly rather than left to CORS alone.
  //
  //   contentSecurityPolicy is kept even though we serve no HTML. It costs a
  //   header and means a future mistake that does return HTML is not
  //   unprotected.
  // ---------------------------------------------------------------------
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  // ---------------------------------------------------------------------
  // CORS
  //
  // The origin list is validated at boot, so this is a known-good array
  // rather than a string that might be empty.
  //
  // credentials is false on purpose: this API uses no cookies and no
  // sessions. Allowing credentials would mean browsers attach them, and it
  // forbids the `*` fallback — a constraint with no benefit when there is
  // nothing to send.
  // ---------------------------------------------------------------------
  app.enableCors({
    origin: config.get('CORS_ORIGINS', { infer: true }),
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Accept'],
    credentials: false,
    maxAge: 86_400,
  });

  // ---------------------------------------------------------------------
  // Compression — with event streams excluded
  //
  // This is the trap §5.2 of the design warns about. compression() buffers
  // the response to compress it, so an SSE stream produces NOTHING until the
  // response ends. The answer still arrives, all at once, at the end — the
  // streaming simply stops happening and no error is raised anywhere. It
  // presents as "the chat feels broken" and the cause is this one middleware.
  //
  // JSON responses still benefit, so the fix is a filter rather than leaving
  // compression out: refuse to compress text/event-stream, defer to the
  // default for everything else.
  // ---------------------------------------------------------------------
  app.use(
    compression({
      filter: (req, res) =>
        res.getHeader('Content-Type') === 'text/event-stream'
          ? false
          : compression.filter(req, res),
    }),
  );

  // ---------------------------------------------------------------------
  // Body size
  //
  // A question is capped at 500 characters. 16kb is generous for that and
  // stops someone posting a megabyte of JSON for us to parse before any
  // validation runs — parsing happens first, so the limit has to be here
  // rather than in a DTO.
  // ---------------------------------------------------------------------
  app.useBodyParser('json', { limit: '16kb' });

  // ---------------------------------------------------------------------
  // Graceful shutdown
  //
  // Docker sends SIGTERM and waits before SIGKILL. Without hooks Nest exits
  // immediately and any open SSE stream is cut mid-answer. With them, Nest
  // runs shutdown handlers so in-flight work can finish or close cleanly —
  // which matters more here than in a normal API, because a chat response is
  // a long-lived connection rather than a request that is already over.
  // ---------------------------------------------------------------------
  app.enableShutdownHooks();

  // ---------------------------------------------------------------------
  // Route prefix
  //
  // Caddy forwards only /health and /api/* (see infra/caddy/Caddyfile), so
  // every application route must live under /api — and /health must NOT, or
  // it becomes /api/health and the probe 404s.
  //
  // Setting it globally with one exclusion keeps the controllers clean:
  // @Controller('chat') rather than @Controller('api/chat') repeated
  // everywhere, with one place to change if the prefix ever does.
  // ---------------------------------------------------------------------
  // ---------------------------------------------------------------------
  // The safety net
  //
  // Catches everything Nest routes through its response pipeline and makes
  // sure nothing internal reaches a browser. It does NOT cover the chat
  // relay's own body, which takes @Res() and writes directly — that is why
  // ChatService handles its errors rather than throwing them.
  //
  // Constructed by hand rather than registered with APP_FILTER because it
  // needs one boolean, and asking for an injector to deliver a boolean is
  // more machinery than the thing it configures.
  // ---------------------------------------------------------------------
  app.useGlobalFilters(
    new AllExceptionsFilter(config.get('NODE_ENV', { infer: true }) === 'production'),
  );

  app.setGlobalPrefix('api', { exclude: ['health'] });

  const port = config.get('GATEWAY_PORT', { infer: true });
  await app.listen(port, '0.0.0.0');
}

void bootstrap();
