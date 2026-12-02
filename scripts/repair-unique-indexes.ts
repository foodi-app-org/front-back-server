/**
 * H1 (lote 5): crea los índices UNIQUE omitidos por datos sucios (pCodeRef de ventas, cobro por medio) y valida
 * la FK de sale_tax_lines, después de deduplicar. Idempotente.
 * Uso: npm run repair:unique-indexes -- --schema <schemaDelTenant>
 * Exit 0 = todo creado/válido; 1 = schema inexistente, tablas faltantes, duplicados/huérfanos (ver lista) o error.
 */
import connect from '../src/shared/infrastructure/db/sequelize/sequelize.connect'
import { SAFE_SCHEMA } from '../src/shared/infrastructure/db/sequelize/migrations/unique-index'
import { repairFailed, repairUniqueIndexes } from '../src/modules/status_order/infrastructure/db/sequelize/migrations/repair-unique-indexes'

async function main (): Promise<number> {
  const i = process.argv.indexOf('--schema')
  const schema = i >= 0 ? process.argv[i + 1] : undefined
  if (!schema || !SAFE_SCHEMA.test(schema)) {
    console.error('Uso: npm run repair:unique-indexes -- --schema <schema> (solo [a-zA-Z0-9_-], máx. 63)')
    return 1
  }
  const db = connect()
  try {
    const report = await repairUniqueIndexes(db, schema)
    console.log(JSON.stringify(report, null, 2))
    return repairFailed(report) ? 1 : 0
  } catch (error) {
    console.error(`REPAIR_UNIQUE_INDEXES_FAILED: ${(error as Error).message}`)
    return 1
  } finally {
    await db.close()
  }
}

main().then(code => process.exit(code)).catch(() => process.exit(1))
