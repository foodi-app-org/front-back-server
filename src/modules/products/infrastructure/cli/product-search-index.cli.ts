import { connect } from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { listStoreIds } from '@shared/infrastructure/db/sequelize/store-ids'
import { LogDanger, LogInfo } from '@shared/utils/logger.utils'
import { getTenantName } from '@shared/utils/tenant.utils'

import { checkProductSearchIndex, rebuildProductSearchIndex } from '../db/sequelize/product-search-index'

/**
 * Mantenimiento del índice de búsqueda del catálogo (`npm run product-search:index -- <check|rebuild> [idStore…]`).
 * - `check`: compara el índice con `product_models` (recorre el catálogo; solo lectura).
 * - `rebuild`: reconstruye desde `product_models`; tras restaurar una copia que renumere `rowid`
 *   o si `check` falla. Bloquea escrituras del comercio mientras corre (1 M ≈ segundos; ver vault).
 * Sin ids recorre todos los comercios. Sale con 1 si algún comercio falla.
 */
export async function runProductSearchIndexCli (args: readonly string[]): Promise<number> {
  const [command, ...ids] = args

  if (command !== 'check' && command !== 'rebuild') {
    LogDanger('Uso: product-search:index -- <check|rebuild> [idStore…]')

    return 1
  }
  const db = connect()
  const stores = ids.length > 0 ? ids : await listStoreIds()
  let failed = 0

  for (const idStore of stores) {
    const schema = getTenantName(idStore)

    try {
      if (command === 'rebuild') {
        const ready = await rebuildProductSearchIndex(db, schema)

        LogInfo(`[product-search] ${idStore}: ${ready ? 'reconstruido' : 'sin índice (motor sin soporte); búsqueda por LIKE'}`)
      } else {
        const { ok, detail } = await checkProductSearchIndex(db, schema)

        if (!ok) failed += 1
        ;(ok ? LogInfo : LogDanger)(`[product-search] ${idStore}: ${ok ? 'íntegro' : `DESFASADO (${detail ?? 'sin índice'}); ejecutar rebuild`}`)
      }
    } catch (error) {
      failed += 1
      LogDanger(`[product-search] ${idStore}: ${(error as Error).message}`)
    }
  }
  await db.close()

  return failed > 0 ? 1 : 0
}

if (require.main === module) {
  runProductSearchIndexCli(process.argv.slice(2))
    .then(code => process.exit(code))
    .catch((error: unknown) => {
      LogDanger(`[product-search] ${(error as Error).message}`)
      process.exit(1)
    })
}
