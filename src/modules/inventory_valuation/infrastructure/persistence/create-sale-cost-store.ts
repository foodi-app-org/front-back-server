import type { Transaction } from 'sequelize'

import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'

import type { SaleCostStore } from '../../application/sale-cost-store'
import { PartitionedSaleCostStore } from './partitioned-sale-cost-store'
import { SingleTableSaleCostStore } from './single-table-sale-cost-store'

/** Partitioned adapter on SQLite (the only engine with partitions); single table elsewhere. */
export function createSaleCostStore (storeId: string, transaction: Transaction | null, now?: () => Date): SaleCostStore {
  return connect().getDialect() === 'sqlite' ? new PartitionedSaleCostStore(storeId, transaction, now) : new SingleTableSaleCostStore(storeId, transaction)
}
