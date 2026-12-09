import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { VisitorService } from './visitor.service';
import { visitEventSchema } from './visitor.schema';

@Controller('visit')
export class VisitorController {
  constructor(private readonly visitors: VisitorService) {}

  /**
   * POST /api/visit
   *
   * Returns 204 IMMEDIATELY and writes afterwards. Telemetry must never be
   * able to slow down or break a visit — the site works perfectly without
   * analytics and not at all without the chat.
   *
   * NOT rate-limited: the browser fires this several times a visit (lens
   * chosen, card opened, question asked, and on visibilitychange via
   * navigator.sendBeacon). Throttling it would silently drop the exit event,
   * which is the one that says where people stop reading.
   */
  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  visit(
    @Body() body: unknown,
    @Headers('user-agent') userAgent = '',
    /**
     * Country comes from the EDGE, never from the client.
     *
     * Cloudflare sets CF-IPCountry; Caddy can set X-Country from a geo
     * database. Absent locally, which is correct — there is nothing to
     * derive from 127.0.0.1. A client-supplied country is a claim, not a
     * fact, which is why the request schema rejects the field outright.
     */
    @Headers('cf-ipcountry') cfCountry = '',
    @Headers('x-country') xCountry = '',
  ): void {
    const parsed = visitEventSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: z.prettifyError(parsed.error),
        code: 'bad_request',
      });
    }

    const country = (cfCountry || xCountry || '').trim().toUpperCase() || null;

    // Deliberately NOT awaited. The response has already been decided; a slow
    // or failing write must not become a slow or failing visit.
    void this.visitors.record(parsed.data, country === 'XX' ? null : country, userAgent);
  }
}
