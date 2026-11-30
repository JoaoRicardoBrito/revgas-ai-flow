import { z } from 'zod';
import { SALE_STATUSES } from '../revgas.types.js';

/*
 * Formato das respostas da API da RevGás, só com os campos que usamos.
 * Campos ausentes na prática viram `null`/`undefined`, por isso o uso amplo
 * de `nullish()`: a documentação não marca nenhum campo como obrigatório.
 */

const text = z.string().nullish();
/** Valores monetários: a documentação diz `number`, mas aceitamos texto decimal. */
const money = z.union([z.number(), z.string()]).pipe(z.coerce.number());

export const paginationSchema = z.object({
  page: z.number().nullish(),
  page_size: z.number().nullish(),
  count: z.number().nullish(),
  total_count: z.number().nullish(),
  has_next: z.boolean().nullish(),
});

export const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({
    // A API real omite `data` quando a lista é vazia (2026-11-29).
    data: z
      .array(item)
      .nullish()
      .transform((items) => items ?? []),
    pagination: paginationSchema.nullish(),
  });

export const customerDto = z.object({
  id: z.number(),
  name: text,
  phones: z.array(z.string()).nullish(),
  location: text,
  number: text,
  neighborhood: text,
  complement: text,
  landmark: text,
  postal_code: text,
  city: text,
  state_federation: text,
  latitude: text,
  longitude: z.union([z.string(), z.number()]).nullish(),
  last_sale: text,
  /** Limite de fiado (contas a receber), em reais. */
  credit_limit: z.union([z.string(), z.number()]).nullish(),
  /** Categoria do cliente na revenda. */
  tag_description: text,
});
export type CustomerDto = z.infer<typeof customerDto>;

export const productDto = z.object({
  id: z.number(),
  description: text,
  stock_quantity: z.number().nullish(),
});

export const paymentTypeDto = z.object({
  id: z.number(),
  // Texto livre: um código novo não pode derrubar a lista inteira.
  payment_type: z.string(),
  payment_type_description: text,
  status: text,
});

/** Só o que usamos da revenda: a cidade e o estado do endereço. */
export const establishmentDto = z.object({
  id: z.number(),
  city: text,
  state_federation: text,
});

export const cancelMotiveDto = z.object({
  id: z.number(),
  description: text,
  status: z.boolean().nullish(),
});

export const saleDto = z.object({
  id: z.number(),
  status: z.enum(SALE_STATUSES),
  total: money.nullish(),
  customer_id: z.number().nullish(),
  deliverer_id: z.number().nullish(),
  delivered_at: text,
  location: text,
  number: text,
  neighborhood: text,
  complement: text,
  landmark: text,
  city: text,
  state_federation: text,
  // A API real manda número; a documentação diz texto.
  lat: z.union([z.number(), z.string()]).nullish(),
  lon: z.union([z.number(), z.string()]).nullish(),
  observation: text,
  /** Histórico da venda; o log OPEN marca quando foi criada. */
  logs: z.array(z.object({ status: text, created_at: text })).nullish(),
  products: z
    .array(
      z.object({
        product_id: z.number(),
        product_description: text,
        quantity: z.number(),
        value: money,
      }),
    )
    .nullish(),
  payments: z
    // Texto livre, como em `paymentTypeDto`: o client descarta o desconhecido.
    // Na API real o campo é `payment_type` (a documentação diz `type`).
    .array(z.object({ payment_type: z.string(), value: money }))
    .nullish(),
});
export type SaleDto = z.infer<typeof saleDto>;

/** Corpo dos erros padrão (400, 401, 402, 403, 409, 422, 500). */
export const errorBody = z.object({
  message: z.string().nullish(),
  data: z
    .array(
      z.object({
        field: z.string().nullish(),
        message: z.string().nullish(),
        value_id: z.union([z.string(), z.number()]).nullish(),
      }),
    )
    .nullish(),
});
