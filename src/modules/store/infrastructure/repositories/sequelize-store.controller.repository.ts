import { randomUUID } from 'node:crypto'

import { QueryTypes } from 'sequelize'

import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import connect from '../../../../shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '../../../../shared/utils/tenant.utils'
import { SequelizeTemporarySessionModel } from '../../../auth/infrastructure/db/sequelize/models/sequelize-session-audit.models'
import { forgetTemporarySession } from '../../../auth/infrastructure/services/temporary-session.guard'
import { SequelizeEmployeeAccessCodeModel } from '../../../employees/infrastructure/db/sequelize/models/sequelize-employee-access.model'
import { SequelizePendingInvitationModel } from '../../../employees/infrastructure/db/sequelize/models/sequelize-pending-invitation.model'
import { SequelizeStoreMembershipModel } from '../../../employees/infrastructure/db/sequelize/models/sequelize-store-membership.model'
import { SequelizeUserModel } from '../../../user/infrastructure/db/sequelize/models/sequelize-user.model'
import { Store } from '../../domain/entities/store.entity'
import { StoreRepository } from '../../domain/repositories/store.repository'
import { PENDING_SCHEMA_DROPS_TABLE } from '../db/sequelize/migrations/public/ddl/20261201120000-create-pending-schema-drops'

export class SequelizeStoreRepository implements StoreRepository {
  private readonly tenant: string = MigrationFolder.Public

  constructor(tenant: string) {
    this.tenant = tenant ?? MigrationFolder.Public
  }

  async create(store: Store): Promise<Store | null> {
    try {
      const created = await models.Store.schema(this.tenant).create({
        ...store,
        createdAt: new Date()
      })

      return created
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  /**
   * Finds a store by its email.
   *
   * @param {string} email - The store email to search for.
   * @returns {Promise<Store | null>} The store if found, or null.
   */
  async findByEmail(email: string): Promise<Store | null> {
    try {
      const store = await models.Store.schema(this.tenant).findOne({
        where: { emailStore: String(email) },
        raw: true
      })

      return store ? store as Store : null
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  /**
 * Finds a store by its email.
 *
 * @param {string} id - The store id to search for.
 * @returns {Promise<Store | null>} The store if found, or null.
 */
  async findById(id: string): Promise<Store | null> {
    const store = await models.Store.schema(this.tenant).findOne({
      where: { idStore: id },
      raw: true
    })

    return store ? store as Store : null
  }

  /**
   * Finds a store by its user id.
   *
   * @param {string} id - The user id to search for.
   * @returns {Promise<Store | null>} The store if found, or null.
   */
  async findByUserId(id: string): Promise<Store | null> {
    const store = await models.Store.schema(this.tenant).findOne({
      where: { id }
    })

    return store ? store as Store : null
  }

  async update(id: string, updateData: Partial<Store>): Promise<Store | null> {
    try {
      // Scope the UPDATE to the same schema this repo instance reads from
      // (`findById` uses `.schema(this.tenant)`). Keeping read and write on the
      // same schema is what makes logo/banner persistence consistent: the
      // logo/banner use-cases are now wired to a PUBLIC-schema repo (see the
      // store services factory), matching `getStore`.
      const [updated] = await models.Store.schema(this.tenant).update(updateData, {
        where: { idStore: id }
      })

      return updated === 1 ? (await this.findById(id)) : null
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  async updateScheduleOpenAll(id: string, openAll: boolean): Promise<Store | null> {
    try {
      // `getStore` reads the public schema (StoreServicesPublic) while the
      // tenant modules read their own schema: writing only one of them made
      // «Abierto 24/7» revert on reload. Both rows change in one transaction.
      const schemas = Array.from(new Set([this.tenant, MigrationFolder.Public]))
      const updated = await connect().transaction(async (transaction) => {
        let tenantRows = 0

        for (const schema of schemas) {
          const [rows] = await models.Store.schema(schema).update({ scheduleOpenAll: openAll }, {
            where: { idStore: id },
            transaction
          })

          if (schema === this.tenant) tenantRows = rows
        }

        return tenantRows
      })

      return updated ? (await this.findById(id)) : null
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  async updateDeliveryTime(id: string, minutes: number): Promise<Store | null> {
    try {
      const [updated] = await models.Store.schema(this.tenant).update(
        { deliveryTimeMinutes: minutes },
        { where: { idStore: id } }
      )

      return updated ? (await this.findById(id)) : null
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  async updateDailyGoal(id: string, dailyGoal: number): Promise<Store | null> {
    try {
      const [updated] = await models.Store.schema(this.tenant).update(
        { dailyGoal },
        { where: { idStore: id } }
      )

      return updated ? (await this.findById(id)) : null
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(e.message)
      }
      throw new Error(String(e))
    }
  }

  /**
   * Permanently deletes a store (tenant) and all of its data.
   *
   * Steps (wrapped in a single transaction for the public-schema deletes):
   *  1. DROP the tenant schema (`tenant_<idStore>`) with CASCADE, removing every
   *     table and record that belongs to the tenant.
   *  2. Delete the store row from the public `stores` table.
   *  3. Delete the associated user row from the public `users` table
   *     (linked through `users.idStore`).
   *
   * @param idStore - UUID of the store/tenant to delete.
   * @returns Count of public rows removed.
   */
  /**
   * Deletes a store and everything bound to it, never the people:
   *  - the tenant schema (Postgres) or its `tenant_<id>.*` tables (SQLite,
   *    where dropSchema is a no-op);
   *  - the public store row and every public row scoped to the store
   *    (memberships index, pending invitations, temporary sessions, QR access
   *    codes);
   *  - accounts are only DETACHED (`idStore = NULL`). Deleting them used to
   *    erase the owner's account even when it was an employee elsewhere or
   *    linked to other accounts (identities, tokens and links left orphaned).
   * `usersDeleted` is kept for API compatibility and is always 0.
   */
  async deleteStoreCompletely(idStore: string): Promise<{ storesDeleted: number; usersDeleted: number; schemaDropPending?: boolean }> {
    if (!idStore) {
      throw new Error('idStore is required to delete a store')
    }

    const sequelize = connect()
    const tenantName = getTenantName(idStore)

    try {
      // D6: primero lo público en UNA transacción y después el schema del tenant (DDL, fuera de la
      // tx). Si la tx falla no se ha borrado nada; si el DROP falla tras el commit queda solo un
      // schema sin tienda (sin datos alcanzables), que se reporta como TENANT_SCHEMA_DROP_PENDING.
      const temporarySessionIds = (await SequelizeTemporarySessionModel.schema(MigrationFolder.Public).findAll({
        attributes: ['id'], where: { idStore }, raw: true
      }).catch(() => []) as Array<{ id: string }>).map(row => row.id)
      // Dependents first (foreign keys), the store row last.
      const storesDeleted = await sequelize.transaction(async (transaction) => {
        await SequelizeUserModel.schema(MigrationFolder.Public).update(
          { idStore: null } as never,
          { where: { idStore }, transaction }
        )

        for (const model of [
          SequelizeStoreMembershipModel,
          SequelizePendingInvitationModel,
          SequelizeTemporarySessionModel,
          SequelizeEmployeeAccessCodeModel
        ]) {
          await (model as typeof SequelizeStoreMembershipModel).schema(MigrationFolder.Public).destroy({ where: { idStore }, transaction })
        }

        return await models.Store.schema(MigrationFolder.Public).destroy({ where: { idStore }, transaction })
      })

      // Temporary sessions are cached for a few seconds: drop them now.
      temporarySessionIds.forEach(forgetTemporarySession)

      try {
        await dropTenant(sequelize, tenantName)
      } catch (cause) {
        // D6: la tienda ya no existe (commit hecho); el schema huérfano queda registrado en
        // public.pending_schema_drops para reintentar el DROP. No se propaga como error al usuario.
        await recordPendingSchemaDrop(sequelize, tenantName, idStore, cause)

        return { storesDeleted, usersDeleted: 0, schemaDropPending: true }
      }

      return { storesDeleted, usersDeleted: 0 }
    } catch (e) {
      if (e instanceof Error) {
        throw new Error(`Failed to delete store ${idStore}: ${e.message}`)
      }
      throw new Error(String(e))
    }
  }
}

/**
 * D6: registra (o actualiza) el schema cuyo DROP falló tras borrar la tienda. Si ni siquiera se
 * puede registrar, queda en el log de error con el tenant para limpieza manual.
 */
const recordPendingSchemaDrop = async (
  sequelize: ReturnType<typeof connect>,
  tenantName: string,
  idStore: string,
  cause: unknown
): Promise<void> => {
  const lastError = (cause instanceof Error ? cause.message : String(cause)).slice(0, 2000)
  const table = { tableName: PENDING_SCHEMA_DROPS_TABLE, schema: MigrationFolder.Public }

  try {
    await sequelize.transaction(async transaction => {
      const qi = sequelize.getQueryInterface()

      await qi.bulkDelete(table, { tenantName }, { transaction })
      const now = new Date()

      await qi.bulkInsert(table, [{ id: randomUUID(), tenantName, idStore, lastError, attempts: 1, createdAt: now, updatedAt: now }], { transaction })
    })
  } catch (error) {
    console.error('[store] pending schema drop not recorded', { tenantName, idStore, lastError, error: error instanceof Error ? error.message : String(error) })
  }
}
/**
 * Drops a tenant. Postgres: the schema (CASCADE). SQLite has no schemas; the
 * tenant lives in tables named `<tenant>.<table>`, dropped one by one.
 */
const dropTenant = async (sequelize: ReturnType<typeof connect>, tenantName: string): Promise<void> => {
  if (sequelize.getDialect() !== 'sqlite') {
    await sequelize.dropSchema(tenantName, { cascade: true, logging: false } as never)

    return
  }

  const [tables] = await sequelize.query(
    'SELECT name FROM sqlite_master WHERE type = \'table\' AND substr(name, 1, :length) = :prefix',
    { replacements: { prefix: `${tenantName}.`, length: tenantName.length + 1 }, logging: false }
  ) as [Array<{ name: string }>, unknown]
  // Tenant tables reference each other: drop them with FK checks paused
  // (PRAGMA foreign_keys cannot change inside a transaction, none is open).
  const [pragma] = await sequelize.query<{ foreign_keys: number }>('PRAGMA foreign_keys', { type: QueryTypes.SELECT, logging: false })
  const previous = Number(pragma?.foreign_keys ?? 0) === 1 ? 'ON' : 'OFF'

  await sequelize.query('PRAGMA foreign_keys = OFF', { logging: false })
  try {
    for (const { name } of tables) {
      await sequelize.query(`DROP TABLE IF EXISTS "${name.replace(/"/g, '""')}"`, { logging: false })
    }
  } finally {
    await sequelize.query(`PRAGMA foreign_keys = ${previous}`, { logging: false })
  }
}
