/** @jest-environment node */
/**
 * Benchmark del procesamiento de importaciones sobre un SQLite temporal (nunca una base del POS). No corre con la
 * suite: su nombre no coincide con `testMatch`. Se lanza con `node scripts/bench/product-import.js`.
 *
 * Mide, por escenario: confirmación (revalida todo), procesamiento, filas/seg, memoria pico (RSS) y tamaño del
 * archivo de base y del WAL. Escenarios: productos nuevos solo catálogo (1.000 y 5.000), 1.000 con inventario
 * inicial y, si el de 5.000 tarda menos de 2 minutos (o con PRODUCT_IMPORT_BENCH_LARGE=1), 20.000 solo catálogo.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = 'store-pimp-bench'
const actor = { id: 'owner-pimp-bench', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)
const mockProfile = { taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: null, vatResponsible: true, defaultTaxCode: 'IVA_19', pricesIncludeTax: true, deliveryTaxable: false }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...mockProfile })) }))

jest.setTimeout(3_600_000)

const FULL = { products: ['read', 'create', 'update'], categories: ['create', 'update'], purchases: ['read', 'update', 'approve'], suppliers: ['update'], finance: ['approve'], inventory: ['update', 'approve'], settings: ['update'] }
const imports = () => require('../interfaces/graphql/resolvers/product-imports.resolver').productImportsResolvers
const runner = () => require('../infrastructure/processing/product-import-runner') as typeof import('../infrastructure/processing/product-import-runner')
const context = () => ({ restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: async () => undefined }, access: { idStore: STORE, isOwner: true, permissions: FULL } })
const megabytes = (bytes: number): string => (bytes / 1_048_576).toFixed(1)
const sizeOf = (file: string): number => (fs.existsSync(file) ? fs.statSync(file).size : 0)

describe('bench: procesamiento de importaciones', () => {
  beforeAll(async () => {
    await sandbox.setup()
    await sandbox.db.models.CategoryProduct.schema(sandbox.db.tenant).create({ pName: 'Granos', idStore: STORE, id: actor.id, pState: 1 })
  })
  afterAll(async () => { await sandbox.teardown() })

  let serial = 0
  const scenario = async (label: string, size: number, inventory: boolean): Promise<number> => {
    serial += 1
    const mutate = (name: string, args: Record<string, unknown>) => imports().Mutation[name](null, args, context())
    const { job } = await mutate('createProductImport', { idempotencyKey: `bench-proc-${serial}-${size}`, fileName: `${label}.csv` })

    for (let start = 0; start < size; start += 500) {
      const rows = Array.from({ length: Math.min(500, size - start) }, (_, offset) => {
        const index = start + offset

        return {
          rowNumber: index + 2, name: `${label} ${index}`, barcode: `${serial}${String(index).padStart(9, '0')}`, category: 'Granos', salePrice: String(5000 + (index % 900)),
          ...(inventory ? { unitCost: String(3000 + (index % 500)), quantity: (index % 9) + 1 } : {})
        }
      })

      expect(await mutate('appendProductImportRows', { jobId: job.id, rows })).toMatchObject({ success: true })
    }
    let peak = process.memoryUsage().rss
    const confirmStart = process.hrtime.bigint()

    expect(await mutate('confirmProductImport', { jobId: job.id })).toMatchObject({ success: true, job: { status: 'QUEUED' } })
    const confirmMs = Number((process.hrtime.bigint() - confirmStart) / 1_000_000n)
    const started = process.hrtime.bigint()
    const finished = await runner().createProductImportProcessor(STORE, {
      onProgress: () => { peak = Math.max(peak, process.memoryUsage().rss) }
    }).run(job.id)
    const processMs = Number((process.hrtime.bigint() - started) / 1_000_000n)

    expect(finished).toMatchObject({ status: 'COMPLETED', processedRows: size, failedRows: 0 })
    const database = path.join(os.homedir(), String(process.env.PATH_EXTERNAL_OS), 'database.sqlite')

    process.stdout.write(`\n[bench product-import] ${label}: ${size} filas | confirmar ${confirmMs} ms | procesar ${processMs} ms | ${(size / (processMs / 1000)).toFixed(0)} filas/s | ` +
      `RSS pico ${megabytes(peak)} MB | base ${megabytes(sizeOf(database))} MB | WAL ${megabytes(sizeOf(`${database}-wal`))} MB\n`)

    return processMs
  }

  it('solo catálogo e inventario inicial', async () => {
    // PRODUCT_IMPORT_BENCH_SIZES="20000": solo esos tamaños, solo catálogo (para repetir un escenario suelto).
    const only = String(process.env.PRODUCT_IMPORT_BENCH_SIZES ?? '').split(',').map(Number).filter(size => Number.isInteger(size) && size > 0)

    if (only.length > 0) {
      for (const size of only) await scenario(`catalogo-${size}`, size, false)

      return
    }
    await scenario('catalogo-1000', 1000, false)
    const fiveThousand = await scenario('catalogo-5000', 5000, false)

    await scenario('inventario-1000', 1000, true)
    if (fiveThousand < 120_000 || process.env.PRODUCT_IMPORT_BENCH_LARGE === '1') await scenario('catalogo-20000', 20000, false)
    else process.stdout.write(`\n[bench product-import] catalogo-20000 omitido: 5.000 filas tardaron ${fiveThousand} ms; extrapolación lineal ≈ ${Math.round(fiveThousand * 4 / 1000)} s\n`)
  })
})
