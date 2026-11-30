import {
  Inject,
  Injectable,
  Logger,
  Module,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { parseBusinessHours } from '../attendant/business-hours.js';
import { toLogSafe } from '../common/log-safe.js';
import type { Env } from '../config/env.schema.js';
import { ConversationStore } from '../database/conversation.store.js';
import { LlmModule } from '../llm/llm.module.js';
import { MessageExtractor } from '../llm/message-extractor.js';
import { REVGAS_CLIENT, type RevgasClient } from '../revgas/revgas-client.js';
import { RevgasModule } from '../revgas/revgas.module.js';
import {
  Catalog,
  DEMO_PRICES_BY_KG,
  parsePriceList,
  type PriceList,
} from './catalog.js';
import { parseCoverage } from './coverage.js';
import { ConversationService } from './conversation.service.js';
import { DEMO_DELIVERY_ESTIMATE } from './handlers/questions.js';
import {
  NO_GEOCODER,
  NominatimGeocoder,
  REVERSE_GEOCODER,
  type ReverseGeocoder,
} from '../geo/reverse-geocoder.js';

/** Fecha sessões paradas a cada minuto (abandono). */
@Injectable()
class SessionExpirer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('SessionExpirer');
  private timer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(ConversationService) private readonly service: ConversationService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      this.service.expireIdle(new Date()).then(
        (count) => {
          if (count > 0) this.logger.log(`${count} sessão(ões) expirada(s)`);
        },
        (error: unknown) => {
          this.logger.error(JSON.stringify(toLogSafe(error)));
        },
      );
    }, 60_000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }
}

@Module({
  imports: [LlmModule, RevgasModule],
  providers: [
    {
      provide: Catalog,
      inject: [REVGAS_CLIENT, ConfigService],
      useFactory: (revgas: RevgasClient, config: ConfigService<Env, true>) => {
        const logger = new Logger('Catalog');
        const configured = config.get('PRODUCT_PRICES', { infer: true });
        const mock = config.get('REVGAS_USE_MOCK', { infer: true });
        let prices: PriceList = {};
        if (configured) {
          prices = parsePriceList(configured);
        } else if (mock) {
          prices = DEMO_PRICES_BY_KG;
          logger.log('Sem PRODUCT_PRICES: preços de demonstração (modo mock)');
        } else {
          // A API não tem preço: sem tabela, nada fica à venda.
          logger.warn('Sem PRODUCT_PRICES: nenhum produto à venda');
        }
        return new Catalog(revgas, {
          prices,
          ttlMs: config.get('CATALOG_CACHE_SECONDS', { infer: true }) * 1000,
        });
      },
    },
    {
      // Rua e bairro pela localização (OpenStreetMap). Desligado nos
      // testes, que não saem para a rede.
      provide: REVERSE_GEOCODER,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): ReverseGeocoder =>
        (config.get('REVERSE_GEOCODING', { infer: true }) ??
        config.get('NODE_ENV', { infer: true }) !== 'test')
          ? new NominatimGeocoder()
          : NO_GEOCODER,
    },
    {
      provide: ConversationService,
      inject: [
        ConversationStore,
        MessageExtractor,
        REVGAS_CLIENT,
        Catalog,
        ConfigService,
        REVERSE_GEOCODER,
      ],
      useFactory: (
        store: ConversationStore,
        extractor: MessageExtractor,
        revgas: RevgasClient,
        catalog: Catalog,
        config: ConfigService<Env, true>,
        geocoder: ReverseGeocoder,
      ) =>
        new ConversationService(store, extractor, revgas, catalog, {
          ttlMs:
            config.get('CONVERSATION_TTL_MINUTES', { infer: true }) * 60_000,
          cpfRequired: config.get('CPF_REQUIRED', { infer: true }),
          duplicateWindowMinutes: config.get('DUPLICATE_ORDER_WINDOW_MINUTES', {
            infer: true,
          }),
          // Pix fictício: com a RevGás simulada, em todo canal; com a API
          // real (revenda de teste), só no simulador. Cliente real do
          // WhatsApp nunca recebe código de demonstração.
          pixDemo: config.get('REVGAS_USE_MOCK', { infer: true })
            ? true
            : config.get('SIMULATOR_REAL_API', { infer: true })
              ? 'simulator'
              : false,
          // Prazo é regra da revenda: no modo real, só se configurado.
          deliveryEstimate:
            config.get('DELIVERY_ESTIMATE', { infer: true }) ??
            (config.get('REVGAS_USE_MOCK', { infer: true })
              ? DEMO_DELIVERY_ESTIMATE
              : undefined),
          geocoder,
          businessHours: parseBusinessHours({
            hours: config.get('BUSINESS_HOURS', { infer: true }),
            days: config.get('BUSINESS_DAYS', { infer: true }),
            timeZone: config.get('BUSINESS_TIMEZONE', { infer: true }),
          }),
          coverage: parseCoverage({
            neighborhoods: config.get('COVERAGE_NEIGHBORHOODS', {
              infer: true,
            }),
            center: config.get('COVERAGE_CENTER', { infer: true }),
            radiusKm: config.get('COVERAGE_RADIUS_KM', { infer: true }),
          }),
        }),
    },
    SessionExpirer,
  ],
  exports: [ConversationService, Catalog],
})
export class ConversationModule {}
