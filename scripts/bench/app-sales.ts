/* eslint-disable no-console */
/**
 * Registra ventas en un comercio de una base SINTÉTICA (--data-dir dentro de POS_BENCH_ROOT; nunca la base del POS) con el flujo completo de la app (RegisterSaleFactory: venta, kardex, pago,
 * movimiento de caja y asiento contable en una transacción), fechadas con un reloj virtual repartido en trimestres.
 *
 *   node -r ts-node/register -r tsconfig-paths/register scripts/bench/app-sales.ts \
 *     --data-dir <dir con database.sqlite> --store <idStore> --quarters 2026Q3:500000,2026Q4:500000 [--until 2026-12-08T18:00:00Z] [--limit N]
 *
 * Requisitos: la app cerrada (nadie más con la base abierta), respaldo hecho, una caja abierta en el comercio y
 * un producto con stock gestionado. Reanudable: las ventas llevan la referencia BQ-<n> y se continúa desde la última.
 * Reabastece con el flujo de entradas (RESTOCK, mismo código que restockProduct) cuando el stock no alcanza.
 * Si la política trimestral empieza después del primer trimestre pedido y el comercio no tiene ventas anteriores,
 * adelanta su inicio (lo que habría hecho la activación con esas ventas).
 */
import { QueryTypes, type Transaction } from 'sequelize'

// Aislamiento antes de cargar módulos de la app o abrir SQLite (ver isolate.js).
// eslint-disable-next-line @typescript-eslint/no-require-imports
require('./isolate').isolate({ dataDirArg: true })

const arg = (name: string, fallback?: string): string | undefined => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback }
const STORE = String(arg('store'))
const QUARTERS = String(arg('quarters', '2026Q3:500000,2026Q4:500000')).split(',').map(p => { const [key, n] = p.split(':'); return { key, n: Number(n) } })
const UNTIL = arg('until') ? Date.parse(String(arg('until'))) : null
const LIMIT = Number(arg('limit', '0'))
if (!/^[0-9a-f-]{36}$/.test(STORE)) { console.error('--store <idStore> es obligatorio'); process.exit(1) }

// Reloj virtual: todo `new Date()` / `Date.now()` del flujo usa el instante de la venta en curso.
const RealDate = Date
let virtualMs: number | null = null
let tick = 0
class VirtualDate extends RealDate {
  constructor (...args: unknown[]) {
    if (args.length === 0 && virtualMs !== null) super(virtualMs + (tick++ % 1000) / 1000)
    else super(...(args as []))
  }

  static now (): number { return virtualMs !== null ? virtualMs : RealDate.now() }
}
globalThis.Date = VirtualDate as DateConstructor

async function main (): Promise<void> {
  const connect = (await import('@shared/infrastructure/db/sequelize/sequelize.connect')).default
  const { getTenantName } = await import('@shared/utils/tenant.utils')
  const { RegisterSaleFactory } = await import('@modules/status_order/main/factories/register-sale.factory')
  const { cashEnabled } = await import('@modules/cash_management/infrastructure/validators/cash-access')
  const { partitionRange } = await import('@shared/domain/partitioning/partition-key')
  const { SequelizeCashRepository } = await import('@modules/cash_management/infrastructure/repositories/sequelize-cash.repository')
  const { InventoryLedger } = await import('@modules/stock/infrastructure/reservations/inventory-ledger')
  const { SequelizeStockRepository } = await import('@modules/stock/infrastructure/repositories/sequelize.controller.repository')
  const { StockService } = await import('@modules/stock/service')

  const db = connect()
  const tenant = getTenantName(STORE)
  const T = (name: string): string => `"${tenant}.${name}"`
  const one = async <R>(sql: string, replacements: Record<string, unknown> = {}): Promise<R | undefined> =>
    (await db.query(sql, { type: QueryTypes.SELECT, replacements }) as R[])[0]

  const store = await one<{ id: string, storeName: string }>('SELECT "id","storeName" FROM "public.stores" WHERE "idStore" = :s', { s: STORE })
  if (!store) throw new Error('El comercio no existe')
  const session = await one<{ id: string }>(`SELECT "id" FROM ${T('cash_sessions')} WHERE "status" = 'OPEN' ORDER BY "openedAt" DESC LIMIT 1`)
  if (!session) throw new Error('El comercio no tiene una caja abierta')
  const product = await one<{ pId: string, ProPrice: number, stock: number, manageStock: number }>(
    `SELECT "pId","ProPrice","stock","manageStock" FROM ${T('product_models')} WHERE "pState" > 0 ORDER BY "createdAt" LIMIT 1`)
  if (!product) throw new Error('El comercio no tiene productos activos')
  const cash = await one<{ payId: string }>(`SELECT "payId" FROM ${T('payment_methods')} WHERE "name" = 'Efectivo'`)
  if (!cash) throw new Error('Sin medio de pago Efectivo')
  const actorId = store.id

  // Plan: rangos de instantes por trimestre (el último se corta en --until).
  let offset = 0
  const plan = QUARTERS.map(q => {
    const { start, end } = partitionRange(q.key)
    const stop = UNTIL !== null && UNTIL < (end as Date).getTime() ? UNTIL : (end as Date).getTime()
    const from = offset + 1; offset += q.n
    return { ...q, from, to: offset, start: (start as Date).getTime(), step: Math.floor((stop - (start as Date).getTime()) / q.n) }
  })
  const instantOf = (n: number): number => { const q = plan.find(p => n >= p.from && n <= p.to)!; return q.start + (n - q.from) * q.step }

  // Política: adelantar el inicio si el primer trimestre pedido es anterior y no hay ventas previas.
  const policy = await one<{ activeFromUtc: string }>(`SELECT "activeFromUtc" FROM ${T('partition_policy')} WHERE "partitionGroup" = 'sale_history' AND "granularity" = 'QUARTER'`)
  if (!policy) throw new Error('El comercio no tiene la política trimestral activa')
  const firstStart = new RealDate(plan[0].start).toISOString()
  if (Date.parse(policy.activeFromUtc) > plan[0].start) {
    const earlier = await one<{ n: number }>(`SELECT count(*) AS n FROM ${T('sale_index')} WHERE "createdAtMs" < :ms`, { ms: Date.parse(policy.activeFromUtc) })
    if (Number(earlier?.n) > 0) throw new Error('Hay ventas antes del inicio de la política: no se adelanta')
    await db.transaction(async transaction => {
      await db.query(`UPDATE ${T('partition_policy')} SET "activeFromUtc" = :f, "updatedAt" = :now WHERE "partitionGroup" = 'sale_history'`, { replacements: { f: firstStart, now: new RealDate().toISOString() }, transaction })
      await db.query(`UPDATE ${T('partition_registry')} SET "rangeEndUtc" = :f WHERE "partitionGroup" = 'sale_history' AND "partitionKey" = 'ALL'`, { replacements: { f: firstStart }, transaction })
    })
    console.log(`política trimestral adelantada a ${firstStart}`)
  }

  const restock = async (units: number): Promise<void> => {
    const repository = new SequelizeStockRepository(tenant)
    await db.transaction(async (transaction: Transaction) => {
      await new InventoryLedger(new SequelizeCashRepository(STORE).bind(transaction), STORE).lock([{ unitType: 'PRODUCT', unitId: product.pId }])
      await new StockService({ repository } as never).restock(product.pId, units, transaction)
    })
  }

  const done = Number((await one<{ n: number }>(`SELECT count(*) AS n FROM ${T('sale_index')} WHERE "pCodeRef" LIKE 'BQ-%'`))?.n ?? 0)
  const total = offset
  console.log(JSON.stringify({ store: store.storeName, session: session.id, product: product.pId, financial: cashEnabled(STORE), done, total, plan: plan.map(p => ({ key: p.key, n: p.n, from: new RealDate(p.start).toISOString(), stepMs: p.step })) }))

  const times: number[] = []
  const t0 = RealDate.now()
  let failures = 0
  for (let n = done + 1; n <= total && (!LIMIT || n <= done + LIMIT); n++) {
    virtualMs = instantOf(n)
    const quantity = 1 + (n * 2654435761 % 3)
    const amount = Number(product.ProPrice) * quantity
    const ref = `BQ-${String(n).padStart(7, '0')}`
    const command = {
      input: [{ pId: product.pId, shoppingCartRefCode: `C-${ref}`, comments: '', cantProducts: quantity, refCodePid: `R-${ref}`, dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, change: 0, shoppingCartRefCode: `C-${ref}`, payId: cash.payId, totalProductsPrice: amount, valueDelivery: 0,
      cashSessionId: session.id,
      paymentInput: { methodId: cash.payId, amountApplied: amount.toFixed(2), cashTendered: amount.toFixed(2), expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }
    }
    const sale = RegisterSaleFactory({
      idStore: STORE, financialEnabled: cashEnabled(STORE), command: command as never,
      cashActor: () => ({ id: actorId, storeId: STORE, rbac: { isOwner: true, permissions: {} } }) as never,
      publish: async () => {},
      pubsub: { publish: async () => {} } as never
    })
    const started = performance.now()
    let result = await sale.execute(command as never, { userId: actorId, canApproveDiscount: true })
    if (!result.success && /stock|inventario|disponible/i.test(String(result.message))) {
      await restock(5000)
      result = await sale.execute(command as never, { userId: actorId, canApproveDiscount: true })
    }
    times.push(performance.now() - started)
    if (!result.success) {
      failures++
      console.log(`  falla ${ref}: ${result.message}`)
      if (failures >= 20) throw new Error('Demasiadas fallas seguidas: se detiene')
      continue
    }
    failures = 0
    if (n % 10000 === 0 || n === total) {
      const recent = times.splice(0).sort((a, b) => a - b)
      const p = (x: number): number => Math.round(recent[Math.min(recent.length - 1, Math.floor(x * recent.length))] * 10) / 10
      console.log(`  ${n}/${total} ${new RealDate(virtualMs).toISOString().slice(0, 10)} · ${((RealDate.now() - t0) / 60000).toFixed(1)} min · venta p50=${p(0.5)} p95=${p(0.95)} p99=${p(0.99)} ms`)
    }
  }
  virtualMs = null
  await db.close()
}

main().catch(error => { console.error(error); process.exit(1) })
