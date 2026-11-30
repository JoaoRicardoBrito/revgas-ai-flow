import { z } from 'zod';
import {
  DAYS_PATTERN,
  isValidHours,
  isValidTimeZone,
} from '../attendant/business-hours.js';
import { REVGAS_TEST_ESTABLISHMENTS } from '../revgas/revgas.types.js';
import { isValidPriceList } from './price-list.js';

/**
 * Variáveis de ambiente aceitas pela aplicação.
 *
 * Chaves que só serão usadas em issues futuras (Groq, banco, WhatsApp) são
 * opcionais aqui; cada módulo passa a exigi-las quando for implementado.
 */
export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    /** Minutos sem mensagem até a sessão expirar (abandono). */
    CONVERSATION_TTL_MINUTES: z.coerce
      .number()
      .int()
      .min(1)
      .max(1440)
      .default(30),

    REVGAS_API_BASE_URL: z.url().default('https://api.revgas.com/v1'),
    REVGAS_API_KEY: z.string().optional(),
    REVGAS_USE_MOCK: z.stringbool().default(true),
    /**
     * Simulador e painel do atendente com a API real. Só vale numa revenda
     * de teste: lá, cada venda confirmada vira um pedido de verdade.
     */
    SIMULATOR_REAL_API: z.stringbool().default(false),
    /** A nota fiscal exige CPF de cliente novo. Na NFC-e é opcional. */
    CPF_REQUIRED: z.stringbool().default(false),
    /**
     * Preço por peso, ex.: "P13:120,P20:180". A API não tem preço de produto.
     * Vazio: preços de demonstração no mock; nada à venda no modo real.
     */
    PRODUCT_PRICES: z
      .string()
      .optional()
      .refine((v) => v === undefined || isValidPriceList(v), {
        message: 'use o formato P13:120,P20:180',
      }),
    /**
     * Quanto a entrega costuma levar, ex.: "30 a 50 minutos". Vazio: valor
     * de demonstração no mock; no modo real, o bot não promete prazo.
     */
    DELIVERY_ESTIMATE: z.string().trim().min(1).max(60).optional(),
    /**
     * Rua e bairro a partir da localização do cliente (OpenStreetMap). Vazio:
     * ligado, exceto nos testes. O ponto vai para o OpenStreetMap.
     */
    REVERSE_GEOCODING: z.stringbool().optional(),
    /** Bairros atendidos, separados por vírgula. Vazio: sem restrição por bairro. */
    COVERAGE_NEIGHBORHOODS: z.string().optional(),
    /** Ponto da loja para o raio de entrega: "latitude,longitude". */
    COVERAGE_CENTER: z
      .string()
      .regex(/^\s*-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?\s*$/, {
        message: 'use latitude,longitude, ex.: -5.08,-42.80',
      })
      .optional(),
    /** Raio de entrega em km a partir de COVERAGE_CENTER. */
    COVERAGE_RADIUS_KM: z.coerce.number().positive().max(200).optional(),
    /** Horário do atendimento humano, ex.: "08:00-18:00". Vazio: sempre. */
    BUSINESS_HOURS: z
      .string()
      .optional()
      .refine((v) => v === undefined || isValidHours(v), {
        message: 'use HH:MM-HH:MM, ex.: 08:00-18:00',
      }),
    /** Dias com atendimento: 0 = domingo ... 6 = sábado. */
    BUSINESS_DAYS: z
      .string()
      .regex(DAYS_PATTERN, { message: 'use dias de 0 a 6, ex.: 1,2,3,4,5,6' })
      .default('1,2,3,4,5,6'),
    BUSINESS_TIMEZONE: z
      .string()
      .refine(isValidTimeZone, { message: 'fuso horário desconhecido' })
      .default('America/Fortaleza'),
    /** Pedido igual em até N minutos pede confirmação. 0 desliga. */
    DUPLICATE_ORDER_WINDOW_MINUTES: z.coerce
      .number()
      .int()
      .min(0)
      .max(1440)
      .default(10),
    /** Cache de produtos e formas de pagamento, em segundos. */
    CATALOG_CACHE_SECONDS: z.coerce
      .number()
      .int()
      .min(0)
      .max(3600)
      .default(120),
    /** Revenda (estabelecimento) usada em produtos, pagamentos e vendas. */
    REVGAS_ESTABLISHMENT_ID: z.coerce.number().int().positive().optional(),

    GROQ_API_KEY: z.string().optional(),
    GROQ_MODEL: z.string().optional(),

    DATABASE_URL: z.url().optional(),

    WHATSAPP_TOKEN: z.string().optional(),
    WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
    WHATSAPP_VERIFY_TOKEN: z.string().optional(),
    /** App Secret do app na Meta: confere a assinatura do webhook. */
    WHATSAPP_APP_SECRET: z.string().optional(),
  })
  .superRefine(
    (env, ctx) => {
      // Com `when`, o valor pode ser o texto cru se a conversão falhou.
      // oxlint-disable-next-line typescript/no-unnecessary-boolean-literal-compare
      if (env.REVGAS_USE_MOCK === false && !env.REVGAS_API_KEY) {
        ctx.addIssue({
          code: 'custom',
          path: ['REVGAS_API_KEY'],
          message: 'obrigatória quando REVGAS_USE_MOCK=false',
        });
      }
      // oxlint-disable-next-line typescript/no-unnecessary-boolean-literal-compare
      if (env.REVGAS_USE_MOCK === false && !env.REVGAS_ESTABLISHMENT_ID) {
        ctx.addIssue({
          code: 'custom',
          path: ['REVGAS_ESTABLISHMENT_ID'],
          message: 'obrigatório quando REVGAS_USE_MOCK=false',
        });
      }

      if (
        env.SIMULATOR_REAL_API &&
        !REVGAS_TEST_ESTABLISHMENTS.includes(env.REVGAS_ESTABLISHMENT_ID ?? 0)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['SIMULATOR_REAL_API'],
          message: `só numa revenda de teste (REVGAS_ESTABLISHMENT_ID=${REVGAS_TEST_ESTABLISHMENTS.join(' ou ')})`,
        });
      }

      if (Boolean(env.COVERAGE_CENTER) !== Boolean(env.COVERAGE_RADIUS_KM)) {
        ctx.addIssue({
          code: 'custom',
          path: [
            env.COVERAGE_CENTER ? 'COVERAGE_RADIUS_KM' : 'COVERAGE_CENTER',
          ],
          message: 'COVERAGE_CENTER e COVERAGE_RADIUS_KM vão juntos',
        });
      }

      const whatsappKeys = [
        'WHATSAPP_TOKEN',
        'WHATSAPP_PHONE_NUMBER_ID',
        'WHATSAPP_VERIFY_TOKEN',
        'WHATSAPP_APP_SECRET',
      ] as const;
      const filled = whatsappKeys.filter((key) => env[key] !== undefined);
      if (filled.length > 0 && filled.length < whatsappKeys.length) {
        for (const key of whatsappKeys.filter((k) => !filled.includes(k))) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message:
              'o canal WhatsApp exige WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_VERIFY_TOKEN e WHATSAPP_APP_SECRET juntos',
          });
        }
      }
    },
    // Roda mesmo se outro campo falhou, para listar todos os erros de uma vez.
    { when: () => true },
  );

export type Env = z.infer<typeof envSchema>;

/**
 * Valida o ambiente na subida. Linhas vazias do `.env` (`CHAVE=`) contam como
 * ausentes. A mensagem de erro cita só o nome da variável, nunca o valor,
 * para não vazar segredos em log.
 */
export function validateEnv(raw: Record<string, unknown>): Env {
  const cleaned = Object.fromEntries(
    Object.entries(raw).filter(
      ([, value]) => !(typeof value === 'string' && value.trim() === ''),
    ),
  );

  const result = envSchema.safeParse(cleaned);
  if (!result.success) {
    const lines = result.error.issues.map(
      (issue) => `  - ${issue.path.join('.') || '(raiz)'}: ${issue.message}`,
    );
    throw new Error(`Configuração inválida no ambiente:\n${lines.join('\n')}`);
  }
  return result.data;
}
