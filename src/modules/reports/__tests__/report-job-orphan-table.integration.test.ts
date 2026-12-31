/** @jest-environment node */
import { QueryTypes } from 'sequelize'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Un comercio eliminado no debe reaparecer como `tenant_<id>.report_jobs`: el repositorio de
 * reportes solo recrea su tabla cuando el comercio sigue existiendo.
 */
const STORE = 'store-report-orphan-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-report-orphan' })

jest.setTimeout(180_000)

describe('report_jobs y comercios eliminados — integración SQLite', () => {
  const load = () => require('../infrastructure/repositories/sequelize-report-job.repository') as typeof import('../infrastructure/repositories/sequelize-report-job.repository')
  const tables = async (prefix: string): Promise<string[]> =>
    (await sandbox.db.connect().query('SELECT name FROM sqlite_master WHERE type = \'table\' AND name LIKE :like', {
      type: QueryTypes.SELECT, replacements: { like: `${prefix}.%` }
    }) as Array<{ name: string }>).map(row => row.name)

  beforeAll(() => sandbox.setup())
  afterAll(() => sandbox.teardown())

  it('no crea ninguna tabla para un comercio que no existe', async () => {
    const { SequelizeReportJobRepository, ReportStoreNotFoundError } = load()
    const ghost = 'tenant_comercio-eliminado'
    const repo = new SequelizeReportJobRepository(ghost)

    await expect(repo.findRecentByUser('alguien', 5)).rejects.toBeInstanceOf(ReportStoreNotFoundError)
    await expect(repo.claimNextPending()).rejects.toMatchObject({ code: 'REPORT_STORE_NOT_FOUND' })
    expect(await tables(ghost)).toEqual([])
  })

  it('sigue recreando la tabla de un comercio existente que no la tiene', async () => {
    const { SequelizeReportJobRepository } = load()
    const tenant = sandbox.db.tenant

    await sandbox.db.connect().query(`DROP TABLE IF EXISTS "${tenant}.report_jobs"`)
    expect(await tables(tenant)).not.toContain(`${tenant}.report_jobs`)

    await expect(new SequelizeReportJobRepository(tenant).findRecentByUser('alguien', 5)).resolves.toEqual([])
    expect(await tables(tenant)).toContain(`${tenant}.report_jobs`)
  })
})
