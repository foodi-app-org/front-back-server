/** @jest-environment node */
import { randomUUID } from 'node:crypto'
import type { Sequelize, Transaction } from 'sequelize'

import { assertSandboxHost } from '../../cash_management/__tests__/support/tenant-sandbox'
import { channelRetryMs, GRACE_MS } from '../domain/notification-policy'

/**
 * Carreras del envío en PostgreSQL (READ COMMITTED), que SQLite no puede mostrar porque serializa
 * las escrituras. Solo con `TEST_DB=postgres` y `DATABASE_URL` (local); si no, se omite.
 * Monta solo las tablas que usa el módulo: la cadena completa de migraciones no corre hoy en PostgreSQL.
 */
const ENABLED = process.env.TEST_DB === 'postgres' && Boolean(process.env.DATABASE_URL)
const describePg = ENABLED ? describe : describe.skip

jest.setTimeout(60_000)

const STORE = '5b0a4c1e-7d32-4f86-9a11-2c3d4e5f6a7b'
const OWNER = '6c1b5d2f-8e43-4a97-8b22-3d4e5f6a7b8c'
const [STAGE_A, STAGE_B] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']
const DATABASE = `foodi_it_notices_${process.pid}_${Date.now().toString(36)}`

describePg('avisos de seguimiento — carreras en PostgreSQL', () => {
  let db: Sequelize
  let admin: Sequelize
  let tenant = ''
  let clientId = ''
  let counter = 0
  const now = () => Date.now() + GRACE_MS + 1000
  const repository = () => new (require('../infrastructure/repositories/sequelize-order-notifications.repository').SequelizeOrderNotificationsRepository)(STORE)
  const query = async <T>(sql: string, transaction?: Transaction): Promise<T[]> => (await db.query(sql, { transaction }))[0] as T[]
  const rowsOf = (ref: string) => query<{ id: string, status: string, reason: string | null }>(`SELECT "id","status","reason" FROM "${tenant}"."order_notifications" WHERE "pCodeRef"='${ref}' ORDER BY "createdAtMs"`)
  const setStage = (enabled: boolean) => repository().saveStage({ statusId: STAGE_A, enabled }, OWNER)
  /** El movimiento del tablero reducido a lo que ve este módulo: candado, columna, historial e intención. */
  const move = (ref: string, to: string, name: string) => db.transaction(async transaction => {
    const { sequelizeSqlPort } = require('@shared/infrastructure/persistence/partitioning')
    const { partitionRouter } = require('../../partitioning/main/partition-catalog')
    const { recordStageChange } = require('../infrastructure/repositories/record-stage-change')
    const sql = sequelizeSqlPort(STORE, transaction)
    const atMs = Date.now()

    await sql.exec(`UPDATE ${sql.table('sale_index')} SET "boardStatusId"=:to WHERE "pCodeRef"=:ref`, { to, ref })
    const [sale] = await sql.query(`SELECT "saleNo","partitionKey" FROM ${sql.table('sale_index')} WHERE "pCodeRef"=:ref`, { ref })

    await sql.exec(`INSERT INTO ${await partitionRouter.forKey(sql, 'sale_board_history', sale.partitionKey)} ("saleNo","fromStatusId","toStatusId","movedBy","atMs") VALUES (:saleNo,:from,:to,:by,:atMs)`,
      { saleNo: sale.saleNo, from: STAGE_A, to, by: OWNER, atMs })

    return recordStageChange(STORE, sql, transaction, { pCodeRef: ref, saleNo: Number(sale.saleNo), partitionKey: sale.partitionKey, fromStatusId: STAGE_A, toStatusId: to, toStatusName: name, operational: true, actorId: OWNER, atMs })
  })
  const pending = async (): Promise<{ ref: string, id: string }> => {
    const ref = `PG-${++counter}`

    await require('../../status_order/__tests__/support/seed-sale').seedSale(STORE, { pCodeRef: ref, idStatus: STAGE_B, clientId, totalProductsPrice: 1000, netTotal: 1000 })
    await move(ref, STAGE_A, 'EN PROCESO')
    const [{ id }] = await rowsOf(ref)

    return { ref, id }
  }
  /** Espera a que `count` sentencias estén detenidas en un candado. */
  const blocked = async (count = 1): Promise<void> => {
    for (let i = 0; i < 100; i++) {
      const [{ n }] = (await admin.query(`SELECT count(*)::int AS "n" FROM pg_stat_activity WHERE datname='${DATABASE}' AND wait_event_type='Lock'`))[0] as Array<{ n: number }>

      if (n >= count) return
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    throw new Error('Nadie quedó esperando el candado')
  }

  beforeAll(async () => {
    const url = new URL(String(process.env.DATABASE_URL))

    assertSandboxHost(url)
    const { Sequelize: SequelizeCtor } = require('sequelize') as typeof import('sequelize')

    admin = new SequelizeCtor(url.toString(), { dialect: 'postgres', logging: false })
    await admin.query(`CREATE DATABASE "${DATABASE}"`)
    Object.assign(process.env, {
      DIALECT_DB: 'postgres', HOST_DB: url.hostname, PORT_DB: url.port || '5432', NAME_DB: DATABASE, USE_SSL_CONNECTION: 'false',
      USER_DB: decodeURIComponent(url.username), PASS_DB: decodeURIComponent(url.password), POS_DB_ISOLATION_PG_DATABASE: DATABASE
    })
    db = require('@shared/infrastructure/db/sequelize/sequelize.connect').default()
    const { models } = require('@shared/infrastructure/db/sequelize/orm/models')

    tenant = require('@shared/utils/tenant.utils').getTenantName(STORE)
    await db.sync()
    const qi = db.getQueryInterface()

    await qi.createSchema(tenant)
    await models.StatusOrderTypes.schema(tenant).sync()
    await models.Client.schema(tenant).sync()
    for (const path of [
      '../../partitioning/infrastructure/db/sequelize/migrations/ddl/20261207180000-partition-registry',
      '../../status_order/infrastructure/db/sequelize/migrations/ddl/20261208090000-sale-index',
      '../../status_order/infrastructure/db/sequelize/migrations/ddl/20261213100000-sale-index-board-rank',
      '../../sales/infrastructure/db/sequelize/migrations/dml/20261208160000-sale-totals',
      '../../sales_cancellations/infrastructure/db/sequelize/migrations/ddl/20261118070000-create-sale-cancellation-operations',
      '../infrastructure/db/sequelize/migrations/ddl/20261224210000-order-notifications',
      '../infrastructure/db/sequelize/migrations/ddl/20261224220000-order-notification-optout-history'
    ]) await require(path).up(qi, tenant)
    await models.User.schema('public').create({ id: OWNER, email: 'o@test.local', name: 'O' })
    await models.Store.schema('public').create({ idStore: STORE, id: OWNER, storeName: 'Tienda', deliveryTimeMinutes: 30, emailStore: 't@test.local', storePhone: '3000000000' })
    for (const [idStatus, name, state] of [[STAGE_A, 'EN PROCESO', 2], [STAGE_B, 'LISTOS', 3]]) {
      await models.StatusOrderTypes.schema(tenant).create({ idStatus, idStore: STORE, name, state, priority: state, active: true, description: name, color: '#000', backgroundColor: '#fff', createdAt: new Date(), updatedAt: new Date() })
    }
    const client = await models.Client.schema(tenant).create({ idStore: STORE, clientName: 'Ana', clientLastName: '', clientNumber: '3001234567', clState: 1, gender: 1, ccClient: randomUUID(), email: 'c@test.local', default: false })

    clientId = client.get('cliId')
    await repository().setEnabled(true, OWNER, (stages: Array<{ statusId: string }>) => stages.map(stage => ({ statusId: stage.statusId, enabled: true, template: null })))
  })
  afterAll(async () => {
    await db?.close()
    await admin?.query(`DROP DATABASE IF EXISTS "${DATABASE}"`)
    await admin?.close()
  })
  beforeEach(() => setStage(true))

  it('«No avisar» confirmado mientras se reclama el aviso detiene el envío', async () => {
    const { ref, id } = await pending()
    const cancelling = await db.transaction()

    await query(`UPDATE "${tenant}"."order_notifications" SET "status"='SKIPPED',"reason"='USER' WHERE "id"='${id}' AND "status"='PENDING'`, cancelling)
    const claim = repository().claim(id, false, now())

    await blocked()
    await cancelling.commit()
    expect(await claim).toEqual({ kind: 'BUSY' })
    expect(await rowsOf(ref)).toMatchObject([{ status: 'SKIPPED', reason: 'USER' }])
  })

  it('apagar la etapa mientras se guarda un envío fallido: no vuelve a la cola, gane quien gane', async () => {
    for (const settingsFirst of [true, false]) {
      const { ref, id } = await pending()

      expect((await repository().claim(id, false, now())).kind).toBe('SEND')
      const holder = await db.transaction()

      await query(`SELECT "id" FROM "${tenant}"."order_notifications" WHERE "id"='${id}' FOR UPDATE`, holder)
      const off = () => setStage(false)
      const complete = () => repository().complete(id, { status: 'PENDING', reason: 'SERVICE_DOWN', retryInMs: 0 }, now())
      const first = settingsFirst ? off() : complete()

      await blocked(1)
      const second = settingsFirst ? complete() : off()

      await blocked(2)
      await holder.commit()
      await Promise.all([first, second])
      await setStage(true)
      expect(await rowsOf(ref)).toMatchObject([{ status: 'SKIPPED', reason: 'SETTINGS_OFF' }])
    }
  })

  it('un movimiento simultáneo al resultado fallido lo deja obsoleto', async () => {
    const { ref, id } = await pending()

    expect((await repository().claim(id, false, now())).kind).toBe('SEND')
    await Promise.all([move(ref, STAGE_B, 'LISTOS'), repository().complete(id, { status: 'PENDING', reason: 'SERVICE_DOWN', retryInMs: 0 }, now())])
    await move(ref, STAGE_A, 'EN PROCESO')
    expect((await repository().claim(id, false, now())).kind).not.toBe('SEND')
    expect((await rowsOf(ref)).map(row => row.status)).toEqual(['OBSOLETE', 'OBSOLETE', 'PENDING'])
  })

  it('dos avisos manuales simultáneos del mismo pedido: solo uno queda por salir', async () => {
    const { ref } = await pending()
    const add = (key: string) => repository().addManual({ dedupeKey: key, pCodeRef: ref, stageId: STAGE_A, stageName: 'En proceso', actorId: OWNER, message: 'Hola', recipientTail: '4567', nowMs: Date.now() })

    await Promise.all([add(`manual:${ref}-1`), add(`manual:${ref}-2`)])
    // El automático y uno de los manuales se retiran; sale el otro.
    expect((await rowsOf(ref)).map(row => `${row.status}:${row.reason}`).sort()).toEqual(['PENDING:null', 'SKIPPED:REPLACED', 'SKIPPED:REPLACED'])
  })

  it('dos personas activan los avisos por primera vez a la vez: ninguna falla', async () => {
    await query(`DELETE FROM "${tenant}"."order_notification_settings"`)
    await query(`DELETE FROM "${tenant}"."order_notification_stages"`)
    const holder = await db.transaction()
    const activate = () => repository().setEnabled(true, OWNER, (stages: Array<{ statusId: string }>) => stages.map(stage => ({ statusId: stage.statusId, enabled: true, template: null })))

    // Permite leer y detiene las escrituras: las dos leen «sin configurar».
    await query(`LOCK TABLE "${tenant}"."order_notification_settings" IN SHARE MODE`, holder)
    const both = Promise.all([activate(), activate()])

    await blocked(2)
    await holder.commit()
    await both
    expect((await repository().settings()).stages).toHaveLength(2)
  })

  it('sin WhatsApp, la espera sale de la edad del aviso más reciente (BIGINT llega como texto)', async () => {
    const [old, recent] = [await pending(), await pending()]
    const at = now()

    await query(`UPDATE "${tenant}"."order_notifications" SET "createdAtMs"="createdAtMs" - 1800000 WHERE "id"='${old.id}'`)
    expect(await repository().deferDue(at, channelRetryMs, 'NOT_CONNECTED')).toEqual(expect.arrayContaining([old.ref, recent.ref]))
    const rows = await query<{ nextAttemptAtMs: string }>(`SELECT "nextAttemptAtMs" FROM "${tenant}"."order_notifications" WHERE "id" IN ('${old.id}','${recent.id}')`)

    expect(rows.map(row => Number(row.nextAttemptAtMs))).toEqual([at + 3_000, at + 3_000])
    expect(await repository().deferDue(at + 3_000, channelRetryMs, 'NOT_CONNECTED')).toEqual([])
  })

  it('un fallo de SQL al registrar el aviso no aborta el movimiento', async () => {
    const { ref } = await pending()

    await query(`ALTER TABLE "${tenant}"."order_notifications" RENAME COLUMN "stageName" TO "otro"`)
    try { expect(await move(ref, STAGE_B, 'LISTOS')).toBeNull() } finally { await query(`ALTER TABLE "${tenant}"."order_notifications" RENAME COLUMN "otro" TO "stageName"`) }
    expect((await repository().order(ref)).stageId).toBe(STAGE_B)
  })

  it('la migración de bajas conserva las filas anteriores y es repetible', async () => {
    const migration = require('../infrastructure/db/sequelize/migrations/ddl/20261224220000-order-notification-optout-history')
    const qi = db.getQueryInterface()

    await migration.down(qi, tenant)
    await query(`INSERT INTO "${tenant}"."order_notification_optouts" ("clientId","updatedBy","updatedAtMs") VALUES ('${clientId}','${OWNER}',1)`)
    await migration.up(qi, tenant); await migration.up(qi, tenant)
    expect(await query(`SELECT "optedOut" FROM "${tenant}"."order_notification_optouts"`)).toEqual([{ optedOut: true }])
    await repository().setOptOut(clientId, false, OWNER)
    expect(await query(`SELECT "optedOut" FROM "${tenant}"."order_notification_optouts"`)).toEqual([{ optedOut: false }])
  })
})
