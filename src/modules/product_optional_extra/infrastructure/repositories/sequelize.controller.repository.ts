import { Op } from 'sequelize'

import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import { GenericService } from '../../../../shared/infrastructure/persistence'
import { StateProductSubOptionalExtra } from '../../../product_sub_optional_extra/infrastructure/db/sequelize/models/sequelize-product-sub-optional-extra.model'
import { ProductOptionalExtra, ProductOptionalExtraPagination } from '../../domain/entities/product-optional-extra.entity'
import { IProductOptionalExtraRepo } from '../../domain/repositories/product-optional-extra.repository'
import { type SequelizeProductOptionalExtra, StateProductOptionalExtra } from '../db/sequelize/models/sequelize-product-optional-extra.model'
export class SequelizeProductOptionalExtraRepository implements IProductOptionalExtraRepo {
  private readonly genericService: GenericService<SequelizeProductOptionalExtra>

  private readonly tenant: string

  constructor(tenant?: string) {
    this.tenant = tenant ?? MigrationFolder.Public
    this.genericService = new GenericService(models.ProductOptionalExtra)
  }

  async create(data: ProductOptionalExtra): Promise<ProductOptionalExtra | null> {
    try {
      const created = await models.ProductOptionalExtra.schema(this.tenant).create({
        ...data
      })

      return created
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  async findByCode(code: string): Promise<ProductOptionalExtra | null> {
    try {
      const scheduleStore = await models.ProductOptionalExtra.schema(this.tenant).findOne({
        attributes: ['pId', 'code', 'opExPid', 'numbersOptionalOnly', 'numbersOptionalMin', 'required', 'OptionalProName', 'state'],
        where: {
          [Op.or]: [
            {
              code
            }
          ]
        }
      })

      return scheduleStore
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  async getAll(idStore: string): Promise<ProductOptionalExtraPagination | null> {
    try {
      const result = await this.genericService.getAll({
        searchFields: [''],
        idStore,
        where: {
          state: { [Op.gt]: StateProductOptionalExtra.ACTIVE }
        }
      })

      return result
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  async updateByCode(code: string, data: Partial<ProductOptionalExtra>): Promise<ProductOptionalExtra | null> {
    try {
      const updated = await models.ProductOptionalExtra.schema(this.tenant).findOne({
        where: { code }
      })

      if (!updated) {
        throw new Error('Product not found')
      }
      await updated.update(data)

      return updated
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  async update(id: string, data: Partial<ProductOptionalExtra>): Promise<ProductOptionalExtra | null> {
    try {
      const updated = await models.ProductOptionalExtra.schema(this.tenant).findOne({
        where: { opExPid: id }
      })

      if (!updated) {
        throw new Error('Product not found')
      }
      await updated.update(data)

      return updated
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  async findById(id: string): Promise<ProductOptionalExtra | null> {
    try {
      const product = await models.ProductOptionalExtra.schema(this.tenant).findOne({
        where: { opExPid: id }
      })

      return product
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  async getAllProductOptionalByProductId(pId: string, deleted = false): Promise<ProductOptionalExtra[] | null> {
    // `constraints: false`: la asociación es solo para JOINs. Sin esto Sequelize añade al objeto de columnas
    // (compartido con las migraciones DDL) una FK `exCodeOptionExtra -> public.products_optional_extras(code)`:
    // todo comercio creado después de esta consulta nacía con esa FK inválida (otro schema, `code` no único)
    // y fallaba con "foreign key mismatch" al escribir sub-opcionales.
    if (!models.ProductOptionalExtra.associations.ExtProductFoodsSubOptionalAll) {
      models.ProductOptionalExtra.hasMany(models.ProductSubOptionalExtra, {
        foreignKey: 'exCodeOptionExtra',
        sourceKey: 'code',
        as: 'ExtProductFoodsSubOptionalAll',
        constraints: false
      })
    }

    if (!models.ProductSubOptionalExtra.associations.ExtProductFoodsOptionalAll) {
      models.ProductSubOptionalExtra.belongsTo(models.ProductOptionalExtra, {
        foreignKey: 'exCodeOptionExtra',
        targetKey: 'code',
        as: 'ExtProductFoodsOptionalAll',
        constraints: false
      })
    }
    try {
      const products = await models.ProductOptionalExtra
        .schema(this.tenant)
        .findAll({
          where: {
            pId,
            state: deleted ? StateProductOptionalExtra.INACTIVE : StateProductOptionalExtra.ACTIVE
          },
          include: [
            {
              model: models.ProductSubOptionalExtra.schema(this.tenant),
              required: false,
              as: 'ExtProductFoodsSubOptionalAll',
              where: {
                state: StateProductSubOptionalExtra.ACTIVE
              }
            }
          ]
        })

      return products
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

}
