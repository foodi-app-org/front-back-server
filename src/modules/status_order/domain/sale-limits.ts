/**
 * Most lines one sale may carry. One limit for every flow that touches a sale's lines (registration,
 * refunds, cancellations, audits): a sale that can be registered can always be refunded. Bounded so
 * a single request cannot load an unbounded detail into memory.
 */
export const MAX_SALE_LINES = 5000
