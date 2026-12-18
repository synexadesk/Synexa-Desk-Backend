import { ChannelAdapter } from '../channel.types';
import { apiAdapter } from './api.adapter';
import { emailAdapter } from './email.adapter';
import { tiktokAdapter } from './tiktok.adapter';
import { lineAdapter } from './line.adapter';
import { instagramAdapter, messengerAdapter } from './meta.adapter';
import { telegramAdapter } from './telegram.adapter';
import { twilioAdapter } from './twilio.adapter';
import { whatsappAdapter } from './whatsapp.adapter';

/**
 * inboxes.channel_type → its adapter.
 * "web" and "shopify" have no adapter: that's our own chat widget, replies go out through Socket.io.
 */
export const adapters: Record<string, ChannelAdapter | undefined> = {
  whatsapp: whatsappAdapter,
  messenger: messengerAdapter,
  facebook: messengerAdapter,
  instagram: instagramAdapter,
  telegram: telegramAdapter,
  sms: twilioAdapter,
  email: emailAdapter,
  line: lineAdapter,
  tiktok: tiktokAdapter,
  api: apiAdapter,
};

/** Channels whose replies go to our own widget instead of an outside provider */
export const WIDGET_CHANNELS = ['web', 'shopify'];
