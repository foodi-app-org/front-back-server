import { QueryTypes, type Sequelize } from 'sequelize'

import { assertSafeSchema } from '@shared/infrastructure/db/sequelize/migrations/unique-index'

/**
 * Repara los productos (y complementos) vendidos de UNA venta cuyo `idStore` no es el de la venta, causa de
 * REFUND_FINANCIAL_MISMATCH. Solo toca filas ligadas a las líneas de esa venta y a su `pCodeRef`. Sin `apply` no escribe.
 * Uso: npm run refund:repair-store -- --schema <schema> --store <idStore> --reference <pCodeRef> [--apply]
 */
export interface SoldStoreRepair {
  reference: string
  applied: boolean
  soldProducts: Array<{ pId: string, from: string | null }>
  soldExtras: number
}

export async function repairSoldProductStore (db: Sequelize, input: { schema: string, idStore: string, reference: string, apply: boolean }): Promise<SoldStoreRepair> {
  const { schema, idStore, reference, apply } = input
  assertSafeSchema(schema)
  const postgres = db.getDialect() === 'postgres'
  const table = (name: string): string => postgres ? `"${schema}"."${name}"` : `"${schema}.${name}"`
  const run = async (transaction: import('sequelize').Transaction): Promise<SoldStoreRepair> => {
    const select = async <T extends object>(sql: string, replacements: Record<string, unknown>): Promise<T[]> =>
      await db.query(sql, { type: QueryTypes.SELECT, replacements, transaction }) as T[]
    const [sale] = await select<{ shoppingCartRefCode: string }>(
      `SELECT "shoppingCartRefCode" FROM ${table('orders_statuses')} WHERE "idStore"=:idStore AND "pCodeRef"=:reference LIMIT 1`, { idStore, reference })
    if (!sale) throw new Error('La venta no existe para este comercio')
    const wrong = await select<{ pId: string, idStore: string | null }>(
      `SELECT p."pId", p."idStore" FROM ${table('shopping_carts')} c JOIN ${table('product_models_sold')} p ON p."pId"=c."pId"
       WHERE c."shoppingCartRefCode"=:cartRef AND c."idStore"=:idStore AND p."pCodeRef"=:reference AND (p."idStore" IS NULL OR p."idStore"<>:idStore)`,
      { cartRef: sale.shoppingCartRefCode, idStore, reference })
    const ids = wrong.map(w => w.pId)
    const extras = ids.length
      ? await select<{ n: number | string }>(`SELECT COUNT(*) AS n FROM ${table('products_extras_sold')} WHERE "pId" IN (:ids) AND "pCodeRef"=:reference AND ("idStore" IS NULL OR "idStore"<>:idStore)`, { ids, reference, idStore })
      : [{ n: 0 }]
    const result: SoldStoreRepair = { reference, applied: false, soldProducts: wrong.map(w => ({ pId: w.pId, from: w.idStore })), soldExtras: Number(extras[0].n) }
    if (!apply || ids.length === 0) return result
    await db.query(`UPDATE ${table('product_models_sold')} SET "idStore"=:idStore WHERE "pId" IN (:ids) AND "pCodeRef"=:reference`, { replacements: { idStore, ids, reference }, transaction })
    await db.query(`UPDATE ${table('products_extras_sold')} SET "idStore"=:idStore WHERE "pId" IN (:ids) AND "pCodeRef"=:reference`, { replacements: { idStore, ids, reference }, transaction })
    return { ...result, applied: true }
  }
  const transaction = await db.transaction()
  try {
    const result = await run(transaction)
    if (result.applied) await transaction.commit()
    else await transaction.rollback()
    return result
  } catch (error) {
    await transaction.rollback()
    throw error
  }
}

/** Ventas del comercio con productos vendidos de otro idStore (no reembolsables hasta repararlas). Solo lectura. */
export async function scanSoldProductStore (db: Sequelize, input: { schema: string, idStore: string }): Promise<Array<{ reference: string, lines: number }>> {
  const { schema, idStore } = input
  assertSafeSchema(schema)
  const postgres = db.getDialect() === 'postgres'
  const table = (name: string): string => postgres ? `"${schema}"."${name}"` : `"${schema}.${name}"`
  const rows = await db.query(
    `SELECT o."pCodeRef" AS reference, COUNT(*) AS lines FROM ${table('orders_statuses')} o
     JOIN ${table('shopping_carts')} c ON c."shoppingCartRefCode"=o."shoppingCartRefCode" AND c."idStore"=o."idStore"
     JOIN ${table('product_models_sold')} p ON p."pId"=c."pId" AND p."pCodeRef"=o."pCodeRef"
     WHERE o."idStore"=:idStore AND (p."idStore" IS NULL OR p."idStore"<>:idStore)
     GROUP BY o."pCodeRef" ORDER BY o."pCodeRef"`, { type: QueryTypes.SELECT, replacements: { idStore } }) as Array<{ reference: string, lines: number | string }>

  return rows.map(r => ({ reference: r.reference, lines: Number(r.lines) }))
}

/** Catálogo del esquema agrupado por idStore y productos de ESTE comercio vendidos con catálogo de otro. Solo lectura. */
export async function scanCatalogStore (db: Sequelize, input: { schema: string, idStore: string }): Promise<{
  catalog: { distinctStores: number, ownRows: number, foreignRows: number }
  soldWithForeignCatalog: Array<{ pId: string, catalogIdStore: string | null, soldLines: number }>
}> {
  const { schema, idStore } = input
  assertSafeSchema(schema)
  const postgres = db.getDialect() === 'postgres'
  const table = (name: string): string => postgres ? `"${schema}"."${name}"` : `"${schema}.${name}"`
  const byStore = await db.query(`SELECT "idStore", COUNT(*) AS products FROM ${table('product_models')} GROUP BY "idStore" ORDER BY products DESC`,
    { type: QueryTypes.SELECT }) as Array<{ idStore: string | null, products: number | string }>
  const sold = await db.query(
    `SELECT m."pId" AS "pId", m."idStore" AS "catalogIdStore", COUNT(*) AS "soldLines" FROM ${table('product_models_sold')} p
     JOIN ${table('product_models')} m ON m."pId"=p."optionalProductId"
     WHERE p."idStore"=:idStore AND (m."idStore" IS NULL OR m."idStore"<>:idStore) GROUP BY m."pId", m."idStore"`,
    { type: QueryTypes.SELECT, replacements: { idStore } }) as Array<{ pId: string, catalogIdStore: string | null, soldLines: number | string }>

  const own = byStore.find(r => r.idStore === idStore)

  return {
    catalog: {
      distinctStores: byStore.length,
      ownRows: Number(own?.products ?? 0),
      foreignRows: byStore.reduce((total, r) => total + Number(r.products), 0) - Number(own?.products ?? 0)
    },
    soldWithForeignCatalog: sold.map(r => ({ pId: r.pId, catalogIdStore: r.catalogIdStore, soldLines: Number(r.soldLines) }))
  }
}
