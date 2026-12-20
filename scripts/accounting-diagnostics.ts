/**
 * Auditoría 2026-12 (C-01, B-01): diagnóstico contable por comercio, SOLO LECTURA (ver
 * src/modules/accounting/infrastructure/accounting-integrity.ts). No repara saldos ni escribe.
 * Uso: npm run accounting:diagnostics -- --schema <schemaDelTenant> --store <idStore> [--format json|table]
 * Usa la conexión configurada (DIALECT_DB / PATH_EXTERNAL_OS). Exit 0 = sin WARN, 2 = hay WARN, 1 = error.
 */
import connect from '../src/shared/infrastructure/db/sequelize/sequelize.connect'
import { runAccountingDiagnostics } from '../src/modules/accounting/infrastructure/accounting-integrity'

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function main (): Promise<number> {
  const schema = arg('schema')
  const idStore = arg('store')
  if (!schema || !idStore) {
    console.error('Uso: npm run accounting:diagnostics -- --schema <schema> --store <idStore> [--format json|table]')
    return 1
  }
  const db = connect()
  try {
    const report = await runAccountingDiagnostics(db, { schema, idStore })
    if (arg('format') === 'table') {
      console.log(`${report.schema} / ${report.idStore} (${report.dialect}) ${report.generatedAt}`)
      console.table(report.checks.map(c => ({ check: c.key, status: c.status, count: c.count })))
    } else {
      console.log(JSON.stringify(report, null, 2))
    }
    return report.checks.some(c => c.status === 'WARN') ? 2 : 0
  } catch (error) {
    console.error(`ACCOUNTING_DIAGNOSTICS_FAILED: ${(error as Error).message}`)
    return 1
  } finally {
    await db.close()
  }
}

main().then(code => process.exit(code)).catch(() => process.exit(1))
