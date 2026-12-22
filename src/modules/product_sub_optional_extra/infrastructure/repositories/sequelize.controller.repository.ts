
import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import {
  ProductSubOptionalExtra,
  StateProductSubOptionalExtra
} from '../../domain/entities/product-sub-optional-extra.entity'
import { type DeletedProductOption, IProductSubOptionalExtraRepo } from '../../domain/repositories/product-optional-extra.repository'

export class SequelizeProductSubOptionalExtraRepository
  implements IProductSubOptionalExtraRepo {

  private readonly tenant: string

  constructor(tenant?: string) {
    this.tenant = tenant ?? MigrationFolder.Public
  }

  async create(
    data: ProductSubOptionalExtra
  ): Promise<ProductSubOptionalExtra | null> {
    try {
      const created = await models.ProductSubOptionalExtra
        .schema(this.tenant)
        .create({ ...data })

      return created
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }

      throw new Error(String(e))
    }
  }

  async findByExCode(
    exCode: string
  ): Promise<ProductSubOptionalExtra | null> {
    try {
      return await models.ProductSubOptionalExtra
        .schema(this.tenant)
        .findOne({
          where: { exCode },
          // Sin `raw`, los campos de clase del modelo tapan los valores y la opción no se podía eliminar por su código.
          raw: true
        })
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }

      throw new Error(String(e))
    }
  }

  async updateByExCode(
    exCode: string,
    update: Partial<ProductSubOptionalExtra>
  ): Promise<ProductSubOptionalExtra | null> {
    try {
      const Model = models.ProductSubOptionalExtra.schema(this.tenant)

      const [affectedRows] = await Model.update(update, {
        where: { exCode }
      })

      if (affectedRows === 0) {
        return null
      }

      return await Model.findOne({
        where: { exCode },
        raw: true
      })
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }

      throw new Error(String(e))
    }
  }

  async getDeletedByProductId(pId: string): Promise<DeletedProductOption[]> {
    const subs = await models.ProductSubOptionalExtra.schema(this.tenant).findAll({
      where: { pId, state: StateProductSubOptionalExtra.INACTIVE },
      order: [['updatedAt', 'DESC']],
      raw: true
    }) as unknown as Array<Record<string, unknown>>
    if (subs.length === 0) return []
    // El grupo se enlaza por `code` (exCodeOptionExtra) o, si falta, por opExPid; se leen todos los estados.
    const groups = await models.ProductOptionalExtra.schema(this.tenant).findAll({
      where: { pId }, attributes: ['opExPid', 'code', 'OptionalProName', 'state'], raw: true
    }) as unknown as Array<Record<string, unknown>>
    const byCode = new Map(groups.map(group => [String(group.code), group]))
    const byId = new Map(groups.map(group => [String(group.opExPid), group]))

    return subs.map(sub => {
      const group = byCode.get(String(sub.exCodeOptionExtra)) ?? (sub.opExPid ? byId.get(String(sub.opExPid)) : undefined)
      const updated = sub.updatedAt instanceof Date ? sub.updatedAt.toISOString() : sub.updatedAt ? String(sub.updatedAt) : null

      return {
        opSubExPid: String(sub.opSubExPid),
        OptionalSubProName: String(sub.OptionalSubProName ?? ''),
        exCode: sub.exCode != null ? String(sub.exCode) : null,
        groupId: group ? String(group.opExPid) : null,
        groupName: group ? String(group.OptionalProName ?? '') : null,
        groupState: group ? Number(group.state) : null,
        updatedAt: updated
      }
    })
  }

  async getAllByExtraCode(
    exCodeOptionExtra: string
  ): Promise<ProductSubOptionalExtra[] | null> {
    try {
      const subOptionalExtras = await models.ProductSubOptionalExtra
        .schema(this.tenant)
        .findAll({
          where: {
            exCodeOptionExtra,
            state: StateProductSubOptionalExtra.ACTIVE
          }
        })

      return subOptionalExtras
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }

      throw new Error(String(e))
    }
  }

  async finByopSubExPid(
    opSubExPid: string
  ): Promise<ProductSubOptionalExtra | null> {
    try {
      return await models.ProductSubOptionalExtra
        .schema(this.tenant)
        .findOne({
          where: { opSubExPid },
          raw: true
        })
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }

      throw new Error(String(e))
    }
  }

  async findByCode(
    exCode: string
  ): Promise<ProductSubOptionalExtra | null> {
    try {
      return await models.ProductSubOptionalExtra
        .schema(this.tenant)
        .findOne({
          where: { exCode },
          raw: true
        })
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }

      throw new Error(String(e))
    }
  }

  async updateByOpSubExPid(
    opSubExPid: string,
    update: Partial<ProductSubOptionalExtra>
  ): Promise<ProductSubOptionalExtra | null> {
    try {
      const Model = models.ProductSubOptionalExtra.schema(this.tenant)

      const [affectedRows] = await Model.update(update, {
        where: { opSubExPid }
      })

      if (affectedRows === 0) {
        return null
      }

      return await Model.findOne({
        where: { opSubExPid },
        raw: true
      })
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }

      throw new Error(String(e))
    }
  }
}
