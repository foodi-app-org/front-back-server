import { Transaction } from 'sequelize'

import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import { Submodule } from '../../domain/entities/sub-modules.entity'
import { SubmoduleRepository } from '../../domain/repositories/sub-module.repository'

export class SequelizeSubModuleOrderRepository implements SubmoduleRepository {
  private readonly tenant: string = MigrationFolder.Public

  constructor(tenant: string) {
    this.tenant = tenant ?? MigrationFolder.Public
  }

  async create(data: Submodule, transaction?: Transaction): Promise<Submodule | null> {
    try {
      const created = await models.Submodule.create({
        ...data,
        createdAt: new Date(),
        updatedAt: new Date()
      }, { transaction })

      return created
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  async getAll(mId: string): Promise<Submodule[] | null> {
    try {
      const submodules = await models.Submodule.schema(this.tenant).findAll({
        where: {
          mId
        }
      })

      return submodules
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }
}
