import { Op } from 'sequelize'

import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import { MigrationFolder } from '@shared/infrastructure/db/sequelize/migrations/umzug.config'
import { EconomicActivity } from '../../domain/entities/economic-activity.entity'
import { StoreLegalProfile } from '../../domain/entities/store-legal-profile.entity'
import {
  EconomicActivityRepository,
  StoreLegalProfileRepository
} from '../../domain/repositories/merchant-legal.repository'
import { StateEconomicActivityEnum } from '../db/sequelize/models/sequelize-economic-activity.model'

export class SequelizeEconomicActivityRepository implements EconomicActivityRepository {
  constructor(private readonly tenant: string = MigrationFolder.Public) { }

  async getAllActive(search?: string | null): Promise<EconomicActivity[]> {
    const term = String(search ?? '').trim()
    // Postgres LIKE is case-sensitive; SQLite LIKE already is not.
    const like = models.EconomicActivity.sequelize?.getDialect() === 'postgres' ? Op.iLike : Op.like
    const where = term
      ? {
        eaState: StateEconomicActivityEnum.ACTIVE,
        [Op.or]: [
          { eaCode: { [like]: `${term}%` } },
          { eaName: { [like]: `%${term}%` } }
        ]
      }
      : { eaState: StateEconomicActivityEnum.ACTIVE }
    const data = await models.EconomicActivity.schema(this.tenant).findAll({
      where,
      order: [['eaCode', 'ASC']],
      raw: true
    })
    return data as unknown as EconomicActivity[]
  }

  async findActiveByCodes(codes: string[]): Promise<EconomicActivity[]> {
    if (!codes.length) return []
    const data = await models.EconomicActivity.schema(this.tenant).findAll({
      where: { eaState: StateEconomicActivityEnum.ACTIVE, eaCode: { [Op.in]: codes } },
      raw: true
    })
    return data as unknown as EconomicActivity[]
  }
}

export class SequelizeStoreLegalProfileRepository implements StoreLegalProfileRepository {
  constructor(private readonly tenant: string = MigrationFolder.Public) { }

  async save(
    profile: Omit<StoreLegalProfile, 'slpId' | 'createdAt' | 'updatedAt'>,
    activities: Array<{ eaId: string, isPrimary: boolean }>
  ): Promise<StoreLegalProfile> {
    const Profile = models.StoreLegalProfile.schema(this.tenant)
    const Activity = models.StoreEconomicActivity.schema(this.tenant)
    const db = models.StoreLegalProfile.sequelize
    if (!db) throw new Error('Database connection not initialized')

    return db.transaction(async transaction => {
      const existing = await Profile.findOne({ where: { idStore: profile.idStore }, transaction })
      const saved = existing
        ? await existing.update({ ...profile, updatedAt: new Date() }, { transaction })
        : await Profile.create(profile, { transaction })

      await Activity.destroy({ where: { idStore: profile.idStore }, transaction })
      await Activity.bulkCreate(
        activities.map(a => ({ idStore: profile.idStore, eaId: a.eaId, isPrimary: a.isPrimary })),
        { transaction }
      )
      return saved.get({ plain: true }) as StoreLegalProfile
    })
  }
}
