/** @jest-environment node */
const mockListStoreIds = jest.fn()
const mockUp = jest.fn()

jest.mock('../../store-ids', () => ({ listStoreIds: () => mockListStoreIds() }))
jest.mock('../umzug.config', () => ({ createUmzugMigrator: jest.fn(async () => ({ up: () => mockUp() })) }))
jest.mock('@shared/utils/logger.utils', () => ({ LogInfo: jest.fn(), LogWarning: jest.fn(), LogDanger: jest.fn() }))

import { runTenantMigrationsCli } from '../tenant-cli'
import { runTenantMigrations } from '../tenant-runner'

/** H8/H9: el CLI falla si alguna tienda falla e ignora la bandera de arranque; el arranque sigue tolerante. */
describe('tenant migrations CLI', () => {
  const flag = process.env.RUN_TENANT_MIGRATIONS_ON_BOOT

  beforeEach(() => {
    mockListStoreIds.mockResolvedValue(['st-1', 'st-2'])
    mockUp.mockReset().mockResolvedValue([])
    delete process.env.RUN_TENANT_MIGRATIONS_ON_BOOT
  })
  afterAll(() => { if (flag === undefined) delete process.env.RUN_TENANT_MIGRATIONS_ON_BOOT; else process.env.RUN_TENANT_MIGRATIONS_ON_BOOT = flag })

  it('todas migran: exit 0', async () => {
    expect(await runTenantMigrationsCli()).toBe(0)
    expect(mockUp).toHaveBeenCalledTimes(2)
  })

  it('una tienda falla: sigue con las demás y exit 1', async () => {
    mockUp.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce([])
    expect(await runTenantMigrationsCli()).toBe(1)
    expect(mockUp).toHaveBeenCalledTimes(2)
  })

  it('el arranque tolera el fallo: no lanza y devuelve las tiendas fallidas', async () => {
    mockUp.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce([])
    await expect(runTenantMigrations()).resolves.toEqual({ skipped: false, failed: ['st-1'] })
  })

  it('RUN_TENANT_MIGRATIONS_ON_BOOT=false: el arranque no migra, el CLI sí', async () => {
    process.env.RUN_TENANT_MIGRATIONS_ON_BOOT = 'false'
    await expect(runTenantMigrations()).resolves.toEqual({ skipped: true, failed: [] })
    expect(mockUp).not.toHaveBeenCalled()
    expect(await runTenantMigrationsCli()).toBe(0)
    expect(mockUp).toHaveBeenCalledTimes(2)
  })
})
