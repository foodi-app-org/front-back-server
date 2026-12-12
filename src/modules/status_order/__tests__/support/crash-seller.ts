/* eslint-disable no-console */
/**
 * Proceso hijo de la prueba de interrupción: registra ventas reales (resolver → caso de uso →
 * SQLite) hasta que lo maten. Imprime `COMMITTED <ref>` solo cuando el registro respondió con
 * éxito, es decir, cuando la caja ya habría confirmado la venta al cliente.
 * Recibe la base por PATH_EXTERNAL_OS/DIALECT_DB (las mismas variables que el sandbox).
 */
const [store, cashierId, sessionId, cashMethodId, productA, productB, prefix, parallelRaw] = process.argv.slice(2)
const parallel = Number(parallelRaw) || 1

const { orderResolvers } = require('../../interfaces/graphql/resolvers/order.resolver') as typeof import('../../interfaces/graphql/resolvers/order.resolver')
const context = { restaurant: store, User: { id: cashierId, restaurant: { idStore: store } }, pubsub: { publish: async () => undefined } }
const PRICE = { [productA]: 10000, [productB]: 4000 }

const sell = async (ref: string): Promise<void> => {
  const items = Number(ref.slice(ref.lastIndexOf('-') + 1)) % 2 === 0 ? [productA, productB] : [productB, productA]
  const total = items.reduce((sum, id) => sum + PRICE[id], 0)
  console.log(`ATTEMPT ${ref}`)
  const result = await (orderResolvers.Mutation.registerSalesStore as unknown as (p: unknown, a: unknown, c: unknown) => Promise<{ success: boolean, message?: string }>)(null, {
    input: items.map((pId, i) => ({ pId, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}-${i}`, cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] })),
    pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: cashMethodId, cashSessionId: sessionId,
    change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: total,
    paymentInput: { methodId: cashMethodId, amountApplied: total.toFixed(2), cashTendered: total.toFixed(2), expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }
  }, context)
  console.log(result.success ? `COMMITTED ${ref}` : `REJECTED ${ref} ${result.message ?? ''}`)
}

const lane = async (laneNo: number): Promise<void> => {
  for (let n = laneNo; ; n += parallel) await sell(`${prefix}-${n}`)
}
for (let i = 0; i < parallel; i++) void lane(i).catch(error => { console.log(`ERROR ${String(error)}`); process.exit(3) })
