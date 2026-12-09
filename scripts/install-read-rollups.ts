/**
 * One-time maintenance for a database created before the read rollups. For each tenant it:
 *   - adds the per-product sale rollup (sale_rollup_product: "Vendidas" in the product list, the
 *     product page) and rebuilds it from the sale history;
 *   - reinstalls the kardex rollup (movements without a date go to the undated slot) and verifies
 *     it against stock_history;
 *   - creates the order-board indexes of sale_index (board position, moved sales) and the kardex
 *     lookup indexes (restocks, read by the refund kardex audit), and the journal lookup indexes (entries
 *     of one sale, of one source document);
 * Then it gives planner statistics (bounded ANALYZE) to every table with an index that has none: without
 * them SQLite may walk a whole table (employee analytics read all 416k payments: 4 s → 7 ms).
 * New databases get all of this from their original DDL; this script only brings an existing one up to date.
 *
 * Safety: refuses to run while the backend is running (bulk rewrite, outside the sales flow), then
 * writes a consistent backup with `VACUUM INTO` (includes every committed WAL transaction) before
 * touching anything. Each tenant runs in its own transaction: a failure rolls that tenant back.
 * Idempotent.
 *
 * Uso: npm run maintenance:read-rollups            (todos los comercios)
 *      npm run maintenance:read-rollups -- --schema tenant_<id>
 */
import { execSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { QueryTypes } from 'sequelize'

import connect, { sqliteFiles } from '../src/shared/infrastructure/db/sequelize/sequelize.connect'
import { SAFE_SCHEMA } from '../src/shared/infrastructure/db/sequelize/migrations/unique-index'
import { accountingLookupIndexes } from '../src/modules/accounting/infrastructure/accounting-schema'
import { analyzeUnanalyzedTables } from '../src/shared/infrastructure/db/sequelize/sqlite-maintenance'
import { sequelizeSqlPort } from '../src/shared/infrastructure/persistence/partitioning'
import { removeTenantPrefix } from '../src/shared/utils/tenant.utils'
import { installSaleRollup, refreshSaleRollup } from '../src/modules/sales/infrastructure/persistence/sale-rollup'
import { compareKardexRollup, installKardexRollup } from '../src/modules/stock/infrastructure/persistence/kardex-rollup'
import { up as stockHistoryIndexes } from '../src/modules/stock/infrastructure/db/sequelize/migrations/ddl/20261207170500-stock-history-lookup-indexes'
import { saleBoardIndexName, saleBoardIndexSql, saleMovedIndexSql } from '../src/modules/status_order/infrastructure/persistence/sale-board.query'

const backendRunning = (): boolean => {
  try {
    return execSync('pgrep -f "src/server.ts|dist/server.js"', { encoding: 'utf8' }).trim() !== ''
  } catch {
    return false // pgrep exits 1 when nothing matches
  }
}

async function main (): Promise<number> {
  const i = process.argv.indexOf('--schema')
  const only = i >= 0 ? process.argv[i + 1] : undefined
  if (only !== undefined && !SAFE_SCHEMA.test(only)) {
    console.error('Uso: npm run maintenance:read-rollups [-- --schema tenant_<id>]')
    return 1
  }
  if (backendRunning()) {
    console.error('El backend está en ejecución. Detenlo antes de continuar (operación masiva fuera del flujo de ventas).')
    return 1
  }

  const db = connect()
  try {
    if (db.getDialect() !== 'sqlite') {
      console.error('Solo SQLite: en PostgreSQL las lecturas usan el cálculo en vivo.')
      return 1
    }
    const files = sqliteFiles()
    if (!files) throw new Error('No se encontró la ruta de la base de datos')
    const backups = files.backups
    mkdirSync(backups, { recursive: true })
    const backup = join(backups, `database-before-read-rollups-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`)
    let started = Date.now()
    await db.query('VACUUM INTO :backup', { replacements: { backup } })
    console.log(`Respaldo consistente: ${backup} (${Date.now() - started} ms)`)

    // Tenants = schemas with a sale_index table (plain SQL: sqlite_master has no Sequelize model).
    const rows = await db.query<{ name: string }>(
      `SELECT "name" FROM sqlite_master WHERE "type" = 'table' AND "name" LIKE 'tenant\\_%.sale_index' ESCAPE '\\'`,
      { type: QueryTypes.SELECT })
    const schemas = rows.map(row => row.name.slice(0, -'.sale_index'.length)).filter(schema => only === undefined || schema === only)
    if (!schemas.length) {
      console.error('No hay comercios para procesar')
      return 1
    }

    for (const schema of schemas) {
      started = Date.now()
      await db.transaction(async transaction => {
        const sql = sequelizeSqlPort(removeTenantPrefix(schema), transaction, db)
        await installSaleRollup(sql)
        const slots = await refreshSaleRollup(sql, Number.MAX_SAFE_INTEGER)
        await installKardexRollup(sql)
        const differences = await compareKardexRollup(sql)
        if (differences.length) throw new Error(`kardex distinto del historial: ${JSON.stringify(differences)}`)
        const table = `"${schema}.sale_index"`
        const index = (suffix: string): string => saleBoardIndexName(schema).replace(/_board$/, `_${suffix}`)
        await db.query(saleBoardIndexSql(table, index('board')), { transaction })
        await db.query(saleMovedIndexSql(table, index('moved')), { transaction })
        console.log(`${schema}: ${slots} franjas recalculadas, kardex verificado, índices del tablero y del kardex listos (${Date.now() - started} ms)`)
      })
      // Own statements, outside the tenant transaction (the query interface does not join it).
      await stockHistoryIndexes(db.getQueryInterface(), schema)
      // Journal lookups (sale, source document); only for tenants whose accounting tables exist.
      const [journal] = await db.query<{ n: number }>('SELECT COUNT(*) AS "n" FROM sqlite_master WHERE "type" = \'table\' AND "name" = :name',
        { type: QueryTypes.SELECT, replacements: { name: `${schema}.journal_entries` } })
      if (Number(journal?.n ?? 0) > 0) {
        for (const statement of accountingLookupIndexes('sqlite', schema, name => `"${schema}.${name}"`)) await db.query(statement)
      }
    }
    const analyzeStarted = Date.now()
    let analyzed = 0
    for (let batch = await analyzeUnanalyzedTables(db); batch.length; batch = await analyzeUnanalyzedTables(db)) analyzed += batch.length
    console.log(`Estadísticas del planificador: ${analyzed} tablas analizadas (${Date.now() - analyzeStarted} ms)`)
    return 0
  } catch (error) {
    console.error(`READ_ROLLUPS_FAILED: ${(error as Error).message}`)
    return 1
  } finally {
    await db.close()
  }
}

main().then(code => process.exit(code)).catch(() => process.exit(1))
