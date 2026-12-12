/**
 * Diagnóstico de reembolso por venta, SOLO LECTURA (ver src/modules/sales_refunds/infrastructure/refund-sale-diagnostics.ts).
 * Uso: npm run refund:diagnostics -- --schema <schemaDelTenant> --store <idStore> --reference <pCodeRef>
 * Usa la conexión del .env. Exit 0 = cuadra, 2 = descuadre, 1 = error.
 */
import connect from '../src/shared/infrastructure/db/sequelize/sequelize.connect'
import { diagnoseRefundSale } from '../src/modules/sales_refunds/infrastructure/refund-sale-diagnostics'

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function main (): Promise<number> {
  const schema = arg('schema')
  const idStore = arg('store')
  const reference = arg('reference')
  if (!schema || !idStore || !reference) {
    console.error('Uso: npm run refund:diagnostics -- --schema <schema> --store <idStore> --reference <pCodeRef>')
    return 1
  }
  const db = connect()
  try {
    const report = await diagnoseRefundSale(db, { schema, idStore, reference })
    console.log(JSON.stringify(report, null, 2))
    return report.status === 'OK' ? 0 : 2
  } catch (error) {
    console.error(`REFUND_DIAGNOSTICS_FAILED: ${(error as Error).message}`)
    return 1
  } finally {
    await db.close()
  }
}

main().then(code => process.exit(code)).catch(() => process.exit(1))
