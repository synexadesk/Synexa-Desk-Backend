import { Body, Controller, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AdminOnly, CurrentUser, LoggedInUser, Public, Store, StoreContext } from '../../common/decorators';
import { AddressFromChatDto, CancelOrderDto, CreateOrderDto, DiscountDto, DuplicateOrderDto, EditAddressDto, EditItemsDto, HoldOrderDto, OrderContactDto, OrderNoteTagsDto, ProductsQuery, RefundOrderDto, ReleaseHoldDto, ReturnOrderDto, ShopifyConnectDto, ShopifyOrdersQuery, StoreCreditDto } from './shopify.dto';
import { OrderToolsService } from './order-tools.service';
import { ShopifyActionsService } from './shopify-actions.service';
import { AddressFromChatService } from './address-from-chat.service';
import { ShopifyService } from './shopify.service';

@Controller('shopify')
export class ShopifyController {
  constructor(
    private readonly shopify: ShopifyService,
    private readonly actions: ShopifyActionsService,
    private readonly tools: OrderToolsService,
    private readonly addressFromChat: AddressFromChatService,
  ) {}

  /** POST /shopify/connect  { shop: "abc.myshopify.com" } (administrators) → { install_url } to open in the browser */
  @AdminOnly()
  @Post('connect')
  connect(@Store() store: StoreContext, @Body() dto: ShopifyConnectDto) {
    return this.shopify.installUrl(store, dto.shop);
  }

  /** GET /shopify/callback — Shopify sends the admin back here after they approve the app */
  @Public()
  @Get('callback')
  async callback(@Query() query: Record<string, string>, @Res() res: Response) {
    res.redirect(await this.shopify.finishInstall(query));
  }

  // ---- What an agent does to an order from the ticket (administrators, or a custom role with "order_manage") ----
  // :id is Shopify's own order id; the order is read from Shopify each time (OmniDesk keeps no copy)

  /** POST /shopify/orders/:id/cancel */
  @Post('orders/:id/cancel')
  cancel(@Store() store: StoreContext, @CurrentUser() user: LoggedInUser, @Param('id') id: string, @Body() dto: CancelOrderDto) {
    return this.actions.cancel(store, user.userId, id, dto);
  }

  /** POST /shopify/orders/:id/refund */
  @Post('orders/:id/refund')
  refund(@Store() store: StoreContext, @CurrentUser() user: LoggedInUser, @Param('id') id: string, @Body() dto: RefundOrderDto) {
    return this.actions.refund(store, user.userId, id, dto);
  }

  /** POST /shopify/orders/:id/shipping-address */
  @Post('orders/:id/shipping-address')
  editAddress(@Store() store: StoreContext, @CurrentUser() user: LoggedInUser, @Param('id') id: string, @Body() dto: EditAddressDto) {
    return this.actions.editAddress(store, user.userId, id, dto);
  }

  /** POST /shopify/orders/:id/duplicate */
  @Post('orders/:id/duplicate')
  duplicate(@Store() store: StoreContext, @CurrentUser() user: LoggedInUser, @Param('id') id: string, @Body() dto: DuplicateOrderDto) {
    return this.actions.duplicate(store, user.userId, id, dto);
  }

  // ---- More tools (same rules): note / tags, hold, customer details, edit items, return, discount, store credit ----

  /** POST /shopify/orders/:id/note-tags  { note?, add_tags?, remove_tags? } */
  @Post('orders/:id/note-tags')
  noteTags(@Store() store: StoreContext, @CurrentUser() user: LoggedInUser, @Param('id') id: string, @Body() dto: OrderNoteTagsDto) {
    return this.tools.noteAndTags(store, user.userId, id, dto);
  }

  /** POST /shopify/orders/:id/hold  { reason, notes? } — the warehouse does not ship it */
  @Post('orders/:id/hold')
  hold(@Store() store: StoreContext, @CurrentUser() user: LoggedInUser, @Param('id') id: string, @Body() dto: HoldOrderDto) {
    return this.tools.hold(store, user.userId, id, dto);
  }

  /** POST /shopify/orders/:id/release-hold */
  @Post('orders/:id/release-hold')
  releaseHold(@Store() store: StoreContext, @CurrentUser() user: LoggedInUser, @Param('id') id: string, @Body() dto: ReleaseHoldDto) {
    return this.tools.releaseHold(store, user.userId, id, dto);
  }

  /** POST /shopify/orders/:id/contact  { email?, phone? } — fix the customer's email / phone */
  @Post('orders/:id/contact')
  contact(@Store() store: StoreContext, @CurrentUser() user: LoggedInUser, @Param('id') id: string, @Body() dto: OrderContactDto) {
    return this.tools.updateContact(store, user.userId, id, dto);
  }

  /** POST /shopify/orders/:id/edit-items  { changes?, add?, preview? } — preview: true only shows the new total */
  @Post('orders/:id/edit-items')
  editItems(@Store() store: StoreContext, @CurrentUser() user: LoggedInUser, @Param('id') id: string, @Body() dto: EditItemsDto) {
    return this.tools.editItems(store, user.userId, id, dto);
  }

  /** POST /shopify/orders/:id/return  { items, exchange? } */
  @Post('orders/:id/return')
  createReturn(@Store() store: StoreContext, @CurrentUser() user: LoggedInUser, @Param('id') id: string, @Body() dto: ReturnOrderDto) {
    return this.tools.createReturn(store, user.userId, id, dto);
  }

  /** POST /shopify/orders/:id/discount  { percent | amount, days? } — a one-time code for this customer */
  @Post('orders/:id/discount')
  discount(@Store() store: StoreContext, @CurrentUser() user: LoggedInUser, @Param('id') id: string, @Body() dto: DiscountDto) {
    return this.tools.giveDiscount(store, user.userId, id, dto);
  }

  /** POST /shopify/orders/:id/store-credit  { amount, days? } */
  @Post('orders/:id/store-credit')
  storeCredit(@Store() store: StoreContext, @CurrentUser() user: LoggedInUser, @Param('id') id: string, @Body() dto: StoreCreditDto) {
    return this.tools.giveCredit(store, user.userId, id, dto);
  }

  /** POST /shopify/orders — a brand new order */
  @Post('orders')
  createOrder(@Store() store: StoreContext, @CurrentUser() user: LoggedInUser, @Body() dto: CreateOrderDto) {
    return this.actions.createOrder(store, user.userId, dto);
  }

  /** GET /shopify/products?search= — for the "New order" form */
  @Get('products')
  products(@Store() store: StoreContext, @Query() query: ProductsQuery) {
    return this.actions.products(store, query.search);
  }

  /** GET /shopify/orders?contact_id=… — the customer's orders for the ticket sidebar, asked from Shopify right now */
  @Get('orders')
  orders(@Store() store: StoreContext, @Query() query: ShopifyOrdersQuery) {
    return this.actions.listOrders(store, query.contact_id);
  }

  /** POST /shopify/address-from-chat  { ticket_id } — the address the customer wrote in the chat, read by the AI, to fill the form (nothing is saved) */
  @Post('address-from-chat')
  @HttpCode(200)
  fillAddress(@Store() store: StoreContext, @Body() dto: AddressFromChatDto) {
    return this.addressFromChat.find(store, dto.ticket_id);
  }
}
