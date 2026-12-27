import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'

import { CORRECTION_MAX_PER_SALE } from '../../domain/sale-correction'

/** Con qué venta sigue esta (la vigente) y a cuál reemplazó; null si no se ha corregido su contenido. */
export interface SaleVersionLinks { replacedBy: string | null, replaces: string | null }

export async function saleVersionLinks (storeId: string, reference: string): Promise<SaleVersionLinks> {
  return await new SequelizeCashRepository(storeId).read(async tx => {
    const step = async (from: 'saleReference' | 'resultReference', to: 'saleReference' | 'resultReference', value: string): Promise<string | null> => {
      const [row] = await tx.query<{ value: string }>(`SELECT "${to}" AS "value" FROM ${tx.table('sale_corrections')} WHERE "idStore"=:store AND "${from}"=:value AND "kind"='CONTENT' AND "status"='APPLIED' LIMIT 1`, { store: storeId, value })

      return row?.value ?? null
    }
    let replacedBy: string | null = null
    let next = await step('saleReference', 'resultReference', reference)

    for (let hops = 0; next && hops < CORRECTION_MAX_PER_SALE; hops++) {
      replacedBy = next
      next = await step('saleReference', 'resultReference', next)
    }

    return { replacedBy, replaces: await step('resultReference', 'saleReference', reference) }
  })
}
