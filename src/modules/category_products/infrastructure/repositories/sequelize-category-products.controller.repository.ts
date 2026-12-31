import { col, fn, literal, Op, type OrderItem, UniqueConstraintError, type WhereOptions } from 'sequelize'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { removeTenantPrefix } from '@shared/utils/tenant.utils'

import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import { GenericService } from '../../../../shared/infrastructure/persistence'
import { normalizeOffsetParams, offsetPageMeta } from '../../../../shared/infrastructure/persistence/generic-service/pagination/offsetPaginator'
import type { PaginationOptions } from '../../../../shared/infrastructure/persistence/generic-service/pagination/types'
import { ProductCategory } from '../../domain/entities/category_products.entity'
import {
 CategoryChanges, CategoryListFilters, CategoryListItem, CategoryProductRepository, CategoryProductsPage, CategorySort, CategoryStateCounts, DuplicateCategoryError, duplicateCategoryMessage
} from '../../domain/repositories/category_products.repository'
import { SequelizeCategoryProductModel } from '../db/sequelize/models/sequelize-model'
import { containsText, foldedForSort } from './fold-text'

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
const LIST_ATTRIBUTES = ['carProId', 'idStore', 'pName', 'ProDescription', 'ProImage', 'taxCode', 'eaId', 'pState', 'createdAt', 'updatedAt']
/**
 * SQL plano porque SQLite guarda la fecha como milisegundos o como texto según quién escribió la fila, y al comparar
 * cualquier texto queda después de cualquier número. PostgreSQL tiene una columna de fecha normal.
 */
const instant = (column: 'createdAt' | 'updatedAt') => models.CategoryProduct.sequelize?.getDialect() === 'sqlite'
  ? literal(`CASE typeof("${column}") WHEN 'text' THEN CAST(round((julianday("${column}") - 2440587.5) * 86400000) AS INTEGER) ELSE "${column}" END`)
  : col(column)
const sortExpression = (field: CategorySort['field']) => ({
  NAME: () => foldedForSort('pName'),
  STATE: () => fn('coalesce', col('pState'), 0),
  CREATED: () => instant('createdAt'),
  UPDATED: () => instant('updatedAt')
})[field]()
/** Criterios pedidos (uno por campo) y, al final, el id: sin desempate una fila podría repetirse entre páginas. */
const listOrder = (sort: CategorySort[] = []): OrderItem[] => {
  const unique = sort.filter((item, index) => sort.findIndex(other => other.field === item.field) === index)
  const criteria: CategorySort[] = unique.length > 0 ? unique : [{ field: 'CREATED', direction: 'DESC' }]

  return [...criteria.map(({ field, direction }): OrderItem => [sortExpression(field), direction]), ['carProId', 'DESC']]
}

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
        const taken = await models.CategoryProduct.schema(this.tenant).findOne({ attributes: ['pState'], where: { pName: data.pName }, transaction })

        if (taken) throw new DuplicateCategoryError(duplicateCategoryMessage(taken.get('pState')))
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
   * Página del listado de administración. El orden, la búsqueda y los contadores salen de la base:
   * nunca dependen de la página visible.
   */
  async getPaginated(
    idStore: string,
    pagination: PaginationOptions = {},
    filters: CategoryListFilters = {}
  ): Promise<CategoryProductsPage> {
    const { pageSize, currentPage, offset } = normalizeOffsetParams(pagination.page, Math.min(100, pagination.max ?? 20))
    const where = this.listWhere(filters)
    const stateCounts = await this.countByState()

    if (pagination.mode === 'cursor') {
      // GenericService aplica getTenantName(idStore): recibe el id del comercio, nunca this.tenant.
      const result = await this.genericService.getAll({
        idStore,
        searchFields: ['pName'],
        attributes: LIST_ATTRIBUTES,
        where: where as Record<string, unknown>,
        orderFields: [{ field: 'createdAt', direction: 'DESC' }, { field: 'carProId', direction: 'DESC' }],
        pagination: { mode: 'cursor', max: pageSize, ...(pagination.cursor ? { cursor: pagination.cursor } : {}) }
      })

      return {
        success: result.success,
        message: result.message,
        data: await this.withProductCount(result.data),
        pagination: result.pagination,
        ...('nextCursor' in result ? { nextCursor: result.nextCursor } : {}),
        stateCounts
      }
    }

    const model = models.CategoryProduct.schema(this.tenant)
    const totalRecords = await model.count({ where })
    const rows = await model.findAll({
      attributes: LIST_ATTRIBUTES, where, order: listOrder(filters.sort), limit: pageSize, offset
    })

    return {
      success: true,
      message: 'Data fetched (offset)',
      data: await this.withProductCount(rows),
      pagination: offsetPageMeta(totalRecords, pageSize, currentPage),
      stateCounts
    }
  }

  private listWhere({ search, pState }: CategoryListFilters): WhereOptions {
    const conditions: WhereOptions[] = []

    // Sin estado: todas menos las archivadas. Una fila antigua sin estado se muestra como inactiva y se filtra igual.
    if (pState === undefined || pState === null) conditions.push({ pState: NOT_ARCHIVED })
    else conditions.push({ pState: pState === 0 ? { [Op.or]: [{ [Op.eq]: 0 }, { [Op.is]: null }] } : pState })
    const term = (search ?? '').replace(/\s+/g, ' ').trim()

    if (term) {
      const dialect = models.CategoryProduct.sequelize?.getDialect()

      conditions.push({ [Op.or]: ['pName', 'ProDescription'].map(field => containsText(field, term, dialect)) })
    }

    return { [Op.and]: conditions }
  }

  private async countByState(): Promise<CategoryStateCounts> {
    const rows = await models.CategoryProduct.schema(this.tenant).count({ group: ['pState'] }) as unknown as Array<{ pState: number | null, count: number | string }>
    const counts = { active: 0, inactive: 0, archived: 0 }

    for (const { pState, count } of rows) {
      counts[Number(pState) === -1 ? 'archived' : Number(pState) === 1 ? 'active' : 'inactive'] += Number(count) || 0
    }

    return { total: counts.active + counts.inactive, ...counts }
  }

  /** Productos activos de las categorías de la página, en una sola consulta agrupada (índice carProId + pState). */
  private async withProductCount(rows: SequelizeCategoryProductModel[]): Promise<CategoryListItem[]> {
    const ids = rows.map(row => String(row.get('carProId')))
    const grouped = ids.length === 0
      ? []
      : await models.Product.schema(this.tenant).count({
        where: { carProId: { [Op.in]: ids }, pState: { [Op.gt]: 0 } }, group: ['carProId']
      }) as unknown as Array<{ carProId: string, count: number | string }>
    const countById = new Map(grouped.map(entry => [String(entry.carProId), Number(entry.count) || 0]))

    return rows.map((row, index) => Object.assign(toEntity(row), { productCount: countById.get(ids[index]) ?? 0 }))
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
