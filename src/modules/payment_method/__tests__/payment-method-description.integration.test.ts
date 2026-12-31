/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Bases creadas antes de `payment_methods.description`: la DDL original no se
 * vuelve a ejecutar, así que la columna falta. Lecturas del repositorio con
 * columnas explícitas y reparación del esquema de caja (precedente financialKind).
 */
const STORE = 'store-pm-description'
const sandbox = createTenantSandbox(STORE, { id: 'owner-pm-description' })

jest.setTimeout(120_000)

const health = () => require('../../cash_management/infrastructure/db/sequelize/migrations/cash-schema-health') as typeof import('../../cash_management/infrastructure/db/sequelize/migrations/cash-schema-health')
const port = () => require('../../cash_management/infrastructure/db/sequelize/migrations/cash-migration-port') as typeof import('../../cash_management/infrastructure/db/sequelize/migrations/cash-migration-port')

describe('payment_methods.description en bases ya creadas', () => {
  beforeAll(() => sandbox.setup())
  afterAll(() => sandbox.teardown())

  const db = () => sandbox.db.connect()
  const run = <T>(fn: (p: ReturnType<ReturnType<typeof port>['schemaPort']>, d: ReturnType<ReturnType<typeof port>['cashDialect']>) => Promise<T>) =>
    db().transaction(async (tx: unknown) => fn(port().schemaPort(db(), tx as never), port().cashDialect(db())))

  beforeAll(async () => {
    // Simula la base vieja: tabla creada antes de que PaymentMethodColumns tuviera description.
    if (process.env.DIALECT_DB !== 'sqlite') return
    await db().query(`ALTER TABLE "${sandbox.db.tenant}.payment_methods" DROP COLUMN "description"`)
  })

  it('el repositorio lista y lee medios de pago sin pedir description', async () => {
    const { SequelizePaymentMethodRepository } = require('../infrastructure/repositories/sequelize.controller.repository')
    const repo = new SequelizePaymentMethodRepository(sandbox.db.tenant)
    const all = await repo.getAll()

    expect(all.length).toBeGreaterThan(0)
    const one = await repo.getOneById(all[0].payId)

    expect(one).toMatchObject({ payId: all[0].payId, name: all[0].name })
    expect(one).not.toHaveProperty('description')
  })

  it('el health check reporta la columna, la reparación no la trata como prerrequisito y descriptionDDL la agrega', async () => {
    if (process.env.DIALECT_DB !== 'sqlite') return
    const tenant = sandbox.db.tenant
    const before = await run((p, d) => health().inspectCashSchema(p, d, tenant))

    expect(before.missingColumns).toEqual(['payment_methods.description'])
    expect(before.ready).toBe(false)

    // Tras el cutover del historial de ventas (20261208100000) orders_statuses ya no existe: repairCashSchema
    // aborta por ese prerrequisito, nunca por description (reparable igual que financialKind).
    await expect(run((p, d) => health().repairCashSchema(p, d, tenant))).rejects.toThrow(/^CASH_PREREQUISITES_MISSING: orders_statuses$/)

    const { descriptionDDL } = require('../../cash_management/infrastructure/db/sequelize/migrations/cash-schema') as typeof import('../../cash_management/infrastructure/db/sequelize/migrations/cash-schema')

    await run((p, d) => p.exec(descriptionDDL(d, tenant)))
    const after = await run((p, d) => health().inspectCashSchema(p, d, tenant))

    expect(after.missingColumns).toEqual([])

    const rows = await run(p => p.query<{ description: string | null }>(`SELECT "description" FROM "${tenant}.payment_methods" WHERE "state"='active'`))

    expect(rows.length).toBeGreaterThan(0)
    // Columna real (NULL), no el literal "description" que SQLite devuelve con comillas dobles sin columna.
    expect(rows.every(r => r.description === null)).toBe(true)
  })
})
