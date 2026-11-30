import {
  Inject,
  Injectable,
  NotFoundException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import type { Env } from '../config/env.schema.js';
import { REVGAS_TEST_ESTABLISHMENTS } from '../revgas/revgas.types.js';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * A tela mostra telefone, endereço e conversa, e não tem login: só responde
 * a quem está na própria máquina. Pedido repassado por túnel (webhook do
 * WhatsApp) chega por loopback, mas com outro Host ou cabeçalho de proxy.
 */
export function isLocalDemoRequest(request: {
  remoteAddress?: string;
  headers: Record<string, string | string[] | undefined>;
}): boolean {
  const { remoteAddress, headers } = request;
  const { host } = headers;
  const hostname = typeof host === 'string' ? host.replace(/:\d+$/, '') : '';
  return (
    LOOPBACK.has(remoteAddress ?? '') &&
    LOCAL_HOSTS.has(hostname) &&
    !headers['x-forwarded-for'] &&
    !headers['forwarded']
  );
}

/**
 * A tela simula qualquer telefone. Com a RevGás simulada, não há dado real;
 * com a API real, só numa revenda de teste e com liberação explícita.
 */
export function demoAllowedWith(env: {
  REVGAS_USE_MOCK: boolean;
  SIMULATOR_REAL_API: boolean;
  REVGAS_ESTABLISHMENT_ID?: number | undefined;
}): boolean {
  if (env.REVGAS_USE_MOCK) return true;
  return (
    env.SIMULATOR_REAL_API &&
    REVGAS_TEST_ESTABLISHMENTS.includes(env.REVGAS_ESTABLISHMENT_ID ?? 0)
  );
}

@Injectable()
export class LocalDemoGuard implements CanActivate {
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService<Env, true>,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const allowed =
      demoAllowedWith({
        REVGAS_USE_MOCK: this.config.get('REVGAS_USE_MOCK', { infer: true }),
        SIMULATOR_REAL_API: this.config.get('SIMULATOR_REAL_API', {
          infer: true,
        }),
        REVGAS_ESTABLISHMENT_ID: this.config.get('REVGAS_ESTABLISHMENT_ID', {
          infer: true,
        }),
      }) &&
      isLocalDemoRequest({
        remoteAddress: request.socket.remoteAddress,
        headers: request.headers,
      });
    if (!allowed) throw new NotFoundException();
    return true;
  }
}
