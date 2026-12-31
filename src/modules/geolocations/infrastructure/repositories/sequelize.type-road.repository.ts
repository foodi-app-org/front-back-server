import { TypeRoad } from '@modules/geolocations/domain/entities/type-road.entity'
import { MigrationFolder } from '@shared/infrastructure/db/sequelize/migrations/umzug.config'

import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import { TypeRoadRepository } from '../../domain/repositories/type-road.repository'
import { StateTypeRoadEnum } from '../db/sequelize/models/sequelize-type-road.model'

export class SequelizeTypeRoadRepository implements TypeRoadRepository {
  private readonly tenant: string

  constructor(tenant: string) {
    this.tenant = tenant ?? MigrationFolder.Public
  }

  async getAllActive(): Promise<TypeRoad[]> {
    const data = await models.TypeRoad.schema(this.tenant).findAll({
      where: { rState: StateTypeRoadEnum.ACTIVE },
      order: [['rName', 'ASC']],
      raw: true
    })

    return data as unknown as TypeRoad[]
  }
}
