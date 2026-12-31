import { LogInfo, LogWarning } from '@shared/utils/logger.utils'
import { getTenantName } from '@shared/utils/tenant.utils'

import { listStoreIds } from '../store-ids'
import { createUmzugMigrator } from './umzug.config'
import { warnMissingUniqueIndexes } from './unique-index-check'

/**
 * Applies pending tenant migrations to EXISTING stores (until now they only
 * ran when a store was created). Idempotent: each tenant tracks what it already
 * applied in its own meta table, so only new migrations run. Stores are
 * processed one by one; a failing store is logged and does not stop the rest.
 * Disable on boot with RUN_TENANT_MIGRATIONS_ON_BOOT=false; the CLI passes
 * `ignoreBootFlag` because that flag only concerns the server boot.
 *
 * @returns The ids of the stores whose migration failed (boot only logs them;
 *   the CLI exits non-zero) and whether the run was skipped by the boot flag.
 */
/**
 * N30 (lote 5): tenants cuya última corrida de migraciones falló (p. ej. `withLockRetry` agotó los intentos de
 * una migración de columnas). Mientras estén aquí, el modelo declara columnas que su base quizá no tiene:
 * el registro de venta los rechaza con TENANT_SCHEMA_OUTDATED (register-sale.factory) en vez de un error SQL.
 * Solo vive en memoria de este proceso: con RUN_TENANT_MIGRATIONS_ON_BOOT=false el servidor no migra ni marca
 * nada y el responsable es el CLI (`npm run migration:tenants:run`) antes de desplegar.
 */
const outdated = new Set<string>()

export const isTenantSchemaOutdated = (idStore: string): boolean => outdated.has(String(idStore))
export const outdatedTenants = (): string[] => [...outdated]
export const TENANT_SCHEMA_OUTDATED = 'TENANT_SCHEMA_OUTDATED: el comercio está actualizando su base de datos; reintenta en unos minutos'

type Migrate = (idStore: string) => Promise<string[]>
const migrateTenant: Migrate = async idStore =>
  (await (await createUmzugMigrator(getTenantName(idStore) as never)).up()).map(m => m.name)

export async function runTenantMigrations (
  options: { ignoreBootFlag?: boolean, storeIds?: string[], migrate?: Migrate, retry?: boolean } = {}
): Promise<{ skipped: boolean, failed: string[] }> {
  const ids = options.storeIds ?? await listStoreIds()

  if (!options.ignoreBootFlag && process.env.RUN_TENANT_MIGRATIONS_ON_BOOT === 'false') {
    // N32: con el flag en false igual se avisa (solo lectura) de los UNIQUE críticos faltantes.
    for (const idStore of ids) await warnMissingUniqueIndexes(getTenantName(idStore))

    return { skipped: true, failed: [] }
  }
  const failed: string[] = []

  for (const idStore of ids) {
    try {
      const applied = await (options.migrate ?? migrateTenant)(idStore)

      if (applied.length) LogInfo(`[tenant-migrations] ${idStore}: ${applied.join(', ')}`)
      outdated.delete(String(idStore))
    } catch (error) {
      failed.push(idStore)
      outdated.add(String(idStore))
      LogWarning(`[tenant-migrations] ${idStore} failed (ventas bloqueadas con TENANT_SCHEMA_OUTDATED hasta migrar): ${(error as Error).message}`)
    }
    // H9/N32: alerta persistente en cada arranque mientras falte un UNIQUE crítico, aunque la corrida falle.
    await warnMissingUniqueIndexes(getTenantName(idStore))
  }
  if (failed.length > 0 && options.retry !== false) scheduleOutdatedRetry(options.migrate)

  return { skipped: false, failed }
}

/** Reintento en segundo plano con backoff (1, 2, 4… hasta 30 min) de los tenants desactualizados. */
export const RETRY_BASE_MS = 60_000
const RETRY_MAX_MS = 30 * 60_000
let retryTimer: ReturnType<typeof setTimeout> | null = null
let retryAttempt = 0

export function scheduleOutdatedRetry (migrate?: Migrate, baseMs: number = RETRY_BASE_MS): void {
  if (retryTimer !== null || outdated.size === 0) return
  const delay = Math.min(baseMs * 2 ** retryAttempt, RETRY_MAX_MS)

  retryTimer = setTimeout(() => {
    retryTimer = null
    retryAttempt++
    void runTenantMigrations({ ignoreBootFlag: true, storeIds: outdatedTenants(), migrate, retry: false })
      .then(() => { if (outdated.size > 0) scheduleOutdatedRetry(migrate, baseMs); else retryAttempt = 0 })
      .catch(error => { LogWarning(`[tenant-migrations] reintento falló: ${(error as Error).message}`); scheduleOutdatedRetry(migrate, baseMs) })
  }, delay)
  if (typeof retryTimer.unref === 'function') retryTimer.unref()
}

export function stopOutdatedRetry (): void {
  if (retryTimer !== null) clearTimeout(retryTimer)
  retryTimer = null
  retryAttempt = 0
}
