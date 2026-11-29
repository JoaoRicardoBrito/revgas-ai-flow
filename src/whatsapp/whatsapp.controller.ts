import {
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Post,
  Query,
  Req,
  UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import type { Env } from '../config/env.schema.js';
import { parseWebhook } from './payload.js';
import { isValidSignature, safeEqual } from './signature.js';
import { WhatsappService } from './whatsapp.service.js';

/**
 * Webhook da Cloud API. É a única rota feita para a internet; sem as variáveis
 * `WHATSAPP_*`, não existe (404).
 */
@Controller('whatsapp/webhook')
export class WhatsappController {
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService<Env, true>,
    @Inject(WhatsappService) private readonly service: WhatsappService | null,
  ) {}

  /** Verificação feita pela Meta ao cadastrar o webhook. */
  @Get()
  @Header('Content-Type', 'text/plain')
  verify(@Query() query: Record<string, unknown>): string {
    const expected = this.required('WHATSAPP_VERIFY_TOKEN');
    const token = query['hub.verify_token'];
    const challenge = query['hub.challenge'];
    if (
      query['hub.mode'] !== 'subscribe' ||
      typeof token !== 'string' ||
      !safeEqual(token, expected) ||
      typeof challenge !== 'string'
    ) {
      throw new ForbiddenException();
    }
    return challenge;
  }

  /** Responde 200 na hora; a conversa roda depois (a Meta reenvia se demorar). */
  @Post()
  @HttpCode(200)
  receive(@Req() request: RawBodyRequest<Request>): void {
    const secret = this.required('WHATSAPP_APP_SECRET');
    const phoneNumberId = this.required('WHATSAPP_PHONE_NUMBER_ID');
    const signature = request.header('x-hub-signature-256');
    if (!isValidSignature(request.rawBody, signature, secret)) {
      throw new UnauthorizedException();
    }
    for (const message of parseWebhook(request.body, phoneNumberId)) {
      this.service?.accept(message);
    }
  }

  private required(
    key:
      | 'WHATSAPP_VERIFY_TOKEN'
      | 'WHATSAPP_APP_SECRET'
      | 'WHATSAPP_PHONE_NUMBER_ID',
  ): string {
    const value = this.config.get(key, { infer: true });
    if (!value) throw new NotFoundException();
    return value;
  }
}
