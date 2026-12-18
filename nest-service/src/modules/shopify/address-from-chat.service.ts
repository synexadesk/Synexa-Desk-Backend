import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { StoreContext } from '../../common/decorators';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { mustSeeTicket } from '../tickets/ticket-scope';
import { mustManageOrders } from './shopify-actions.service';

const AI_TIMEOUT_MS = 20_000;
const LAST_MESSAGES = 10;

export interface ChatAddress {
  found: boolean; // true = at least an address line and a city
  address: { first_name: string; last_name: string; address1: string; address2: string; city: string; province: string; zip: string; country_code: string; phone: string };
}

/**
 * "Fill from chat" in the agent's address form: the AI reads the customer's last messages of the ticket
 * and returns the address they wrote. It only fills the form: the agent checks it and saves it. Nothing changes in Shopify here.
 */
@Injectable()
export class AddressFromChatService {
  constructor(private readonly db: DatabaseService) {}

  async find(store: StoreContext, ticketId: string): Promise<ChatAddress> {
    mustManageOrders(store); // only people who may change an order's address
    if (!env.aiServiceUrl) throw new BadRequestException('The AI service is not set up. Type the address by hand.');

    const messages = await this.db.forTenant(store.tenantId, async (tx) => {
      await mustSeeTicket(tx, store, ticketId);
      const newest = await tx.messages.findMany({
        where: { ticket_id: ticketId, kind: 'incoming' }, // only what the customer wrote
        orderBy: { created_at: 'desc' },
        take: LAST_MESSAGES,
        select: { content: true },
      });
      return newest.map((m) => m.content ?? '').filter((text) => text.trim()).reverse(); // oldest first
    });
    if (!messages.length) return { found: false, address: EMPTY };

    let response: Response;
    try {
      response = await fetch(`${env.aiServiceUrl}/v1/address`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-service-token': env.serviceToken },
        body: JSON.stringify({ messages }),
        signal: AbortSignal.timeout(AI_TIMEOUT_MS),
      });
    } catch {
      throw new ServiceUnavailableException('The AI could not read the chat right now. Type the address by hand.');
    }
    if (!response.ok) throw new ServiceUnavailableException('The AI could not read the chat right now. Type the address by hand.');
    return (await response.json()) as ChatAddress;
  }
}

const EMPTY: ChatAddress['address'] = { first_name: '', last_name: '', address1: '', address2: '', city: '', province: '', zip: '', country_code: '', phone: '' };
