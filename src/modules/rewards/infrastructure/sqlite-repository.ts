import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import type { Sequelize } from 'sequelize'

import { SequelizeCashRepository } from '../../cash_management/infrastructure/repositories/sequelize-cash.repository'

export function createRewardsRepository(storeId: string, db: Sequelize = connect()): SequelizeCashRepository {
  if (db.getDialect() !== 'sqlite') throw new Error('REWARDS_SQLITE_REQUIRED')

  return new SequelizeCashRepository(storeId, db)
}
