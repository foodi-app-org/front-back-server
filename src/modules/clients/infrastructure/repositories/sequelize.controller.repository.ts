import { removeTenantPrefix } from '@shared/utils/tenant.utils'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'
import { partitionRouter } from '@modules/partitioning/main/partition-catalog'
import { Op, fn, col, type WhereOptions, type Order } from 'sequelize'

import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import { GenericService } from '../../../../shared/infrastructure/persistence'
import {
  Clients,
  ClientListQuery,
  ClientListResult,
  ClientProfilePatch,
  ClientStatus,
  ClientStatusCounts,
  ClientsPagination,
  CLIENT_STATUS
} from '../../domain/entities/clients.entity'
import { ClientsRepository } from '../../domain/repositories/clients.repository'
import { ClientsStateEnum, type SequelizeClientModel } from '../db/sequelize/models/sequelize-table.model'
import { buildClientSearchCondition, normalizeSearchTerm } from './search-term'
import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'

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
        { where: { cliId, idStore } }
      )
      return affected > 0
    } catch (e) {
      throw toError(e)
    }
  }

  async countSalesReferencing(cliId: string): Promise<number> {
    try {
      const sql = sequelizeSqlPort(removeTenantPrefix(this.tenant))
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
