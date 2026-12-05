/**
 * Repara el idStore de los productos vendidos de UNA venta (ver src/modules/sales_refunds/infrastructure/repair-sold-product-store.ts).
 * Uso: npm run refund:repair-store -- --schema <schema> --store <idStore> --reference <pCodeRef> [--apply]
 * Sin --apply solo informa. `--scan` (sin --reference) lista las ventas afectadas. Haz copia de la base antes de aplicar.
 */
import connect from '../src/shared/infrastructure/db/sequelize/sequelize.connect'
import { repairSoldProductStore, scanCatalogStore, scanSoldProductStore } from '../src/modules/sales_refunds/infrastructure/repair-sold-product-store'

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function main (): Promise<number> {
  const schema = arg('schema')
  const idStore = arg('store')
  const reference = arg('reference')
  const scan = process.argv.includes('--scan')
  const catalog = process.argv.includes('--scan-catalog')
  if (!schema || !idStore || (!reference && !scan && !catalog)) {
    console.error('Uso: npm run refund:repair-store -- --schema <schema> --store <idStore> --reference <pCodeRef> [--apply]')
    return 1
  }
  const db = connect()
  try {
    if (catalog) console.log(JSON.stringify(await scanCatalogStore(db, { schema, idStore }), null, 2))
    else if (scan) console.log(JSON.stringify(await scanSoldProductStore(db, { schema, idStore }), null, 2))
    else console.log(JSON.stringify(await repairSoldProductStore(db, { schema, idStore, reference: reference as string, apply: process.argv.includes('--apply') }), null, 2))
    return 0
  } catch (error) {
    console.error(`REFUND_REPAIR_FAILED: ${(error as Error).message}`)
    return 1
  } finally {
    await db.close()
  }
}

main().then(code => process.exit(code)).catch(() => process.exit(1))
