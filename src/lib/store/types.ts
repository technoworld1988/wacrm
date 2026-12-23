// Shapes shared by the WooCommerce and Shopify adapters (migration 076).

export type StorePlatform = 'woocommerce' | 'shopify'

/** Where an order is in its life. 'unpaid' = checkout started, not paid. */
export type OrderStage = 'unpaid' | 'placed' | 'shipped' | 'completed' | 'cancelled' | 'refunded'

/** Stages that can send a WhatsApp update. */
export const MESSAGE_STAGES = ['placed', 'shipped', 'completed', 'cancelled', 'refunded'] as const
export type MessageStage = (typeof MESSAGE_STAGES)[number]

/** Later stages win: a late "placed" webhook never follows "shipped". */
export const STAGE_RANK: Record<OrderStage, number> = {
  unpaid: 0,
  placed: 1,
  shipped: 2,
  completed: 3,
  cancelled: 4,
  refunded: 5,
}

export interface StoreItem {
  name: string
  quantity: number
  price?: number | null
  id?: string
}

export interface StoreCustomer {
  name: string | null
  phone: string | null
  email: string | null
}

export interface StoreOrder {
  externalId: string
  number: string
  stage: OrderStage
  storeStatus: string
  customer: StoreCustomer
  total: number | null
  currency: string | null
  items: StoreItem[]
  trackingNumber: string | null
  trackingUrl: string | null
  orderUrl: string | null
  createdAt: string | null
  updatedAt: string | null
  /** Checkout this order came from, to close its cart. */
  cartId: string | null
}

export interface StoreCart {
  externalId: string
  customer: StoreCustomer
  total: number | null
  currency: string | null
  items: StoreItem[]
  recoverUrl: string | null
  updatedAt: string | null
  /** The shop says this checkout is finished. */
  completed: boolean
}

export type StoreEvent =
  | { kind: 'order'; order: StoreOrder }
  | { kind: 'cart'; cart: StoreCart }
  | { kind: 'ping' }
  | { kind: 'ignored' }

export interface StageMessage {
  template: string
  language: string
  variables: string[]
}
export type StageMessages = Partial<Record<MessageStage | 'cart', StageMessage>>
