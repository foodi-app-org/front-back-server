/** @jest-environment node */
jest.mock('../../store-ids', () => ({ listStoreIds: async () => ['st-1', 'st-2'] }))
jest.mock('../umzug.config', () => ({ createUmzugMigrator: jest.fn() }))
jest.mock('../unique-index-check', () => ({ warnMissingUniqueIndexes: jest.fn(async () => []) }))
jest.mock('@shared/utils/logger.utils', () => ({ LogInfo: jest.fn(), LogWarning: jest.fn(), LogDanger: jest.fn() }))

import {
 isTenantSchemaOutdated, outdatedTenants, RETRY_BASE_MS, runTenantMigrations, stopOutdatedRetry
} from '../tenant-runner'
import { warnMissingUniqueIndexes } from '../unique-index-check'

const lockTimeout = () => Object.assign(new Error('lock timeout'), { parent: { code: '55P03' } })

afterEach(() => { stopOutdatedRetry(); jest.useRealTimers() })

describe('N30: tenants desactualizados y reintento en segundo plano', () => {
  it('un tenant fallido queda marcado; el reintento con backoff lo migra y lo desmarca', async () => {
    jest.useFakeTimers()
    const migrate = jest.fn(async (id: string) => { if (id === 'st-2') throw lockTimeout()

 return [] as string[] })
    const { failed } = await runTenantMigrations({ ignoreBootFlag: true, migrate })

    expect(failed).toEqual(['st-2'])
    expect(isTenantSchemaOutdated('st-2')).toBe(true)
    expect(isTenantSchemaOutdated('st-1')).toBe(false)
    // Primer reintento: sigue fallando → sigue marcado y se reprograma con el doble de espera.
    await jest.advanceTimersByTimeAsync(RETRY_BASE_MS)
    expect(migrate).toHaveBeenLastCalledWith('st-2')
    expect(outdatedTenants()).toEqual(['st-2'])
    migrate.mockImplementation(async () => [])
    await jest.advanceTimersByTimeAsync(RETRY_BASE_MS)
    expect(isTenantSchemaOutdated('st-2')).toBe(true)
    await jest.advanceTimersByTimeAsync(RETRY_BASE_MS)
    expect(isTenantSchemaOutdated('st-2')).toBe(false)
    expect(migrate.mock.calls.map(c => c[0])).toEqual(['st-1', 'st-2', 'st-2', 'st-2'])
  })

  it('N32: con RUN_TENANT_MIGRATIONS_ON_BOOT=false no migra pero igual chequea los UNIQUE críticos', async () => {
    const previous = process.env.RUN_TENANT_MIGRATIONS_ON_BOOT

    process.env.RUN_TENANT_MIGRATIONS_ON_BOOT = 'false'
    try {
      const migrate = jest.fn(async () => [] as string[])

      ;(warnMissingUniqueIndexes as jest.Mock).mockClear()
      await expect(runTenantMigrations({ migrate })).resolves.toEqual({ skipped: true, failed: [] })
      expect(migrate).not.toHaveBeenCalled()
      expect((warnMissingUniqueIndexes as jest.Mock).mock.calls).toEqual([['tenant_st-1'], ['tenant_st-2']])
    } finally {
      if (previous === undefined) delete process.env.RUN_TENANT_MIGRATIONS_ON_BOOT
      else process.env.RUN_TENANT_MIGRATIONS_ON_BOOT = previous
    }
  })
})
