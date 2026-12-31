import { col, fn, Op, type Order, type Transaction,type WhereOptions } from 'sequelize'
import { partitionRouter } from '@modules/partitioning/main/partition-catalog'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import { removeTenantPrefix } from '@shared/utils/tenant.utils'

import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import { GenericService } from '../../../../shared/infrastructure/persistence'
import {
  CLIENT_STATUS,
  ClientListQuery,
  ClientListResult,
  ClientProfilePatch,
  Clients,
  ClientsPagination,
  ClientStatus,
  ClientStatusCounts
} from '../../domain/entities/clients.entity'
import { ClientsRepository } from '../../domain/repositories/clients.repository'
import { ClientsStateEnum, type SequelizeClientModel } from '../db/sequelize/models/sequelize-table.model'
import { buildClientSearchCondition, normalizeSearchTerm } from './search-term'

const toError = (e: unknown): Error => (e instanceof Error ? e : new Error(String(e)))

export class SequelizeClientsRepository implements ClientsRepository {
  private readonly genericService: GenericService<SequelizeClientModel>

  private readonly tenant: string

  constructor(tenant?: string) {
    this.tenant = tenant ?? MigrationFolder.Public
    this.genericService = new GenericService(models.Client.schema(this.tenant))
  }

  async create(data: Clients): Promise<Clients | null> {
    try {
      return await models.Client.schema(this.tenant).create({
        ...data,
        createdAt: new Date(),
        updatedAt: new Date()
      })
    } catch (e) {
      throw toError(e)
    }
  }

  async getAll(idStore: string): Promise<ClientsPagination | null> {
    try {
      return await this.genericService.getAll({
        searchFields: ['pCodeRef'],
        idStore
      })
    } catch (e) {
      throw toError(e)
    }
  }

  async findById(id: string): Promise<Clients | null> {
    try {
      return await models.Client.schema(this.tenant).findOne({
        where: { cliId: id, clState: ClientsStateEnum.ACTIVE },
        raw: true
      })
    } catch (e) {
      throw toError(e)
    }
  }

  async findAnyById(cliId: string): Promise<Clients | null> {
    try {
      return await models.Client.schema(this.tenant).findOne({
        where: { cliId },
        raw: true
      })
    } catch (e) {
      throw toError(e)
    }
  }

  async findByLegalId(legalId: string): Promise<Clients | null> {
    try {
      return await models.Client.schema(this.tenant).findOne({
        where: { ccClient: legalId, clState: ClientsStateEnum.ACTIVE },
        raw: true
      })
    } catch (e) {
      throw toError(e)
    }
  }

  async list(query: ClientListQuery): Promise<ClientListResult> {
    const conditions: WhereOptions[] = [
      { idStore: query.idStore },
      this.statusCondition(query.status)
    ]
    const term = normalizeSearchTerm(query.search)

    if (term) {
      conditions.push(this.searchCondition(term))
    }

    if (query.fromDate && query.toDate) {
      conditions.push({ createdAt: { [Op.between]: [query.fromDate, query.toDate] } })
    }

    try {
      const { rows, count } = await models.Client.schema(this.tenant).findAndCountAll({
        where: { [Op.and]: conditions },
        limit: query.pageSize,
        offset: (query.page - 1) * query.pageSize,
        order: this.sortOrder(query.sort),
        raw: true
      })

      return { items: rows as unknown as Clients[], totalRecords: count }
    } catch (e) {
      throw toError(e)
    }
  }

  async countByStatus(idStore: string): Promise<ClientStatusCounts> {
    try {
      const rows = await models.Client.schema(this.tenant).findAll({
        attributes: [
          'clState',
          [fn('COUNT', col('cliId')), 'total']
        ],
        where: {
          idStore,
          clState: { [Op.ne]: CLIENT_STATUS.DELETED }
        },
        group: ['clState'],
        raw: true
      }) as unknown as Array<{ clState: number, total: string | number }>
      const counts: ClientStatusCounts = { active: 0, inactive: 0 }

      for (const row of rows) {
        const total = Number(row.total)

        if (row.clState > 0) counts.active += total
        else counts.inactive += total
      }

      return counts
    } catch (e) {
      throw toError(e)
    }
  }

  async updateProfile(
    cliId: string,
    idStore: string,
    patch: ClientProfilePatch,
    expectedUpdatedAt?: Date
  ): Promise<Clients | null> {
    const scope: WhereOptions = { cliId, idStore }
    const where = expectedUpdatedAt
      ? { [Op.and]: [scope, { updatedAt: expectedUpdatedAt }] }
      : scope

    try {
      const [affected] = await models.Client.schema(this.tenant).update(
        { ...patch, updatedAt: new Date() },
        { where }
      )

      if (affected === 0) return null

      return await this.findAnyById(cliId)
    } catch (e) {
      throw toError(e)
    }
  }

  async setStatus(cliId: string, idStore: string, status: ClientStatus): Promise<boolean> {
    try {
      const [affected] = await models.Client.schema(this.tenant).update(
        { clState: status, updatedAt: new Date() },
        // Un eliminado no vuelve por esta vía, tampoco si se borró mientras tanto.
        { where: { cliId, idStore, clState: { [Op.ne]: CLIENT_STATUS.DELETED } } }
      )

      return affected > 0
    } catch (e) {
      throw toError(e)
    }
  }

  async deleteIfUnreferenced(cliId: string, idStore: string): Promise<'deleted' | 'missing' | 'has-history' | 'has-open-orders'> {
    /** Deshace el borrado cuando el cliente sí tiene referencias. */
    class Referenced extends Error { constructor(readonly outcome: 'has-history' | 'has-open-orders') { super(outcome) } }
    try {
      return await models.Client.sequelize!.transaction(async transaction => {
        // Primero la escritura: bloquea la fila, y la venta que lleve este cliente espera o ve el borrado.
        const [affected] = await models.Client.schema(this.tenant).update(
          { clState: CLIENT_STATUS.DELETED, updatedAt: new Date() },
          { where: { cliId, idStore, clState: { [Op.ne]: CLIENT_STATUS.DELETED } }, transaction }
        )

        if (affected === 0) return 'missing' as const
        if (await this.countSalesReferencing(cliId, transaction) > 0) throw new Referenced('has-history')
        if (await this.countOpenOrdersReferencing(cliId, idStore, transaction) > 0) throw new Referenced('has-open-orders')

        return 'deleted' as const
      })
    } catch (e) {
      if (e instanceof Referenced) return e.outcome
      throw toError(e)
    }
  }

  async countSalesReferencing(cliId: string, transaction?: Transaction): Promise<number> {
    try {
      const sql = sequelizeSqlPort(removeTenantPrefix(this.tenant), transaction)
      let total = 0

      for (const sale of await partitionRouter.forRange(sql, 'sale', null, null)) {
        const [row] = await sql.query<{ n: number | string }>(`SELECT COUNT(*) AS "n" FROM ${sale} WHERE "clientId" = :cliId`, { cliId })

        total += Number(row?.n ?? 0)
      }

      return total
    } catch (e) {
      throw toError(e)
    }
  }

  /**
   * SQL plano: `table_sessions` y `pending_sales` no tienen modelo Sequelize registrado. El cliente de un pedido en
   * espera vive dentro de su carrito (JSON): el LIKE descarta los demás y la lectura del JSON confirma.
   */
  async countOpenOrdersReferencing(cliId: string, idStore: string, transaction?: Transaction): Promise<number> {
    try {
      const sql = sequelizeSqlPort(removeTenantPrefix(this.tenant), transaction)
      const [tabs] = await sql.query<{ n: number | string }>(`SELECT COUNT(*) AS "n" FROM ${sql.table('table_sessions')}
        WHERE "idStore" = :idStore AND "clientId" = :cliId AND "status" IN ('OPEN','PAYMENT_PENDING')`, { idStore, cliId })
      const parked = await sql.query<{ snapshot: string }>(`SELECT "snapshot" FROM ${sql.table('pending_sales')}
        WHERE "idStore" = :idStore AND "status" IN ('PENDING','IN_PROGRESS') AND "snapshot" LIKE :needle`, { idStore, needle: `%${cliId}%` })
      const carries = (snapshot: string): boolean => {
        try {
          const cart = JSON.parse(snapshot) as { values?: { cliId?: unknown } | null, customer?: { id?: unknown } | null }

          return cart.values?.cliId === cliId || cart.customer?.id === cliId
        } catch { return false }
      }

      return Number(tabs?.n ?? 0) + parked.filter(row => carries(row.snapshot)).length
    } catch (e) {
      throw toError(e)
    }
  }

  private statusCondition(status: ClientListQuery['status']): WhereOptions {
    // Clientes en borrado lógico (DELETED) nunca aparecen en listados.
    return status === 'active'
      ? { clState: { [Op.gt]: CLIENT_STATUS.INACTIVE } }
      : { clState: CLIENT_STATUS.INACTIVE }
  }

  private searchCondition(term: string): WhereOptions {
    return buildClientSearchCondition(term, models.Client.sequelize?.getDialect())
  }

  private sortOrder(sort: ClientListQuery['sort']): Order {
    switch (sort) {
      case 'oldest':
        return [['createdAt', 'ASC'], ['cliId', 'ASC']]
      case 'name':
        return [['clientName', 'ASC'], ['clientLastName', 'ASC'], ['cliId', 'ASC']]
      default:
        return [['createdAt', 'DESC'], ['cliId', 'DESC']]
    }
  }
}
