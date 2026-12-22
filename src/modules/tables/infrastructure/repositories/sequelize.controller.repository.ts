import type { FloorLayout } from '../../domain/floor-layout'
import { literal, QueryTypes, type Transaction } from 'sequelize'


import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import { Table } from '../../domain/entities/tables.entity'
import type { AssertNamesFree, TableRepository } from '../../domain/repositories/shopping.repository'
import { SequelizeTableModel } from '../db/sequelize/models/sequelize-table.model'
import { linksTableExists } from './sequelize-table-session.repository'

export class SequelizeTableRepository implements TableRepository {
  private readonly tenant: string = MigrationFolder.Public

  constructor(tenant: string) {
    this.tenant = tenant ?? MigrationFolder.Public
  }

  /**
   * Maps a persistence model into the domain entity.
   * @param model - Sequelize table model instance.
   * @returns The domain Table entity.
   */
  private toDomain(model: SequelizeTableModel): Table {
    return new Table(
      model.tableId,
      model.tableName,
      model.seats,
      model.section,
      model.tableState,
      model.createdAt,
      model.updatedAt
    )
  }

  /** A write on every table first: concurrent creations/renames wait here, then the names are read. */
  private async lockNames (transaction: Transaction, assertFree: AssertNamesFree): Promise<void> {
    const Model = models.Table.schema(this.tenant)
    await Model.update({ tableState: literal('"tableState"') as unknown as number }, { where: {}, transaction, silent: true })
    const rows = await Model.findAll({ attributes: ['tableId', 'tableName'], transaction })
    assertFree(rows.map(row => ({ tableId: String(row.tableId), tableName: String(row.tableName) })))
  }

  async createMany (tables: Table[], assertFree?: AssertNamesFree): Promise<Table[]> {
    const Model = models.Table.schema(this.tenant)
    const created = await models.Table.sequelize!.transaction(async transaction => {
      if (assertFree) await this.lockNames(transaction, assertFree)

      return Promise.all(tables.map(async table => Model.create({
        tableName: table.tableName,
        seats: table.seats,
        section: table.section,
        tableState: table.tableState,
        createdAt: new Date(),
        updatedAt: new Date()
      }, { transaction })))
    })

    return created.map(row => this.toDomain(row))
  }

  async findById (tableId: string): Promise<Table | null> {
    const row = await models.Table.schema(this.tenant).findOne({ where: { tableId } })

    return row ? this.toDomain(row) : null
  }

  async update (tableId: string, patch: Partial<Pick<Table, 'tableName' | 'seats' | 'section' | 'tableState'>>, assertFree?: AssertNamesFree): Promise<Table | null> {
    return models.Table.sequelize!.transaction(async transaction => {
      if (assertFree) await this.lockNames(transaction, assertFree)
      const row = await models.Table.schema(this.tenant).findOne({ where: { tableId }, transaction })
      if (!row) return null
      await row.update({ ...patch, updatedAt: new Date() }, { transaction })

      return this.toDomain(row)
    })
  }

  async deactivateIfFree (tableId: string): Promise<'ok' | 'busy' | 'missing'> {
    const sequelize = models.Table.sequelize!
    const pg = sequelize.getDialect() === 'postgres'
    const tables = pg ? `"${this.tenant}"."store_tables"` : `"${this.tenant}.store_tables"`
    const sessions = pg ? `"${this.tenant}"."table_sessions"` : `"${this.tenant}.table_sessions"`

    return sequelize.transaction(async transaction => {
      await sequelize.query(`UPDATE ${tables} SET "tableState"="tableState" WHERE "tableId"=:tableId`, { replacements: { tableId }, transaction })
      const found = await sequelize.query(`SELECT "tableId" FROM ${tables} WHERE "tableId"=:tableId`, { type: QueryTypes.SELECT, replacements: { tableId }, transaction })
      if (found.length === 0) return 'missing'
      const open = await sequelize.query(`SELECT 1 AS "x" FROM ${sessions} WHERE "tableId"=:tableId AND "status" IN ('OPEN','PAYMENT_PENDING') LIMIT 1`,
        { type: QueryTypes.SELECT, replacements: { tableId }, transaction })
      if (open.length > 0) return 'busy'
      // Joined to another table's tab ("unificar mesas"): it is serving that tab.
      const links = pg ? `"${this.tenant}"."table_session_tables"` : `"${this.tenant}.table_session_tables"`
      const hasLinks = await linksTableExists(async (sql, params) => await sequelize.query(sql, { type: QueryTypes.SELECT, replacements: params, transaction }) as Array<{ n?: unknown }>, links)
      const joined = !hasLinks ? [] : await sequelize.query(`SELECT 1 AS "x" FROM ${links} WHERE "tableId"=:tableId AND "unlinkedAt" IS NULL LIMIT 1`,
        { type: QueryTypes.SELECT, replacements: { tableId }, transaction })
      if (joined.length > 0) return 'busy'
      await sequelize.query(`UPDATE ${tables} SET "tableState"=0,"updatedAt"=CURRENT_TIMESTAMP WHERE "tableId"=:tableId`, { replacements: { tableId }, transaction })

      return 'ok'
    })
  }

  async hasActiveSession (tableId: string): Promise<boolean> {
    const sequelize = models.Table.sequelize!
    const table = sequelize.getDialect() === 'postgres' ? `"${this.tenant}"."table_sessions"` : `"${this.tenant}.table_sessions"`
    try {
      const rows = await sequelize.query(`SELECT 1 AS "x" FROM ${table} WHERE "tableId"=:tableId AND "status" IN ('OPEN','PAYMENT_PENDING') LIMIT 1`,
        { type: QueryTypes.SELECT, replacements: { tableId } })

      return rows.length > 0
    } catch {
      return false // Tenant without table sessions yet.
    }
  }

  async saveLayouts (entries: Array<{ tableId: string; layout: FloorLayout | null }>): Promise<void> {
    const sequelize = models.Table.sequelize!
    const table = sequelize.getDialect() === 'postgres' ? `"${this.tenant}"."store_tables"` : `"${this.tenant}.store_tables"`
    await sequelize.transaction(async transaction => {
      for (const entry of entries) {
        await sequelize.query(`UPDATE ${table} SET "floorLayout"=:layout,"updatedAt"=CURRENT_TIMESTAMP WHERE "tableId"=:tableId`,
          { replacements: { layout: entry.layout === null ? null : JSON.stringify(entry.layout), tableId: entry.tableId }, transaction })
      }
    })
  }

  async getAll(): Promise<Table[]> {
    try {
      const tables = await models.Table.schema(this.tenant).findAll()
      return tables.map((table) => { return this.toDomain(table) })
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }
}
