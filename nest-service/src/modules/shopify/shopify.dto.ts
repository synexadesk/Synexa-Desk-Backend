import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsNumber, IsOptional, IsString, Length, Matches, Max, Min, ValidateNested } from 'class-validator';
import { IsId } from '../../common/is-id';

export class ShopifyConnectDto {
  @IsString() @Length(3, 200)
  shop: string; // abc-fashion.myshopify.com
}

export class ShopifyOrdersQuery {
  @IsId()
  contact_id: string;
}

// ---------- Order actions (cancel, refund, address, duplicate, create) ----------
// Every body may carry ticket_id: the ticket the agent is working on gets a grey note about what was done.

export const CANCEL_REASONS = ['CUSTOMER', 'DECLINED', 'FRAUD', 'INVENTORY', 'OTHER', 'STAFF'] as const;

// POST /shopify/orders/:id/cancel
export class CancelOrderDto {
  @IsOptional() @IsId() ticket_id?: string;
  @IsOptional() @IsBoolean() tell_in_chat?: boolean; // send the customer a short reply in this ticket's chat (default yes)
  @IsOptional() @IsIn(CANCEL_REASONS) reason?: (typeof CANCEL_REASONS)[number];
  @IsOptional() @IsBoolean() refund?: boolean; // money back to the customer (default yes)
  @IsOptional() @IsBoolean() restock?: boolean; // items back in stock (default yes)
  @IsOptional() @IsBoolean() notify?: boolean; // Shopify emails the customer (default no)
}

export class RefundItemDto {
  @IsString() @Length(1, 100) line_item_id: string; // the id of the line in the order (from the order's items)
  @IsInt() @Min(1) @Max(1000) quantity: number;
}

// POST /shopify/orders/:id/refund — pick items, shipping, or a custom amount
export class RefundOrderDto {
  @IsOptional() @IsId() ticket_id?: string;
  @IsOptional() @IsBoolean() tell_in_chat?: boolean; // send the customer a short reply in this ticket's chat (default yes)
  @IsOptional() @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => RefundItemDto) items?: RefundItemDto[];
  @IsOptional() @IsNumber() @Min(0) shipping_amount?: number; // 0 = do not refund shipping
  @IsOptional() @IsNumber() @Min(0.01) amount?: number; // a custom amount (instead of items)
  @IsOptional() @IsBoolean() whole_order?: boolean; // everything that is still refundable on the order (instead of items or an amount)
  @IsOptional() @IsString() @Length(0, 300) reason?: string;
  @IsOptional() @IsBoolean() restock?: boolean; // items back in stock (needs the read_locations permission; if it is missing the refund still goes through and the agent is told)
  @IsOptional() @IsBoolean() notify?: boolean;
}

// POST /shopify/orders/:id/shipping-address
export class EditAddressDto {
  @IsOptional() @IsId() ticket_id?: string;
  @IsOptional() @IsBoolean() tell_in_chat?: boolean; // send the customer a short reply in this ticket's chat (default yes)
  @IsOptional() @IsString() @Length(0, 100) first_name?: string;
  @IsOptional() @IsString() @Length(0, 100) last_name?: string;
  @IsString() @Length(1, 200) address1: string;
  @IsOptional() @IsString() @Length(0, 200) address2?: string;
  @IsString() @Length(1, 100) city: string;
  @IsOptional() @IsString() @Length(0, 100) province?: string;
  @IsOptional() @IsString() @Length(0, 20) zip?: string;
  @IsString() @Length(2, 2) country_code: string; // PK, US …
  @IsOptional() @IsString() @Length(0, 30) phone?: string;
}

// One product line of a new order. A variant of a Shopify product, or (copy of an old order) a custom line with a title and price.
export class OrderItemDto {
  @IsOptional() @IsString() @Length(1, 100) variant_id?: string;
  @IsOptional() @IsString() @Length(1, 255) title?: string;
  @IsOptional() @IsString() @Length(1, 20) price?: string;
  @IsInt() @Min(1) @Max(1000) quantity: number;
}

// POST /shopify/orders/:id/duplicate — items are the old order's unless changed
export class DuplicateOrderDto {
  @IsOptional() @IsId() ticket_id?: string;
  @IsOptional() @IsBoolean() tell_in_chat?: boolean; // send the customer a short reply in this ticket's chat (default yes)
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => OrderItemDto) items?: OrderItemDto[];
  @IsOptional() @IsBoolean() paid?: boolean; // true = a free replacement (paid), false = payment pending
  @IsOptional() @IsBoolean() invoice?: boolean; // email the invoice to the customer
  @IsOptional() @IsString() @Length(0, 1000) message?: string;
}

// POST /shopify/orders — a brand new order for a customer
export class CreateOrderDto {
  @IsOptional() @IsId() ticket_id?: string;
  @IsOptional() @IsBoolean() tell_in_chat?: boolean; // send the customer a short reply in this ticket's chat (default yes)
  @IsId() contact_id: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => OrderItemDto) items: OrderItemDto[];
  @IsOptional() @IsBoolean() paid?: boolean;
  @IsOptional() @IsBoolean() invoice?: boolean;
  @IsOptional() @IsString() @Length(0, 1000) message?: string;
}

// POST /shopify/address-from-chat — "Fill from chat" in the address form
export class AddressFromChatDto {
  @IsId() ticket_id: string;
}

// GET /shopify/products?search=
export class ProductsQuery {
  @IsOptional() @IsString() @Length(0, 100) search?: string;
}

// ---------- The extra order tools ----------
// Like the other actions: every body may carry ticket_id (grey note in the ticket) and tell_in_chat (a short reply to the customer).

// POST /shopify/orders/:id/note-tags — a note for the team on the order, tags to add or remove
export class OrderNoteTagsDto {
  @IsOptional() @IsId() ticket_id?: string; // (the customer is never told: a note and tags are for the team)
  @IsOptional() @IsString() @Length(1, 1000) note?: string; // added under the order's old note
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @Length(1, 40, { each: true }) add_tags?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @Length(1, 40, { each: true }) remove_tags?: string[];
}

export const HOLD_REASONS = ['INCORRECT_ADDRESS', 'AWAITING_PAYMENT', 'AWAITING_RETURN_ITEMS', 'INVENTORY_OUT_OF_STOCK', 'UNKNOWN_DELIVERY_DATE', 'OTHER'] as const;

// POST /shopify/orders/:id/hold — the warehouse does not ship it until it is released
export class HoldOrderDto {
  @IsOptional() @IsId() ticket_id?: string;
  @IsOptional() @IsBoolean() tell_in_chat?: boolean; // default yes
  @IsIn(HOLD_REASONS) reason: (typeof HOLD_REASONS)[number];
  @IsOptional() @IsString() @Length(0, 300) notes?: string;
}

// POST /shopify/orders/:id/release-hold
export class ReleaseHoldDto {
  @IsOptional() @IsId() ticket_id?: string;
  @IsOptional() @IsBoolean() tell_in_chat?: boolean; // default yes
}

// POST /shopify/orders/:id/contact — fix the email / phone of the order and its customer
export class OrderContactDto {
  @IsOptional() @IsId() ticket_id?: string;
  @IsOptional() @IsBoolean() tell_in_chat?: boolean; // default yes
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() @Matches(/^\+?[\d\s().-]{7,20}$/, { message: 'Enter a valid phone number, for example +92 300 1234567' }) phone?: string;
}

// One line of the order to change. quantity 0 = remove it. replace_variant_id = swap it for another size / colour (same quantity unless quantity is given).
export class LineChangeDto {
  @IsString() @Length(1, 100) line_item_id: string;
  @IsOptional() @IsInt() @Min(0) @Max(1000) quantity?: number;
  @IsOptional() @IsString() @Length(1, 100) variant_id?: string;
}
export class AddLineDto {
  @IsString() @Length(1, 100) variant_id: string;
  @IsInt() @Min(1) @Max(1000) quantity: number;
}

// POST /shopify/orders/:id/edit-items — preview: true shows the new total and changes nothing
export class EditItemsDto {
  @IsOptional() @IsId() ticket_id?: string;
  @IsOptional() @IsBoolean() tell_in_chat?: boolean; // default yes
  @IsOptional() @IsBoolean() preview?: boolean;
  @IsOptional() @IsBoolean() notify?: boolean; // Shopify emails the customer the new order (default no)
  @IsOptional() @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => LineChangeDto) changes?: LineChangeDto[];
  @IsOptional() @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => AddLineDto) add?: AddLineDto[];
}

export const RETURN_REASONS = ['SIZE_TOO_SMALL', 'SIZE_TOO_LARGE', 'DEFECTIVE', 'WRONG_ITEM', 'NOT_AS_DESCRIBED', 'COLOR', 'STYLE', 'UNWANTED', 'OTHER'] as const;
export class ReturnItemDto {
  @IsString() @Length(1, 100) line_item_id: string;
  @IsInt() @Min(1) @Max(1000) quantity: number;
  @IsOptional() @IsIn(RETURN_REASONS) reason?: (typeof RETURN_REASONS)[number];
  @IsOptional() @IsString() @Length(0, 300) note?: string;
}

// POST /shopify/orders/:id/return — only items that already shipped can be returned
export class ReturnOrderDto {
  @IsOptional() @IsId() ticket_id?: string;
  @IsOptional() @IsBoolean() tell_in_chat?: boolean; // default yes
  @IsOptional() @IsBoolean() notify?: boolean; // Shopify emails the customer (default no)
  @IsOptional() @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => ReturnItemDto) items?: ReturnItemDto[];
  @IsOptional() @IsBoolean() all?: boolean; // every item that can still be returned (macros)
  @IsOptional() @IsIn(RETURN_REASONS) reason?: (typeof RETURN_REASONS)[number]; // for `all`
  @IsOptional() @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => AddLineDto) exchange?: AddLineDto[]; // the items the customer gets instead
}

// POST /shopify/orders/:id/discount — a one-time code for this customer (percent OR a fixed amount)
export const MAX_DISCOUNT_PERCENT = 30; // an agent cannot give more by mistake
export class DiscountDto {
  @IsOptional() @IsId() ticket_id?: string;
  @IsOptional() @IsBoolean() tell_in_chat?: boolean; // default yes: the code has to reach the customer
  @IsOptional() @IsNumber() @Min(1) @Max(MAX_DISCOUNT_PERCENT) percent?: number;
  @IsOptional() @IsNumber() @Min(0.01) amount?: number; // at most the total of the order
  @IsOptional() @IsInt() @Min(1) @Max(365) days?: number; // how long the code works (default 14)
}

// POST /shopify/orders/:id/store-credit — money on the customer's store account for their next order
export class StoreCreditDto {
  @IsOptional() @IsId() ticket_id?: string;
  @IsOptional() @IsBoolean() tell_in_chat?: boolean; // default yes
  @IsNumber() @Min(0.01) amount: number; // at most the total of the order
  @IsOptional() @IsInt() @Min(1) @Max(730) days?: number; // it expires after this many days (default: never)
}
