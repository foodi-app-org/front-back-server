import { Op, UniqueConstraintError } from 'sequelize'

import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { removeTenantPrefix } from '@shared/utils/tenant.utils'

import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import { GenericService } from '../../../../shared/infrastructure/persistence'
import { SequelizeCategoryProductModel } from '../db/sequelize/models/sequelize-model'
import { ProductCategory } from '../../domain/entities/category_products.entity'
import { CategoryChanges, CategoryProductRepository, CategoryProductsPage, DuplicateCategoryError } from '../../domain/repositories/category_products.repository'
import type { PaginationOptions } from '../../../../shared/infrastructure/persistence/generic-service/pagination/types'

/**
 * Maps a row to the entity through get(): the model's public class fields shadow
 * the Sequelize attributes (sequelize warns about it), so `row.pState`,
 * `row.createdAt`… are always undefined and must never be read directly.
 */
const toEntity = (row: SequelizeCategoryProductModel): ProductCategory => {
  const values = row.get()
  return new ProductCategory({ ...values, pState: values.pState ?? 0 })
}

/** Archived categories (pState = -1) are "deleted": hidden unless explicitly requested. */
const NOT_ARCHIVED = { [Op.or]: { [Op.ne]: -1, [Op.is]: null } }

/** Tenant-scoped repository. No changes to the existing non-paginated queries. */
export class SequelizeCategoryProductRepository implements CategoryProductRepository {
  private readonly tenant: string
  private readonly genericService: GenericService<SequelizeCategoryProductModel>

  constructor(tenant?: string) {
    this.tenant = tenant ?? MigrationFolder.Public
    this.genericService = new GenericService(models.CategoryProduct)
  }

  async create(data: ProductCategory): Promise<ProductCategory> {
    try {
      // `pName` no tiene índice único: se comprueba y se crea en la misma transacción, así dos envíos a la vez no la duplican.
      return await new SequelizeCashRepository(removeTenantPrefix(this.tenant)).transaction(async (_port, transaction) => {
        const taken = await models.CategoryProduct.schema(this.tenant).findOne({ attributes: ['carProId'], where: { pName: data.pName }, transaction })
        if (taken) throw new DuplicateCategoryError()
        const created = await models.CategoryProduct.schema(this.tenant).create({
          ...data,
          createdAt: new Date(),
          pName: data.pName,
          ProDescription: data.ProDescription
        }, { transaction })
        return toEntity(created)
      })
    } catch (e) {
      if (e instanceof DuplicateCategoryError) throw e
      if (e instanceof UniqueConstraintError) {
        throw new Error(`Duplicate entry: ${e.errors?.[0]?.message ?? 'Unique constraint violated'}`)
      }
      if (e instanceof Error) throw new Error(e.message)
      throw new Error(String(e))
    }
  }

  async getAll(): Promise<ProductCategory[]> {
    try {
      const categories = await models.CategoryProduct.schema(this.tenant).findAll({ where: { pState: NOT_ARCHIVED } })
      return categories.map(category => toEntity(category))
    } catch (e) {
      console.error('Error in SequelizeCategoryProductRepository.getAll:', e)
      throw new Error('Error al obtener las categorías')
    }
  }

  /**
   * GenericService applies getTenantName(idStore) itself. Pass the RAW store ID,
   * never this.tenant (which already includes tenant_).
   * Note that pagination metadata and nextCursor come from GenericService.
   */
  async getPaginated(
    idStore: string,
    pagination: PaginationOptions = {},
    filters: { search?: string; pState?: number } = {}
  ): Promise<CategoryProductsPage> {
    const page = Math.max(1, Math.floor(pagination.page ?? 1))
    const max = Math.max(1, Math.min(100, Math.floor(pagination.max ?? 20)))
    const search = filters.search?.trim().replace(/\s+/g, ' ')
    const where: Record<string, unknown> = {}
    if (search) where.search = search
    // Status 0 must be accepted (inactive). Undefined = every state except archived.
    if (filters.pState !== undefined && filters.pState !== null) where.pState = filters.pState
    else where.pState = NOT_ARCHIVED

    const result = await this.genericService.getAll({
      idStore,
      searchFields: ['pName', 'ProDescription'],
      where,
      orderFields: [
        { field: 'createdAt', direction: 'DESC' },
        { field: 'carProId', direction: 'DESC' }
      ],
      pagination: {
        mode: pagination.mode ?? 'offset',
        page, max,
        ...(pagination.cursor ? { cursor: pagination.cursor } : {})
      }
    })
    return {
      success: result.success,
      message: result.message,
      data: result.data.map(category => toEntity(category)),
      pagination: result.pagination,
      ...('nextCursor' in result ? { nextCursor: result.nextCursor } : {})
    }
  }

  async findById(carProId: string): Promise<ProductCategory | null> {
    try {
      const category = await models.CategoryProduct.schema(this.tenant).findOne({ where: { carProId } })
      return category ? toEntity(category) : null
    } catch (e) {
      console.error('Error in SequelizeCategoryProductRepository.findById:', e)
      throw new Error('Error al obtener la categoría por id')
    }
  }

  async update(carProId: string, data: CategoryChanges, expected: CategoryChanges = {}): Promise<boolean> {
    try {
      // Solo lo que viene (undefined = no se toca), y solo si cada campo sigue como se leyó.
      const { pName, ProDescription, taxCode, eaId } = data
      const values = Object.fromEntries(Object.entries({ pName, ProDescription, taxCode, eaId }).filter(([, value]) => value !== undefined))
      const unchanged = Object.fromEntries(Object.entries(expected).filter(([, value]) => value !== undefined)
        .map(([field, value]) => [field, value === null || value === '' ? { [Op.or]: [{ [Op.is]: null }, { [Op.eq]: '' }] } : value]))
      const [affected] = await models.CategoryProduct.schema(this.tenant).update(
        { ...values, updatedAt: new Date() },
        { where: { ...unchanged, carProId } }
      )
      return affected > 0
    } catch (e) {
      console.error('Error in SequelizeCategoryProductRepository.update:', e)
      throw new Error('Error al actualizar la categoría')
    }
  }

  async setState(carProId: string, pState: number): Promise<boolean> {
    try {
      const [affected] = await models.CategoryProduct.schema(this.tenant).update(
        { pState, updatedAt: new Date() },
        { where: { carProId } }
      )
      return affected > 0
    } catch (e) {
      console.error('Error in SequelizeCategoryProductRepository.setState:', e)
      throw new Error('Error al actualizar el estado de la categoría')
    }
  }

  async getByName(name: string): Promise<ProductCategory | null> {
    try {
      const category = await models.CategoryProduct.schema(this.tenant).findOne({ where: { pName: name } })
      return category ? toEntity(category) : null
    } catch (e) {
      console.error('Error in SequelizeCategoryProductRepository.getByName:', e)
      throw new Error('Error al obtener la categoría por nombre')
    }
  }

  // Retained exactly for backward compatibility with existing GraphQL consumers.
  async getCatProductsWithProduct(filters: {
    search?: string; min?: number; max?: number; gender?: string[];
    desc?: string[]; categories?: string[]; idStore?: string
  }): Promise<{ totalCount: number; catProductsWithProduct: Array<ProductCategory & { totalCount: number }> }> {
    try {
      const { search, min, max, gender, desc, categories, idStore } = filters
      let whereSearch: Record<string, unknown> = {}
      if (search) whereSearch = {
        ...whereSearch, [Op.or]: [{ pName: { [Op.substring]: search.replace(/\s+/g, ' ') } }]
      }
      if (gender?.length) whereSearch = { ...whereSearch, ProDelivery: { [Op.in]: gender } }
      if (desc?.length) whereSearch = { ...whereSearch, ProDescuento: { [Op.in]: desc } }
      if (categories?.length) whereSearch = { ...whereSearch, caId: { [Op.in]: categories } }
      if (idStore) whereSearch = { ...whereSearch, idStore }
      whereSearch = { ...whereSearch, pState: NOT_ARCHIVED }
      const { count, rows } = await models.CategoryProduct.schema(this.tenant).findAndCountAll({
        where: { [Op.and]: [whereSearch] },
        limit: max ?? 400, offset: min ?? 0, order: [['createdAt', 'ASC']]
      })
      // Productos activos por categoría (pestañas del POS) en una sola consulta agrupada.
      const grouped = await models.Product.schema(this.tenant).count({
        where: { pState: { [Op.gt]: 0 } },
        group: ['carProId']
      }) as unknown as Array<{ carProId: string | null, count: number | string }>
      const countByCategory = new Map(
        (Array.isArray(grouped) ? grouped : []).map(entry => [String(entry.carProId), Number(entry.count) || 0])
      )
      return {
        totalCount: count,
        catProductsWithProduct: rows.map(category => Object.assign(
          toEntity(category),
          { totalCount: countByCategory.get(String(category.get('carProId'))) ?? 0 }
        ))
      }
    } catch (e) {
      console.error('Error in SequelizeCategoryProductRepository.getCatProductsWithProduct:', e)
      return { totalCount: 0, catProductsWithProduct: [] }
    }
  }
}
