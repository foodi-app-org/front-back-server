import { LogDanger, LogInfo } from '@shared/utils/logger.utils'

import { runTenantMigrations } from './tenant-runner'

/**
 * CLI of the modern tenant runner (`npm run migration:tenants:run`): applies the
 * pending tenant migrations to every existing store, the same as the server does
 * on boot. Replaces the legacy babel-node `src/api/lib/utils/migrate-tenants.js`.
 * Unlike the boot, it ignores RUN_TENANT_MIGRATIONS_ON_BOOT and fails (exit 1)
 * when any store fails, so CI never goes green with a broken migration.
 *
 * @returns Process exit code: 0 when every store migrated, 1 otherwise.
 */
export async function runTenantMigrationsCli (): Promise<number> {
  try {
    const { failed } = await runTenantMigrations({ ignoreBootFlag: true })

    if (failed.length > 0) {
      LogDanger(`❌ Tenant migrations failed in ${failed.length} store(s): ${failed.join(', ')}`)

      return 1
    }
    LogInfo('✅ Tenant migrations applied.')

    return 0
  } catch (error) {
    LogDanger(`❌ Tenant migration failed: ${(error as Error).message}`)

    return 1
  }
}

if (require.main === module) {
  // runTenantMigrationsCli captura sus errores y devuelve el código de salida; no puede rechazar.
  void runTenantMigrationsCli().then(code => process.exit(code))
}
