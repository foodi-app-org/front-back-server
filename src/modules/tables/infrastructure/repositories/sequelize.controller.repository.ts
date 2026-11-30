import type { FloorLayout } from '../../domain/floor-layout'
import { QueryTypes } from 'sequelize'


import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import { Table } from '../../domain/entities/tables.entity'
import { TableRepository } from '../../domain/repositories/shopping.repository'
import { SequelizeTableModel } from '../db/sequelize/models/sequelize-table.model'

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

  async createMany (tables: Table[]): Promise<Table[]> {
    const Model = models.Table.schema(this.tenant)
    const created = await models.Table.sequelize!.transaction(async transaction =>
      Promise.all(tables.map(async table => Model.create({
        tableName: table.tableName,
        seats: table.seats,
        section: table.section,
        tableState: table.tableState,
        createdAt: new Date(),
        updatedAt: new Date()
      }, { transaction }))))

    return created.map(row => this.toDomain(row))
  }

  async findById (tableId: string): Promise<Table | null> {
    const row = await models.Table.schema(this.tenant).findOne({ where: { tableId } })

    return row ? this.toDomain(row) : null
  }

  async update (tableId: string, patch: Partial<Pick<Table, 'tableName' | 'seats' | 'section' | 'tableState'>>): Promise<Table | null> {
    const row = await models.Table.schema(this.tenant).findOne({ where: { tableId } })
    if (!row) return null
    await row.update({ ...patch, updatedAt: new Date() })

    return this.toDomain(row)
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
