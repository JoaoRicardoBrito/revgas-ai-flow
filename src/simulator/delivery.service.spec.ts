import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { ConversationService } from '../conversation/conversation.service.js';
import { fakeRevgas } from '../conversation/testing.js';
import { ConversationStore } from '../database/conversation.store.js';
import {
  connectDatabase,
  type DatabaseConnection,
} from '../database/database.js';
import { STAGE_STARTS } from '../delivery/delivery-timeline.js';
import { DisabledLlmClient } from '../llm/llm-client.js';
import { MessageExtractor } from '../llm/message-extractor.js';
import { SEED } from '../revgas/fake/seed.js';
import { DeliveryService } from './delivery.service.js';

let connection: DatabaseConnection;

beforeAll(async () => {
  connection = await connectDatabase();
});

afterAll(async () => {
  await connection.close();
});

function setup() {
  const store = new ConversationStore(connection.db);
  const { fake, revgas, catalog } = fakeRevgas();
  const service = new ConversationService(
    store,
    new MessageExtractor(new DisabledLlmClient()),
    revgas,
    catalog,
    { ttlMs: 30 * 60_000, clock: () => 0 },
  );
  const config = new ConfigService<Env, true>({ REVGAS_USE_MOCK: true });
  const delivery = new DeliveryService(store, service, fake, config);
  const tap = (buttonId: string, at: Date) =>
    service.handleIncoming({
      channel: 'simulator',
      contact: SEED.recurringCustomer.phone,
      externalId: `sim-${randomUUID()}`,
      at,
      buttonId,
    });
  return { store, fake, delivery, tap };
}

describe('DeliveryService', () => {
  it('o motoboy sai: conversa despachada e entregador no fake', async () => {
    const { delivery, tap, fake, store } = setup();
    const t0 = new Date();
    await tap('repeat', t0);
    const sold = await tap('confirm', t0);

    const onTheWay = new Date(t0.getTime() + STAGE_STARTS.on_the_way + 1000);
    const status = await delivery.status(sold.conversationId, onTheWay);

    expect(status?.stage).toBe('on_the_way');
    const conversation = await store.getConversation(sold.conversationId);
    expect(conversation?.step).toBe('dispatched');
    const saleId = status?.saleId;
    expect(
      fake.sales.find((s) => s.id === saleId)?.deliverer_id,
    ).not.toBeNull();
  });

  it('chegou: encerra a conversa e o próximo "oi" é um pedido novo', async () => {
    const { delivery, tap, store } = setup();
    const t0 = new Date(Date.now() + 3_600_000);
    await tap('repeat', t0);
    const sold = await tap('confirm', t0);

    const arrived = new Date(t0.getTime() + STAGE_STARTS.arrived + 1000);
    const status = await delivery.status(sold.conversationId, arrived);
    expect(status?.finished).toBe(true);
    const closed = await store.getConversation(sold.conversationId);
    expect(closed?.status).toBe('completed');

    const again = await tap('repeat', new Date(arrived.getTime() + 5000));
    expect(again.conversationId).not.toBe(sold.conversationId);
    expect(again.step).toBe('confirming');
  });
});
