import { withReadOnly } from '@modules/taxes/infrastructure/tax-diagnostics'
import { assertSafeSchema } from '@shared/infrastructure/db/sequelize/migrations/unique-index'
import type { Sequelize } from 'sequelize'

import { saleViewsForTenant } from '../../status_order/infrastructure/persistence/sale-history.views'

/**
 * Diagnóstico de reembolso por venta, SOLO LECTURA. Compara lo que ve la pantalla (unión solo por `pId`)
 * con lo que ve `loadSale` del reembolso (que además exige `pCodeRef` e `idStore`) y dice dónde se pierde el bruto.
 * Uso: npm run refund:diagnostics -- --schema <schemaDelTenant> --store <idStore> --reference <pCodeRef>
 */
export interface RefundLineDiagnosis {
  shoppingCartId: string
  soldPid: string
  free: boolean
  priceProduct: string
  quantity: string
  /** Producto vendido: el reembolso exige que su `pCodeRef`/`idStore` coincidan con la venta. */
  productMatchesSale: boolean
  /** Valores guardados en el producto vendido, para ver qué difiere. */
  soldPCodeRef: string | null
  soldIdStore: string | null
  /** Importe de complementos según cada vista, en centavos. */
  extrasScreenMinor: string
  extrasRefundMinor: string
  extraRowsScreen: number
  extraRowsRefund: number
  /** Catálogo original: el reintegro de stock lo busca por pId e idStore de la venta. */
  catalogProductId: string | null
  catalogFound: boolean
  catalogIdStore: string | null
  catalogMatchesStore: boolean
  catalogManagesStock: boolean | null
  /** Bruto de la línea según la regla del reembolso, en centavos. */
  grossRefundMinor: string
}
export interface RefundSaleDiagnosis {
  reference: string
  headerGrossMinor: string
  linesGrossRefundMinor: string
  differenceMinor: string
  status: 'OK' | 'MISMATCH' | 'NOT_FOUND'
  causes: string[]
  lines: RefundLineDiagnosis[]
}

const cents = (value: unknown): bigint => {
  const text = String(value ?? '0').trim()
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(text)

  if (!match) return 0n
  const total = BigInt(match[2]) * 100n + BigInt((match[3] ?? '').padEnd(2, '0').slice(0, 2))

  return match[1] ? -total : total
}
const truthy = (value: unknown): boolean => value === true || value === 1 || value === '1'

export async function diagnoseRefundSale (db: Sequelize, input: { schema: string, idStore: string, reference: string }): Promise<RefundSaleDiagnosis> {
  const { schema, idStore, reference } = input

  assertSafeSchema(schema)
  const postgres = db.getDialect() === 'postgres'
  const table = (name: string): string => postgres ? `"${schema}"."${name}"` : `"${schema}.${name}"`

  return await withReadOnly(db, async select => {
    const [sale] = await select<{ shoppingCartRefCode: string, totalProductsPrice: unknown }>(
      `SELECT "shoppingCartRefCode","totalProductsPrice" FROM ${(await saleViewsForTenant(schema)).orders} WHERE "idStore"=:idStore AND "pCodeRef"=:reference LIMIT 1`, { idStore, reference })

    if (!sale) return { reference, headerGrossMinor: '0', linesGrossRefundMinor: '0', differenceMinor: '0', status: 'NOT_FOUND', causes: ['La venta no existe para este comercio.'], lines: [] }
    const carts = await select<{ shoppingCartId: string, pId: string, priceProduct: unknown, cantProducts: unknown, free: unknown, pCodeRef: string | null, idStore: string | null, optionalProductId: string | null }>(
      `SELECT c."shoppingCartId", c."pId", c."priceProduct", c."cantProducts", c."free", p."pCodeRef", p."idStore", p."optionalProductId"
       FROM ${(await saleViewsForTenant(schema)).carts} c LEFT JOIN ${(await saleViewsForTenant(schema)).sold} p ON p."pId"=c."pId"
       WHERE c."shoppingCartRefCode"=:cartRef ORDER BY c."shoppingCartId"`, { cartRef: sale.shoppingCartRefCode })
    const extras = await select<{ pId: string, extraPrice: unknown, quantity: unknown, pCodeRef: string | null, idStore: string | null }>(
      `SELECT "pId","extraPrice","quantity","pCodeRef","idStore" FROM ${(await saleViewsForTenant(schema)).extrasSold} WHERE "pId" IN (:ids)`,
      { ids: carts.length ? carts.map(c => c.pId) : [''] })
    const catalogIds = [...new Set(carts.map(c => c.optionalProductId).filter((v): v is string => !!v))]
    const catalog = catalogIds.length
      ? await select<{ pId: string, idStore: string | null, manageStock: unknown }>(`SELECT "pId","idStore","manageStock" FROM ${table('product_models')} WHERE "pId" IN (:ids)`, { ids: catalogIds })
      : []
    const lines: RefundLineDiagnosis[] = carts.map(cart => {
      const cat = catalog.find(c => c.pId === cart.optionalProductId)
      const mine = extras.filter(e => e.pId === cart.pId)
      const seenByRefund = mine.filter(e => e.pCodeRef === reference && e.idStore === idStore)
      const sum = (rows: typeof mine): bigint => rows.reduce((total, e) => total + cents(e.extraPrice) * BigInt(Number(e.quantity ?? 0)), 0n)
      const free = truthy(cart.free)
      const productMatchesSale = cart.pCodeRef === reference && cart.idStore === idStore
      const gross = (free ? 0n : cents(cart.priceProduct) * BigInt(Number(cart.cantProducts ?? 0))) + sum(seenByRefund)

      return {
        shoppingCartId: cart.shoppingCartId, soldPid: cart.pId, free, priceProduct: String(cart.priceProduct), quantity: String(cart.cantProducts),
        productMatchesSale, soldPCodeRef: cart.pCodeRef, soldIdStore: cart.idStore, extrasScreenMinor: sum(mine).toString(), extrasRefundMinor: sum(seenByRefund).toString(),
        catalogProductId: cart.optionalProductId, catalogFound: cat !== undefined, catalogIdStore: cat?.idStore ?? null,
        catalogMatchesStore: cat?.idStore === idStore, catalogManagesStock: cat ? truthy(cat.manageStock) : null,
        extraRowsScreen: mine.length, extraRowsRefund: seenByRefund.length, grossRefundMinor: (productMatchesSale ? gross : 0n).toString()
      }
    })
    const header = cents(sale.totalProductsPrice)
    const linesGross = lines.reduce((total, l) => total + BigInt(l.grossRefundMinor), 0n)
    const causes: string[] = []

    for (const l of lines) {
      if (!l.productMatchesSale) causes.push(`Línea ${l.shoppingCartId}: el producto vendido no tiene pCodeRef/idStore de esta venta; el reembolso no la ve.`)
      if (!l.catalogMatchesStore) causes.push(`Línea ${l.shoppingCartId}: el producto de catálogo ${l.catalogProductId ?? '?'} ${l.catalogFound ? `pertenece a otro comercio (${l.catalogIdStore})` : 'no existe'}; el reintegro de stock no lo encuentra (REFUND_STOCK_MISSING).`)
      if (l.extrasScreenMinor !== l.extrasRefundMinor) causes.push(`Línea ${l.shoppingCartId}: complementos visibles en pantalla (${l.extraRowsScreen}) y en el reembolso (${l.extraRowsRefund}) no coinciden por pCodeRef/idStore.`)
    }
    const difference = header - linesGross

    return {
      reference, headerGrossMinor: header.toString(), linesGrossRefundMinor: linesGross.toString(), differenceMinor: difference.toString(),
      status: difference === 0n ? 'OK' : 'MISMATCH', causes, lines
    }
  })
}
