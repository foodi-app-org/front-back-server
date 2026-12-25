import { settleSale } from '@modules/sales/domain/sale-settlement'
import { SequelizeSalesFactsRepository } from '@modules/sales/infrastructure/repositories/sequelize-sales-facts.repository'

export const isFullyRefunded = async (storeId: string, pCodeRef: string): Promise<boolean> => {
  const [sale] = await new SequelizeSalesFactsRepository(storeId).byReferences([pCodeRef])

  return sale ? settleSale(sale).state === 'FULLY_REFUNDED' : false
}
