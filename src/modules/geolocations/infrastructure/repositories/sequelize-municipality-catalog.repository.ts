import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import type { MunicipalityCatalogRepository } from '../../domain/repositories/municipality-catalog.repository'
import { StateCitiesEnum } from '../db/sequelize/models/sequelize-cities.model'
import { StateDepartmentsEnum } from '../db/sequelize/models/sequelize-deparments.model'

export class SequelizeMunicipalityCatalogRepository implements MunicipalityCatalogRepository {
  async load (): Promise<Awaited<ReturnType<MunicipalityCatalogRepository['load']>>> {
    const [cities, departments] = await Promise.all([
      models.Cities.schema(MigrationFolder.Public).findAll({
        attributes: ['code_ctId', 'cName'],
        where: { cState: StateCitiesEnum.ACTIVE },
        raw: true
      }),
      models.Departments.schema(MigrationFolder.Public).findAll({
        attributes: ['code_dId', 'dName'],
        where: { dState: StateDepartmentsEnum.ACTIVE },
        raw: true
      })
    ])

    return {
      cities: (cities as unknown as Array<{ code_ctId: string | null, cName: string }>).map(row => ({ cityCode: row.code_ctId, name: row.cName })),
      departments: (departments as unknown as Array<{ code_dId: string | null, dName: string }>).map(row => ({ code: row.code_dId, name: row.dName }))
    }
  }
}
