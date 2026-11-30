import { Module } from '@nestjs/common';
import { ConversationModule } from '../conversation/conversation.module.js';
import { RevgasModule } from '../revgas/revgas.module.js';
import { DeliveryService } from './delivery.service.js';
import { SimulatorController } from './simulator.controller.js';

@Module({
  imports: [ConversationModule, RevgasModule],
  controllers: [SimulatorController],
  providers: [DeliveryService],
})
export class SimulatorModule {}
