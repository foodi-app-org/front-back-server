/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import { auditReconcile, EMPTY_AUDIT } from './support/audit-reconciler'
import {
 EMPTY_REPORT, type Query, reconcile
} from './support/rt02-reconciler'

/**
 * Simulación automática del POS. Genera operaciones al azar (con semilla: cada fallo se repite) por el camino
 * real —compras, entradas, ventas con descuento, propina, domicilio, extras y cortesías, devoluciones parciales y
 * totales, cancelaciones, mermas, pagos y reintentos— y lleva un modelo propio en centavos que NO usa el motor.
 * Al final compara libro, existencias, capas de costo, caja, tablero y exportes contra el modelo y entre sí.
 *
 * Otra historia: POS_SIM_SEED=11 POS_SIM_STEPS=200 npx jest pos-simulation (una semilla por proceso)
 */
const STORE = 'store-sim-it'
const actor = { id: 'owner-sim', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)
const profile = { taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: null, vatResponsible: true, defaultTaxCode: 'IVA_19', pricesIncludeTax: true, deliveryTaxable: false }

jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...profile })) }))

jest.setTimeout(600_000)
jest.useFakeTimers({
  now: new Date('2026-02-27T09:00:00-05:00'),
  doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
    'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout']
})

const SEED = Number(process.env.POS_SIM_SEED ?? 7)
const FLOAT = 50_000_000n
const STEPS = Number(process.env.POS_SIM_STEPS ?? 70)
const FULL = { dashboard: ['read'], orders: ['read', 'create', 'update', 'approve'], finance: ['read', 'approve'], products: ['read', 'create', 'update'], purchases: ['read', 'update', 'approve'], suppliers: ['update'], inventory: ['create', 'update', 'approve'] }
const context = {
  restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) },
  access: { idStore: STORE, isOwner: true, permissions: FULL }
}
const lazy = () => ({
  cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(actor),
  refunds: require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory(actor).refunds,
  supervisor: require('../../sales_refunds/main/factories/sale-refunds.factory').SaleRefundServicesTenantFactory({ id: 'supervisor-sim', storeId: STORE }).refunds,
  corrections: require('../../sales_corrections/main/factories/sale-corrections.factory').SaleCorrectionsFactory(actor, async () => ({ userId: 'owner-sim', method: 'PASSWORD' })),
  cancellations: require('../../sales_cancellations/main/factories/sale-cancellations.factory').SaleCancellationsFactory(actor),
  orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers,
  purchases: require('../../purchases/interfaces/graphql/resolvers/purchases.resolver').purchasesResolvers,
  parties: require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers,
  inventory: require('../../stock/interfaces/graphql/resolvers/inventory-availability.resolver').inventoryAvailabilityResolvers,
  reports: require('../../reports/interfaces/graphql/resolvers/reports.resolver').reportsResolvers,
  ReportDataService: require('../../reports/infrastructure/data/report-data.service').ReportDataService,
  stock: require('../../stock/interfaces/graphql/resolvers/stock.resolver').stockResolvers,
  recipes: () => new (require('../../recipes/infrastructure/recipe.repository').SequelizeRecipeRepository)(STORE),
  pending: () => require('../../pending_sales/main/factories/pending-sales.factory').PendingSalesFactory(STORE),
  dashboard: require('../../dashboard_commercial/interfaces/graphql/resolvers/dashboard-commercial.resolver')
})
/** Generador determinista (mulberry32): la misma semilla produce la misma historia. */
const random = (seed: number) => () => {
  seed = (seed + 0x6D2B79F5) | 0
  let x = Math.imul(seed ^ (seed >>> 15), 1 | seed)

  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x

  return ((x ^ (x >>> 14)) >>> 0) / 4294967296
}
const halfUp = (n: bigint, d: bigint) => (n * 2n + d) / (d * 2n)
/** Reparto por restos mayores, desempate por orden (regla escrita en el vault). */
const allocate = (total: bigint, weights: bigint[]) => {
  const sum = weights.reduce((a, b) => a + b, 0n)

  if (sum === 0n) return weights.map(() => 0n)
  const parts = weights.map((w, i) => ({ i, q: total * w / sum, r: total * w % sum }))
  let left = total - parts.reduce((a, p) => a + p.q, 0n)

  for (const p of [...parts].sort((a, b) => a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1)) if (left > 0n) { p.q++; left-- }

  return parts.map(p => p.q)
}
const money = (minor: bigint) => `${minor < 0n ? '-' : ''}${(minor < 0n ? -minor : minor) / 100n}.${String((minor < 0n ? -minor : minor) % 100n).padStart(2, '0')}`
const cents = (value: unknown) => BigInt(Math.round(Number(value ?? 0) * 100))

/** Lo que tiene existencias: un producto o un complemento. Con el control apagado la mercancía y su valor siguen ahí. */
interface Unit { id: string, type: 'PRODUCT' | 'EXTRA', name: string, tax: string, rate: bigint, family: 'IVA' | 'INC' | null, managed: boolean, stock: number, value: bigint }
interface Item extends Unit { type: 'PRODUCT', price: bigint, extra: Unit, extraPrice: bigint, unitsSold: number, recipe: Array<{ unit: Unit, qty: number }>, toggles: boolean }
/** Salida de una unidad por una línea vendida. `cost` null: se vendió sin control de inventario. */
interface Part { unit: Unit, qty: number, extra: boolean, cost: bigint | null, restocked: number, costReturned: bigint }
interface SoldLine { item: Item, qty: number, extras: number, returned: number, net: bigint, tax: bigint, parts: Part[] }
interface Sale { ref: string, day: string, at: number, cash: boolean, due: bigint, net: bigint, lines: SoldLine[], refunded: bigint, extraCharges: boolean, closed: boolean, /** Versión corregida: lo que no lleva costo ya se contó como desconocido el día de la original. */ corrected?: boolean }

describe(`Simulación del POS, semilla ${SEED}`, () => {
  const seed = SEED
  const t = () => sandbox.db.tenant
  const q: Query = async (sql, replacements = {}) => (await sandbox.db.connect().query(sql, { replacements, type: 'SELECT' as never })) as Array<Record<string, unknown>>
  const rnd = random(seed)
  const pick = <T>(list: readonly T[]) => list[Math.floor(rnd() * list.length)]
  const int = (min: number, max: number) => min + Math.floor(rnd() * (max - min + 1))
  const items: Item[] = []
  const units = (): Unit[] => items.flatMap(i => [i, i.extra])
  /** Costo neto por fila del reporte de margen (producto o complemento) y si alguna vez se vendió sin costo. */
  const margins = new Map<string, { cost: bigint, unknown: boolean }>()
  const margin = (id: string) => { const m = margins.get(id) ?? { cost: 0n, unknown: false }

 margins.set(id, m)

 return m }
  const sales: Sale[] = []
  const invoices: Array<{ id: string, lineId: string, item: Unit, qty: number, unit: bigint, pending: bigint, untouched: boolean }> = []
  const unbilled: Array<{ lineId: string, item: Unit, qty: number, provisional: bigint, unit: bigint }> = []
  let lateSold = 0n
  let profitDays = 0
  const couriers = {} as Record<'own' | 'third', { id: string, revision: number }>
  const log: string[] = []
  const rejected: string[] = []
  const fixes: string[] = []
  /** Días en que una corrección agregó algo sin control de inventario: ese costo sí es nuevo y desconocido. */
  const newUnknown = new Set<string>()
  const problems: string[] = []
  const model = { revenue: 0n, returns: 0n, vat: 0n, inc: 0n, cost: 0n, cash: FLOAT, transfer: 0n, tips: 0n, delivery: 0n, thirdParty: 0n, gross: 0n, refunds: 0n, discounts: 0n, losses: 0n, saleCount: 0, bank: 0n, /** Versiones reemplazadas por una corrección: el libro las devuelve, los indicadores no. */ replaced: 0n, corrected: 0n, corrections: 0 }
  const offOf = new Map<string, bigint>()
  const replacedRefs = new Set<string>()
  let clock = new Date('2026-02-27T09:00:00-05:00').getTime()
  let supplierId = '', cashId = '', transferId = '', sessionId = '', n = 0, parked = 0
  const show = (v: unknown) => JSON.stringify(v, (_k, x) => typeof x === 'bigint' ? money(x) : x)
  const check = (label: string, actual: unknown, expected: unknown) => {
    if (show(actual) !== show(expected)) problems.push(`${label}: obtenido ${show(actual)}, esperado ${show(expected)}`)
  }
  const day = () => new Date(clock - 5 * 3600_000).toISOString().slice(0, 10)
  const tick = () => {
    // Salta entre minutos y dos días; una de cada seis operaciones cae entre 19:00 y 23:59 (otro día en UTC).
    clock += int(5, 2 * 24 * 60) * 60_000
    if (rnd() < 0.17) clock = new Date(`${day()}T${int(19, 23)}:${int(10, 59)}:00-05:00`).getTime() + 0
    clock = Math.max(clock, Date.now() + 1000)
    jest.setSystemTime(new Date(clock))
  }
  const balances = async (from: string | null = null, to: string | null = null) => {
    const rows = await q(`SELECT a."code" AS code, SUM(l."debitMinor") AS d, SUM(l."creditMinor") AS c FROM "${t()}.journal_entry_lines" l
      JOIN "${t()}.journal_entries" e ON e."id"=l."entryId" JOIN "${t()}.accounting_accounts" a ON a."id"=l."accountId"
      WHERE e."idStore"=:s AND (:from IS NULL OR e."accountingDate">=:from) AND (:to IS NULL OR e."accountingDate"<=:to) GROUP BY a."code"`, { s: STORE, from, to })

    return Object.fromEntries(rows.map(r => [String(r.code), BigInt(String(r.d)) - BigInt(String(r.c))])) as Record<string, bigint>
  }
  const issue = (item: Unit, qty: number) => {
    if (!item.managed) return 0n
    const cost = qty === item.stock ? item.value : halfUp(item.value * BigInt(qty), BigInt(item.stock))

    item.stock -= qty; item.value -= cost

    return cost
  }
  const buy = async () => {
    const item = pick(units().filter(i => i.managed)); const qty = int(3, 40); const unit = BigInt(int(300, 9000)) * 100n + BigInt(pick([0, 0, 33, 50, 99]))
    const base = unit * BigInt(qty); const deductible = item.family === 'IVA'
    const r = await lazy().purchases.Mutation.registerDirectPurchase(null, { idempotencyKey: `sim-buy-${seed}-${++n}`, input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docPrefix: 'FE', docNumber: String(1000 + n), issueDate: day(), dueDate: '2026-12-30',
      lines: [{ unitType: item.type, unitId: item.id, qty, unitPrice: money(unit), taxCode: item.tax, destination: deductible ? 'TAXED' : 'EXCLUDED' }] } }, context)

    if (!r.success) { rejected.push(`compra ${item.name}: ${r.code} ${r.message}`)

 return }
    // Impuesto no descontable (INC o destino excluido) es mayor valor del costo.
    const total = cents(r.invoice.total); const cost = deductible ? base : total

    item.stock += qty; item.value += cost
    invoices.push({ id: r.invoice.id, lineId: r.invoice.lines[0].id, item, qty, unit, pending: total, untouched: true })
    if (deductible) check(`IVA de compra ${item.name}`, total - base, halfUp(base * item.rate, 100n))
  }
  /** Mercancía recibida con un costo provisional: la factura llega después, con el mismo precio o con otro. */
  const receiveOnly = async () => {
    const item = [...units().filter(i => i.managed)].sort((a, b) => a.stock - b.stock)[int(0, 1)]; const qty = int(2, 20); const unit = BigInt(int(300, 9000)) * 100n
    const r = await lazy().purchases.Mutation.receiveGoods(null, { idempotencyKey: `sim-rec-${seed}-${++n}`, input: { thirdPartyId: supplierId, lines: [{ unitType: item.type, unitId: item.id, qty, unitCost: money(unit) }] } }, context)

    if (!r.success) { rejected.push(`recepción ${item.name}: ${r.code} ${r.message}`)

 return }
    item.stock += qty; item.value += unit * BigInt(qty)
    unbilled.push({ lineId: r.receipt.lines[0].id, item, qty, provisional: unit * BigInt(qty), unit })
  }
  const billLate = async () => {
    if (!unbilled.length) return
    // Prefiere la recepción cuya mercancía ya se vendió más: es la que mueve el costo del día.
    const index = unbilled.reduce((best, r, i) => r.item.stock / r.qty < unbilled[best].item.stock / unbilled[best].qty ? i : best, 0); const receipt = unbilled[index]
    const { item, qty } = receipt; const unit = receipt.unit * BigInt(pick([70, 90, 100, 115, 160])) / 100n; const deductible = item.family === 'IVA'
    const r = await lazy().purchases.Mutation.registerSupplierInvoice(null, { idempotencyKey: `sim-late-${seed}-${++n}`, input: { thirdPartyId: supplierId, docKind: 'ELECTRONIC_INVOICE', docPrefix: 'FT', docNumber: String(1000 + n), issueDate: day(), dueDate: '2026-12-30',
      lines: [{ receiptLineId: receipt.lineId, qty, unitPrice: money(unit), taxCode: item.tax, destination: deductible ? 'TAXED' : 'EXCLUDED' }] } }, context)

    if (!r.success) { rejected.push(`factura tardía ${item.name}: ${r.code} ${r.message}`)

 return }
    unbilled.splice(index, 1)
    const total = cents(r.invoice.total); const delta = (deductible ? unit * BigInt(qty) : total) - receipt.provisional
    // Lo que sigue en existencia ajusta el inventario (sin dejarlo negativo); lo ya vendido va al costo de hoy.
    const abs = delta < 0n ? -delta : delta; const share = halfUp(abs * BigInt(Math.min(qty, item.stock)), BigInt(qty)); let kept = delta < 0n ? -share : share

    if (item.value + kept < 0n) kept = -item.value
    item.value += kept; model.cost += delta - kept; lateSold += delta - kept
    invoices.push({ id: r.invoice.id, lineId: r.invoice.lines[0].id, item, qty, unit, pending: total, untouched: false })
  }
  const entry = async () => {
    const item = pick(items.filter(i => i.managed)); const units = int(1, 12); const origin = pick(['COUNT', 'PRODUCTION'])
    const unit = origin === 'PRODUCTION' ? BigInt(int(20000, 700000)) : null

    if (unit === null && item.stock === 0) return
    // Conteo: entra al promedio exacto (valor × unidades / existencias), sin redondear antes el costo unitario.
    const value = unit === null ? halfUp(item.value * BigInt(units), BigInt(item.stock)) : unit * BigInt(units)
    const r = await lazy().inventory.Mutation.registerInventoryEntry(null, { input: { idempotencyKey: `sim-entry-${seed}-${++n}`, unitId: item.id, origin, units, note: 'Conteo', ...(unit === null ? {} : { unitCost: money(unit) }) } }, context)

    if (!r.success) { rejected.push(`entrada ${origin}: ${r.code} ${r.message}`)

 return }
    item.stock += units; item.value += value
  }
  const waste = async () => {
    const item = pick(items.filter(i => i.managed && i.stock > 1))

 if (!item) return
    const target = item.stock - int(1, Math.min(4, item.stock))
    const r = await lazy().inventory.Mutation.adjustInventoryStock(null, { input: { unitType: 'PRODUCT', unitId: item.id, targetStock: target, reason: 'Merma simulada' } }, context).catch((e: Error) => ({ success: false, message: e.message }))

    if (r.success === false) { rejected.push(`merma: ${r.message}`)

 return }
    model.losses += issue(item, item.stock - target)
  }
  const sell = async () => {
    const picked = [...items].sort(() => rnd() - 0.5).slice(0, int(1, 3))
    // Lo que queda para esta venta: un insumo puede venderse suelto y dentro de su plato en el mismo carrito.
    const left = new Map(units().filter(u => u.managed).map(u => [u.id, u.stock]))
    const needs = (item: Item, qty: number, extras: number) => [...(item.recipe.length ? item.recipe.map(r => ({ unit: r.unit, qty: r.qty * qty, extra: false })) : [{ unit: item as Unit, qty, extra: false }]), ...(extras ? [{ unit: item.extra, qty: extras, extra: true }] : [])]
    const fits = (item: Item, qty: number, extras: number) => needs(item, qty, extras).every(x => (left.get(x.unit.id) ?? Infinity) >= x.qty)
    const ref = `S${seed}-${++n}`
    const wanted = picked.flatMap(item => {
      let qty = int(1, 5); let extras = rnd() < 0.25 ? int(1, 2) : 0; const courtesy = rnd() < 0.12

      if (!fits(item, 1, extras)) extras = 0
      while (qty > 0 && !fits(item, qty, extras)) qty--
      if (qty === 0) return []
      for (const x of needs(item, qty, extras)) if (left.has(x.unit.id)) left.set(x.unit.id, left.get(x.unit.id)! - x.qty)

      return [{ item, qty, extras, courtesy }]
    })

    if (!wanted.length) return
    const lines = wanted.map((w, i) => { const free = wanted.length > 1 && i === 0 && w.courtesy && w.extras === 0

      return { item: w.item, qty: w.qty, extras: w.extras, free, gross: free ? 0n : w.item.price * BigInt(w.qty) + w.item.extraPrice * BigInt(w.extras) } })
    const gross = lines.reduce((a, l) => a + l.gross, 0n)
    const kind = rnd(); const percent = pick([5, 7, 10, 15, 33])
    const discount = kind < 0.35 ? { type: 'PERCENT', value: percent } : kind < 0.5 ? { type: 'AMOUNT', value: 700 } : null
    const off = !discount ? 0n : discount.type === 'PERCENT' ? halfUp(gross * BigInt(percent), 100n) : 70000n
    const net = gross - off
    const shares = allocate(off, lines.map(l => l.gross))
    const tip = rnd() < 0.2 ? BigInt(int(1, 9)) * 100000n : 0n
    // Domicilio: del comercio (ingreso) o recaudado para un tercero (deuda).
    const own = rnd() < 0.5; const fee = rnd() < 0.3 ? BigInt(int(3, 12)) * 100000n : 0n; const method = own ? couriers.own : couriers.third
    const due = net + tip + fee
    const cash = rnd() < 0.55 && due % 5000n === 0n
    const tendered = cash ? due + BigInt(pick([0, 5000, 100000, 2000000])) : due
    const input = {
      input: lines.map((l, i) => ({ pId: l.item.id, shoppingCartRefCode: `C-${ref}`, refCodePid: `R-${ref}-${i}`, cantProducts: l.qty, comments: '', dataOptional: [], ...(l.free ? { free: true } : {}),
        dataExtra: l.extras && !l.free ? [{ pId: l.item.id, exPid: l.item.extra.id, exState: 1, extraName: 'Extra', extraPrice: Number(l.item.extraPrice) / 100, quantity: l.extras, newExtraPrice: Number(l.item.extraPrice) / 100 * l.extras }] : [] })),
      pCodeRef: ref, shoppingCartRefCode: `C-${ref}`, payId: cash ? cashId : transferId, cashSessionId: sessionId, change: Number(tendered - due) / 100, tip: Number(tip) / 100, valueDelivery: Number(fee) / 100, ...(fee > 0n ? { delivery: { methodId: method.id, customerFee: money(fee), ...(own ? {} : { providerName: 'Moto' }), expectedRevision: method.revision }, expectedCheckoutTotal: money(due) } : {}),
      totalProductsPrice: Number(net) / 100, ...(discount ? { discount } : {}),
      paymentInput: { methodId: cash ? cashId : transferId, amountApplied: money(due), idempotencyKey: `pay-${ref}`, confirmed: true, ...(cash ? { cashTendered: money(tendered), expectedChange: money(tendered - due) } : { authorizationReference: `T-${ref}` }) }
    }

    if (rnd() < 0.15) await park(ref, lines, input, needs)
    const r = await lazy().orders.Mutation.registerSalesStore(null, input, context)

    // Un cobro rechazado no toca la orden en espera: sigue apartando hasta cancelarla.
    if (!r.success && 'pendingSaleId' in input) await lazy().pending().setStatus(input.pendingSaleId, 'CANCELLED', actor.id)
    if (!r.success) { rejected.push(`venta ${ref} bruto ${money(gross)} desc ${JSON.stringify(discount)} neto ${money(net)} cortesía ${lines.some(l => l.free)}: ${r.message} ${JSON.stringify(r.errors ?? '').slice(0, 200)}`)

 return }
    const sale: Sale = { ref, day: day(), at: clock, cash, due, net, refunded: 0n, extraCharges: tip > 0n || fee > 0n, closed: false, lines: lines.map((l, i) => {
      const lineNet = l.gross - shares[i]; const tax = lineNet - halfUp(lineNet * 100n, 100n + l.item.rate)

      l.item.unitsSold += l.qty
      const parts = needs(l.item, l.qty, l.extras).map(x => ({ ...x, cost: x.unit.managed ? issue(x.unit, x.qty) : null, restocked: 0, costReturned: 0n }))

      for (const p of parts) { const m = margin(p.extra ? p.unit.id : l.item.id)

 m.cost += p.cost ?? 0n; if (p.cost === null) m.unknown = true }

      return { item: l.item, qty: l.qty, extras: l.extras, returned: 0, net: lineNet, tax, parts }
    }) }

    sales.push(sale); model.saleCount++
    model.gross += net; model.discounts += off; offOf.set(sale.ref, off); model.tips += tip; if (own) model.delivery += fee; else model.thirdParty += fee
    for (const l of sale.lines) { model.revenue += l.net - l.tax; model.cost += l.parts.reduce((a, p) => a + (p.cost ?? 0n), 0n); if (l.item.family === 'IVA') model.vat += l.tax; else model.inc += l.tax }
    if (cash) model.cash += due; else model.transfer += due
    if (rnd() < 0.15) { // Reintento del mismo cobro: nada puede cambiar.
      const before = JSON.stringify(await balances(), (_k, v) => typeof v === 'bigint' ? String(v) : v)
      const again = await lazy().orders.Mutation.registerSalesStore(null, input, context)

      if (!again.success) problems.push(`reintento de ${ref} rechazado: ${again.message}`)
      check(`reintento de ${ref} movió el libro`, JSON.stringify(await balances(), (_k, v) => typeof v === 'bigint' ? String(v) : v), before)
    }
  }
  /** Deja la venta en espera, comprueba que otro cajero no puede vender lo apartado y la retoma en el mismo cobro. */
  const park = async (ref: string, lines: Array<{ item: Item, qty: number, extras: number, free: boolean }>, input: Record<string, unknown>, needs: (item: Item, qty: number, extras: number) => Array<{ unit: Unit, qty: number }>) => {
    const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

    await lazy().pending().save({ id, ticket: `E-${n}`, itemCount: lines.length, total: '1000', itemsSummary: ref, snapshot: JSON.stringify({ values: {}, products: lines.map(l => ({ pId: l.item.id, pName: l.item.name, ProQuantity: l.qty, ProPrice: 1, ...(l.free ? { free: true } : {}),
      dataExtra: l.extras ? [{ exPid: l.item.extra.id, quantity: l.extras }] : [] })) }) }, actor.id)
    const taken = new Map<Unit, number>()

    for (const l of lines) for (const x of needs(l.item, l.qty, l.extras)) if (x.unit.managed) taken.set(x.unit, (taken.get(x.unit) ?? 0) + x.qty)
    for (const [unit, qty] of taken) {
      const [row] = await q(`SELECT COALESCE(SUM("quantity"-"consumedQty"-"releasedQty"),0) AS n FROM "${t()}.inventory_reservations" WHERE "unitId"=:id AND "status"='ACTIVE'`, { id: unit.id })

      check(`${ref} en espera aparta ${unit.name}`, Number(row.n), qty)
    }
    await lazy().pending().claim(id, actor.id)
    input.pendingSaleId = id; parked++
  }
  /** Enciende o apaga el control de un producto: ni el libro ni la capa se mueven. */
  const toggle = async () => {
    const item = pick(items.filter(i => i.toggles)); const before = show(await balances())
    const r = await lazy().stock.Mutation.updateManageStock(undefined, { input: { pId: item.id, manageStock: !item.managed } }, context)

    if (!r.success) { problems.push(`control de ${item.name}: ${r.message}`)

 return }
    item.managed = !item.managed
    check(`control de ${item.name} movió el libro`, show(await balances()), before)
    // Un plato con receta nunca lo enciende, ni su insumo lo apaga.
    const dish = pick(items.filter(i => i.recipe.length > 0))

    for (const [id, manageStock] of [[dish.id, true], [dish.recipe[0].unit.id, false]]) check('cambio de control con receta', (await lazy().stock.Mutation.updateManageStock(undefined, { input: { pId: id, manageStock } }, context)).success, false)
  }
  const settleRefund = (sale: Sale, amount: bigint, lines: Array<{ line: SoldLine, qty: number }>, restock: boolean) => {
    sale.refunded += amount; model.refunds += amount
    if (sale.cash) model.cash -= amount; else model.transfer -= amount
    for (const { line, qty } of lines) {
      if (restock) for (const { part, back: units } of restockable(line, qty)) {
        if (!part.unit.managed || units === 0) continue
        // Costo congelado, proporcional a lo pendiente de reintegrar de esa unidad en TODA la venta (el arroz suelto y el
        // de un plato del mismo carrito son un solo costo); la última unidad se lleva el residuo.
        const pool = sale.lines.flatMap(l => l.parts).filter(p => p.unit === part.unit && p.cost !== null)
        const back = halfUp(pool.reduce((a, p) => a + p.cost! - p.costReturned, 0n) * BigInt(units), BigInt(pool.reduce((a, p) => a + p.qty - p.restocked, 0)))

        part.restocked += units; part.costReturned += back; part.unit.stock += units; part.unit.value += back; model.cost -= back
        margin(part.extra ? part.unit.id : line.item.id).cost -= back
      }
      line.returned += qty; line.item.unitsSold -= qty
    }
    if (sale.lines.every(l => l.returned === l.qty)) {
      sale.closed = true
      check(`devolución total de ${sale.ref} = neto vendido`, sale.refunded, sale.net)
    }
  }
  /** Lo que vuelve al devolver `qty`: el producto y los complementos completos que esa parte alcanza. La comida preparada con receta no vuelve a insumos. */
  const restockable = (line: SoldLine, qty: number) => line.parts.filter(part => part.extra || line.item.recipe.length === 0)
    .map(part => ({ part, back: part.extra ? Math.floor(part.qty * (line.returned + qty) / line.qty) - Math.floor(part.qty * line.returned / line.qty) : qty }))
  /** Se puede simular el reintegro: algo controla inventario y nada de lo que entra se vendió sin costo ([VALIDAR CONTADOR], fuera de este modelo). */
  const canRestock = (line: SoldLine, qty: number) => { const moved = restockable(line, qty).filter(x => x.part.unit.managed && x.back > 0)

 return moved.length > 0 && moved.every(x => x.part.cost !== null) }
  const refund = async () => {
    const sale = pick(sales.filter(s => !s.closed && s.net > 0n))

 if (!sale) return
    const preview = await lazy().refunds.preview(sale.ref)
    const line = pick(sale.lines.filter(l => l.returned < l.qty && l.net > 0n))

 if (!line) return
    const view = preview.lines.find((l: { productName: string }) => l.productName === line.item.name)

    if (!view) { problems.push(`${sale.ref}: la línea ${line.item.name} no aparece para devolver`)

 return }
    const qty = int(1, line.qty - line.returned); const restock = canRestock(line, qty) && rnd() < 0.8
    const key = `ref-${sale.ref}-${++n}`
    const input = { saleReference: sale.ref, scope: 'SELECTED', cashSessionId: sessionId, items: [{ shoppingCartId: view.shoppingCartId, quantity: qty, disposition: restock ? 'RESTOCK' : 'NO_STOCK' }], reason: 'Simulada', idempotencyKey: key }
    let done

    try {
      done = await lazy().refunds.request(input)
      if (!sale.cash) done = await lazy().supervisor.confirmExternal({ refundId: done.id, externalReference: `X-${key}`, externallyVerified: true, idempotencyKey: `${key}-ok` })
    } catch (e) { rejected.push(`devolución ${sale.ref} ${sale.cash ? 'efectivo' : 'transferencia'} ${qty}/${line.qty}: ${(e as Error).message}`)

 return }
    if (done.status !== 'COMPLETED') { problems.push(`devolución ${sale.ref} quedó ${done.status}`)

 return }
    const amount = BigInt(done.amountMinor)
    const exact = line.net * BigInt(qty); const gap = amount * BigInt(line.qty) - exact

    if ((gap < 0n ? -gap : gap) > BigInt(line.qty) * 2n) problems.push(`devolución ${sale.ref} ${qty}/${line.qty} de ${money(line.net)}: devolvió ${money(amount)}`)
    settleRefund(sale, amount, [{ line, qty }], restock)
  }
  const cancel = async () => {
    const sale = pick(sales.filter(s => !s.closed && s.refunded === 0n && s.net > 0n && !s.extraCharges && s.lines.every(l => restockable(l, l.qty).every(x => !x.part.unit.managed || x.part.cost !== null))))

 if (!sale) return
    try {
      const view = await lazy().cancellations.request({ saleReference: sale.ref, reason: 'Simulada', idempotencyKey: `can-${sale.ref}`, disposition: 'RESTOCK', ...(sale.cash ? { cashSessionId: sessionId } : {}), lineDispositions: [] })

      if (!sale.cash) {
        const pending = (await q(`SELECT r."id" AS id FROM "${t()}.sale_refunds" r WHERE r."saleReference"=:ref AND r."status"<>'COMPLETED' AND r."status"<>'CANCELLED' LIMIT 1`, { ref: sale.ref }))[0]

        if (!pending) { problems.push(`cancelación ${sale.ref} sin devolución pendiente: ${JSON.stringify(view).slice(0, 200)}`)

 return }
        await lazy().supervisor.confirmExternal({ refundId: pending.id, externalReference: `XC-${sale.ref}`, externallyVerified: true, idempotencyKey: `can-${sale.ref}-ok` })
      }
    } catch (e) { rejected.push(`cancelación ${sale.ref}: ${(e as Error).message}`)

 return }
    settleRefund(sale, sale.net, sale.lines.map(line => ({ line, qty: line.qty })), true)
  }
  /** Pide, autoriza y aplica una corrección; en modo de ensayo no puede quedar nada escrito. */
  const correct = async (sale: Sale, draft: Record<string, unknown>) => {
    const { corrections } = lazy(); const input = { saleReference: sale.ref, cashSessionId: sessionId, draft }
    const before = show(await balances()); const { quote, hash } = await corrections.quote(input)

 check(`ensayo de ${sale.ref} movió el libro`, show(await balances()), before)
    if (quote.blockers.length) { rejected.push(`corrección ${sale.ref}: ${quote.blockers.map((b: { code: string }) => b.code).join()}`)

 return null }
    const asked = await corrections.request({ ...input, reasonCode: 'OTHER', reason: 'Simulada', quoteHash: hash, idempotencyKey: `cor-${sale.ref}-${++n}` })

    await corrections.approve({ id: asked.id, quoteHash: hash, login: 'x', password: 'x' }); const done = await corrections.apply({ id: asked.id, moneyConfirmed: true })

    return { ...quote, reference: done.resultReference as string }
  }
  const recent = (sale: Sale) => !sale.closed && sale.refunded === 0n && sale.net > 0n && clock - sale.at < 29 * 24 * 3600_000
  const fixMethod = async () => {
    const sale = pick(sales.filter(s => recent(s) && (s.cash || s.due % 5000n === 0n)))

 if (!sale) return
    const quote = await correct(sale, { kind: 'PAYMENT', methodId: sale.cash ? transferId : cashId })

 if (!quote) return
    const sign = sale.cash ? -1n : 1n

 model.cash += sign * sale.due; model.transfer -= sign * sale.due; sale.cash = !sale.cash
  }
  /**
   * Cambia unidades, quita líneas (vuelven, se dañan o no vuelven), agrega productos, regala y cambia el descuento: la
   * original queda devuelta y nace otra venta con los mismos costos.
   */
  const fixContent = async () => {
    const sale = pick(sales.filter(s => { const used = s.lines.flatMap(l => l.parts.map(p => p.unit.id))

 return recent(s) && new Set(used).size === used.length && s.lines.every(l => l.parts.every(p => p.unit.managed === (p.cost !== null))) }))

 if (!sale) return
    const view = await lazy().corrections.open(sale.ref); const target = rnd() < 0.7 ? pick(sale.lines.filter(l => l.item.recipe.length === 0 && l.qty > 1)) : undefined
    const dropped = sale.lines.length > 1 && rnd() < 0.35 ? pick(sale.lines) : undefined; const fate = pick(['RESTOCK', 'RESTOCK', 'DAMAGED', 'NO_STOCK'])
    const gift = rnd() < 0.15 ? pick(sale.lines.filter(l => l.extras === 0)) : undefined
    const used = new Set(sale.lines.flatMap(l => [l.item.id, ...l.parts.map(p => p.unit.id)])); const extra = rnd() < 0.35 ? pick(items.filter(i => i.recipe.length === 0 && !used.has(i.id) && (!i.managed || i.stock > 0))) : undefined
    const viewOf = (line: SoldLine) => view.sale.lines.find((l: { name: string }) => l.name === line.item.name)
    const kept = sale.lines.filter(line => line !== dropped).map(line => ({ line, view: viewOf(line), free: viewOf(line).free || line === gift, qty: line === target ? int(1, line.qty - 1) : line.qty }))
    const lines = kept.map(k => ({ ...k, item: k.line.item, extras: k.line.extras, gross: (k.free ? 0n : k.line.item.price * BigInt(k.qty)) + k.line.item.extraPrice * BigInt(k.line.extras) }))
    const added = extra ? [{ item: extra, qty: int(1, extra.managed ? Math.min(3, extra.stock) : 3) }].map(x => ({ ...x, extras: 0, gross: x.item.price * BigInt(x.qty) })) : []
    const all = [...lines, ...added]; const gross = all.reduce((a, l) => a + l.gross, 0n); const percent = pick([0, 5, 10, 20]); const off = halfUp(gross * BigInt(percent), 100n); const net = gross - off

    if (net <= 0n || (sale.cash && net % 5000n !== 0n)) return
    const quote = await correct(sale, { kind: 'CONTENT', kept: lines.map(l => ({ lineId: l.view.lineId, quantity: l.qty, free: l.free, extras: l.view.extras.map((e: { extraId: string, quantity: number }) => ({ extraId: e.extraId, quantity: e.quantity })), ...(l.qty < l.line.qty ? { removed: fate } : {}) })),
      removed: dropped ? [{ lineId: viewOf(dropped).lineId, removed: fate }] : [], added: added.map(x => ({ productId: x.item.id, quantity: x.qty, free: false, extras: [] })), discount: percent ? { type: 'PERCENT', value: percent } : null })

 if (!quote) return
    fixes.push([dropped ? 'línea' : '', target && target !== dropped ? 'unidades' : '', (dropped || target) && fate !== 'RESTOCK' ? 'sin retorno' : '', extra ? 'agregado' : '', gift && gift !== dropped ? 'cortesía' : ''].filter(Boolean).join('+') || 'descuento')
    check(`corrección ${sale.ref}: total nuevo`, BigInt(quote.after.netMinor), net); check(`corrección ${sale.ref}: efectivo`, BigInt(quote.cashDeltaMinor), sale.cash ? net - sale.net : 0n)
    const shares = allocate(off, all.map(l => l.gross))
    const record = (item: Item, lineNet: bigint) => { const tax = lineNet - halfUp(lineNet * 100n, 100n + item.rate)

 model.revenue += lineNet - tax; if (item.family === 'IVA') model.vat += tax; else model.inc += tax

 return tax }
    /** Lo quitado vuelve con su costo solo si se pidió; los insumos de un plato ya preparado no vuelven. */
    const giveBack = (line: SoldLine, p: Part, qty: number, cost: bigint) => { if (fate !== 'RESTOCK' || (!p.extra && line.item.recipe.length > 0)) return; p.unit.stock += qty; p.unit.value += cost; model.cost -= cost; margin(p.extra ? p.unit.id : line.item.id).cost -= cost }

    if (dropped) { dropped.item.unitsSold -= dropped.qty; for (const p of dropped.parts) if (p.cost !== null) giveBack(dropped, p, p.qty, p.cost) }
    const next: Sale = { ...sale, corrected: true, ref: quote.reference, at: clock, day: day(), due: net, net, extraCharges: false, closed: false, lines: [...lines.map((l, i) => {
      const lineNet = l.gross - shares[i]; const { item } = l.line

      item.unitsSold += l.qty - l.line.qty
      const parts = l.line.parts.map(p => {
        const qty = p.extra || l.qty === l.line.qty ? p.qty : l.qty; const cost = p.cost === null ? null : halfUp(p.cost * BigInt(qty), BigInt(p.qty))

        if (p.cost !== null) giveBack(l.line, p, p.qty - qty, p.cost - cost!)

        return { ...p, qty, cost, restocked: 0, costReturned: 0n }
      })

      return { item, qty: l.qty, extras: l.line.extras, returned: 0, net: lineNet, tax: record(item, lineNet), parts }
    }), ...added.map((x, i) => {
      const lineNet = x.gross - shares[lines.length + i]; const cost = x.item.managed ? issue(x.item, x.qty) : null; const m = margin(x.item.id)

      x.item.unitsSold += x.qty; model.cost += cost ?? 0n; m.cost += cost ?? 0n; if (cost === null) { m.unknown = true; newUnknown.add(day()) }

      return { item: x.item, qty: x.qty, extras: 0, returned: 0, net: lineNet, tax: record(x.item, lineNet), parts: [{ unit: x.item as Unit, qty: x.qty, extra: false, cost, restocked: 0, costReturned: 0n }] }
    })] }

    // La venta corregida cuenta una vez: la versión anterior sale del bruto y no es una devolución.
    sale.closed = true; sale.refunded = sale.net; model.gross += net - sale.net; model.replaced += sale.net; model.corrected += net - sale.net; model.corrections++; replacedRefs.add(sale.ref); model.discounts += off - (offOf.get(sale.ref) ?? 0n); sales.push(next); offOf.set(next.ref, off)
    if (sale.cash) model.cash += net - sale.net; else model.transfer += net - sale.net
  }
  const pay = async () => {
    const invoice = pick(invoices.filter(i => i.pending > 0n))

 if (!invoice) return
    const amount = rnd() < 0.5 ? invoice.pending : halfUp(invoice.pending, 3n)

    if (amount === 0n) return
    const r = await lazy().purchases.Mutation.paySupplier(null, { idempotencyKey: `sim-pay-${seed}-${++n}`, input: { thirdPartyId: supplierId, method: 'BANK', amount: money(amount), reference: `B-${n}`, applications: [{ invoiceId: invoice.id, amount: money(amount) }] } }, context)

    if (!r.success) { rejected.push(`pago a proveedor: ${r.code} ${r.message}`)

 return }
    invoice.untouched = false; invoice.pending -= amount; model.bank += amount
  }
  const creditNote = async () => {
    // Solo sobre facturas sin pagos y con existencias suficientes: devuelve mercancía al proveedor (hasta agotarla).
    const invoice = pick(invoices.filter(i => i.untouched && i.item.managed && i.item.stock >= 1))

 if (!invoice) return
    const qty = int(1, Math.min(invoice.qty, invoice.item.stock, rnd() < 0.4 ? 40 : 4))
    const r = await lazy().purchases.Mutation.registerSupplierCreditNote(null, { idempotencyKey: `sim-nc-${seed}-${++n}`, input: { invoiceId: invoice.id, docNumber: `NC-${n}`, issueDate: day(), reason: 'Simulada', lines: [{ invoiceLineId: invoice.lineId, qty }] } }, context)

    if (!r.success) { rejected.push(`nota crédito: ${r.code} ${r.message}`)

 return }
    invoice.untouched = false; invoice.pending -= cents(r.creditNote.total)
    // Sale al costo de esa compra (base, más el impuesto no descontable). Si agota la existencia sale todo el valor y la diferencia va a 6135.
    const cost = invoice.item.family === 'IVA' ? invoice.unit * BigInt(qty) : cents(r.creditNote.total); const all = qty === invoice.item.stock
    // Parcial que consumiría todo el valor que queda: sale al promedio y las demás conservan el suyo.
    const out = all ? invoice.item.value : cost >= invoice.item.value ? halfUp(invoice.item.value * BigInt(qty), BigInt(invoice.item.stock)) : cost

    model.cost += out - cost; invoice.item.stock -= qty; invoice.item.value -= out
    if (invoice.item.value < 0n) problems.push(`nota crédito dejó la capa de ${invoice.item.name} en ${money(invoice.item.value)}`)
  }
  /** Primera operación que separa la capa de costo del modelo (POS_SIM_TRACE=1). */
  const drifted = new Set<string>()
  const trace = async (step: string) => {
    if (process.env.POS_SIM_TRACE !== '1') return
    for (const layer of await q(`SELECT "unitId","qtyOnHand","valueMinor" FROM "${t()}.inventory_cost_layers"`)) {
      const item = units().find(i => i.id === layer.unitId)

      if (!item || drifted.has(item.id) || (Number(layer.qtyOnHand) === item.stock && String(layer.valueMinor) === String(item.value))) continue
      drifted.add(item.id); problems.push(`TRAZA paso ${step}: ${item.name} capa ${layer.qtyOnHand}/${money(BigInt(String(layer.valueMinor)))}, modelo ${item.stock}/${money(item.value)}`)
      const last = await q(`SELECT "delta","unitCostMinor","valueDeltaMinor","sourceDocType","reason" FROM "${t()}.stock_history" WHERE "pId"=:id ORDER BY "createdAt" DESC LIMIT 2`, { id: item.id })

 problems.push(`TRAZA ${JSON.stringify(last)}`)
    }
  }
  const verify = async () => {
    const b = await balances(); const at = (code: string) => b[code] ?? 0n

    check('Libro cuadrado', Object.values(b).reduce((x, y) => x + y, 0n), 0n)
    check('Conciliador', await reconcile(q, t(), STORE), EMPTY_REPORT)
    check('Auditor de integridad', await auditReconcile(q, t(), STORE), EMPTY_AUDIT)
    // Inventario: modelo = existencias = capas = cuenta 1435.
    const layers = await q(`SELECT "unitId","qtyOnHand","valueMinor" FROM "${t()}.inventory_cost_layers"`)

    for (const item of units()) {
      const [row] = item.type === 'PRODUCT' ? await q(`SELECT "stock" FROM "${t()}.product_models" WHERE "pId"=:id`, { id: item.id }) : await q(`SELECT "stock" FROM "${t()}.products_extras" WHERE "exPid"=:id`, { id: item.id }); const layer = layers.find(l => l.unitId === item.id)

      check(`Existencias ${item.name}`, Number(row.stock), item.managed ? item.stock : 0)
      check(`Capa ${item.name}`, [Number(layer?.qtyOnHand ?? 0), BigInt(String(layer?.valueMinor ?? 0))], [item.stock, item.value])
    }
    check('1435 inventario', at('1435'), units().reduce((a, i) => a + i.value, 0n))
    check('6135 costo de ventas', at('6135'), model.cost)
    check('519530 mermas', at('519530'), model.losses)
    check('2205 proveedores', -at('2205'), invoices.reduce((a, i) => a + i.pending, 0n))
    check('4135 ingreso', -at('4135'), model.revenue)
    check('28150501 propinas', -at('28150501'), model.tips)
    check('41359501 domicilios del comercio', -at('41359501'), model.delivery)
    check('28150502 domicilios de terceros', -at('28150502'), model.thirdParty)
    check('1105 caja', at('1105'), model.cash)
    check('Saldo esperado de caja', BigInt((await lazy().cash.operations.getSession(sessionId)).expectedBalanceMinor), model.cash)
    check('138095 por liquidar', at('138095'), model.transfer)
    check('Devoluciones sin impuesto + impuesto devuelto = devuelto', at('4175') + (at('2408') + model.vat) + (at('2495') + model.inc), model.refunds + model.replaced)

    // Cada día por separado, que es lo que ve «Ganancia del día»: ingreso, costo y utilidad = libro de ese día.
    const daily = Object.values(lazy().dashboard as Record<string, any>).find(v => v?.Query?.getDashboardSalesTrend)
    const days = await daily.Query.getDashboardSalesTrend(null, { filter: { preset: 'custom', from: '2026-02-27', to: day(), timezone: 'America/Bogota', granularity: 'day' }, metrics: ['revenue_ex_tax', 'net_cogs', 'gross_profit', 'delivery_income'] }, context)

    for (const point of days.points as Array<{ bucket: string, status: string, metrics: Array<{ id: string, value: number | null }> }>) {
      if (point.status === 'future') continue
      const date = point.bucket.slice(0, 10); const f = await balances(date, date); const flow = (code: string) => f[code] ?? 0n
      const [revenue, cost, profit] = ['revenue_ex_tax', 'net_cogs', 'gross_profit'].map(id => point.metrics.find(m => m.id === id)?.value ?? null)
      const unknown = newUnknown.has(date) || sales.some(s => s.day === date && !s.corrected && s.lines.some(l => l.parts.some(p => p.cost === null)))

      check(`día ${date} ingreso`, cents(revenue), -(flow('4135') + flow('4175')))
      check(`día ${date} costo`, cost === null ? null : cents(cost), unknown ? null : flow('6135'))
      check(`día ${date} domicilios`, cents(point.metrics.find(m => m.id === 'delivery_income')?.value), -flow('41359501'))
      check(`día ${date} ganancia`, profit === null ? null : cents(profit), unknown ? null : -(flow('4135') + flow('4175') + flow('41359501')) - flow('6135'))
      if (!unknown && (flow('4135') !== 0n || flow('4175') !== 0n || flow('6135') !== 0n)) profitDays++
    }

    // Reportes del periodo completo y de tres ventanas al azar: todos contra el libro y sumables por día.
    const windows: Array<[string, string]> = [['2026-02-27', day()], ['2026-02-27', '2026-03-31'], ['2026-04-01', day()], ['2026-03-01', '2026-03-31']]
    const dash = Object.values(lazy().dashboard as Record<string, any>).find(v => v?.Query?.getDashboardSalesTrend)

    for (const [from, to] of windows) {
      if (from > to) continue
      const w = `[${from}..${to}]`; const f = await balances(from, to); const flow = (code: string) => f[code] ?? 0n
      const build = async (id: string) => await new (lazy().ReportDataService)(t()).build(id, from, to, 'America/Bogota')
      const [summary, detail, byDay, byMethod, byProduct, marginReport, taxes, profit, cancelled] = await Promise.all(['sales.summary', 'sales.detail', 'sales.byDay', 'sales.byPaymentMethod', 'sales.byProduct', 'financial.productMargin', 'financial.taxes', 'financial.profit', 'sales.cancelled'].map(build))

      void cancelled
      const sum = (rows: Array<Record<string, unknown>>, key: string) => rows.reduce((a, r) => a + cents(r[key]), 0n)
      const metric = (name: string) => cents(summary.rows.find((r: { metric: string }) => r.metric === name)?.value)
      const netLedger = -(flow('4135') + flow('4175') + flow('2408') + flow('2495'))

      check(`${w} sales.summary neto = libro`, metric('Ventas netas'), netLedger)
      check(`${w} sales.summary bruto − devoluciones = neto`, metric('Ventas brutas') - metric('Devoluciones del periodo'), metric('Ventas netas'))
      check(`${w} Σ sales.detail = neto`, sum(detail.rows, 'total'), netLedger)
      check(`${w} Σ sales.byDay = neto`, sum(byDay.rows, 'total'), netLedger)
      check(`${w} Σ sales.byProduct = neto`, sum(byProduct.rows, 'total'), netLedger)
      check(`${w} Σ sales.byPaymentMethod = neto + propinas + domicilio`, sum(byMethod.rows, 'total'), netLedger - flow('28150501') - flow('28150502') - flow('41359501') - flow('2815') - flow('4145') - flow('2895'))
      const tr = await dash.Query.getDashboardSalesTrend(null, { filter: { preset: 'custom', from, to, timezone: 'America/Bogota' }, metrics: ['gross_sales', 'net_sales', 'revenue_ex_tax', 'refunds', 'tax_collected', 'cogs', 'net_cogs', 'gross_profit', 'orders', 'discounts', 'units_sold', 'sale_corrections', 'corrected_sales'] }, context)
      const m = Object.fromEntries((tr.metrics as Array<{ id: string, value: number | null }>).map(x => [x.id, x.value]))

      check(`${w} tablero neto`, cents(m.net_sales), netLedger)
      check(`${w} tablero ingreso sin impuestos`, cents(m.revenue_ex_tax), -(flow('4135') + flow('4175')))
      check(`${w} tablero impuestos`, cents(m.tax_collected), -(flow('2408') + flow('2495')))
      // Lo vendido sin control de inventario no tiene costo conocido: el tablero no puede dar costo ni utilidad.
      const unknownCost = sales.some(s => s.day >= from && s.day <= to && s.lines.some(l => l.parts.some(p => p.cost === null)))

      check(`${w} tablero costo neto`, m.net_cogs === null ? null : cents(m.net_cogs), unknownCost ? null : flow('6135'))
      check(`${w} tablero utilidad = ingreso + domicilios − costo`, m.gross_profit === null ? null : cents(m.gross_profit), unknownCost ? null : -(flow('4135') + flow('4175') + flow('41359501')) - flow('6135'))
      check(`${w} tablero devoluciones = resumen`, cents(m.refunds), metric('Devoluciones del periodo'))
      check(`${w} Σ puntos del tablero = total`, (tr.points as Array<Record<string, unknown>> ?? []).reduce((a, p) => a + cents(p.revenue), 0n), cents(tr.totalRevenue))
      const line = (label: RegExp) => cents(profit.rows.find((r: { line: string }) => label.test(r.line))?.amount)

      check(`${w} financial.profit ingreso`, line(/^Ingresos operacionales/), -(flow('4135') + flow('41359501')))
      check(`${w} financial.profit costo`, -line(/^Costo de ventas/), flow('6135'))
      const pl = await lazy().reports.Query.profitAndLoss(null, { from, to }, context)

      check(`${w} P&G GraphQL`, [cents(pl.operatingRevenue), cents(pl.salesReturns), cents(pl.costOfSales)], [-(flow('4135') + flow('41359501')), flow('4175'), flow('6135')])
      if (m.gross_profit !== null) check(`${w} utilidad del tablero = P&G`, cents(m.gross_profit), cents(pl.grossProfit))
      check(`${w} financial.taxes = 2408 + 2495`, cents(taxes.summary.find((x: { label: string }) => x.label === 'Impuesto neto')?.value), -(flow('2408') + flow('2495')))
      check(`${w} productMargin ingreso`, cents(marginReport.summary.find((x: { label: string }) => x.label === 'Ingreso neto')?.value), -(flow('4135') + flow('4175')))
      if (from === '2026-02-27' && to === day()) {
        check('Bruto vendido (modelo)', metric('Ventas brutas'), model.gross)
        check('Descuentos (modelo)', metric('Descuentos'), model.discounts)
        check('Devuelto (modelo)', metric('Devoluciones del periodo'), model.refunds)
        check('Pedidos: una venta corregida cuenta una vez', [m.orders, byDay.rows.reduce((a: number, r: { orders: number }) => a + r.orders, 0), metric('Ventas originales') / 100n], [model.saleCount, model.saleCount, BigInt(model.saleCount)])
        check('Correcciones (modelo)', [cents(m.sale_corrections), m.corrected_sales, metric('Ventas corregidas') / 100n], [model.corrected, model.corrections, BigInt(model.corrections)])
        check('Descuentos del tablero (modelo)', cents(m.discounts), model.discounts)
        check('Unidades vendidas del tablero', m.units_sold, sales.filter(s => !replacedRefs.has(s.ref)).reduce((a, s) => a + s.lines.reduce((x, l) => x + l.qty, 0), 0))
        // 6135 también recibe diferencias de precio de compra (facturas y notas crédito): no son costo de ninguna venta.
        const costBy = async (own: boolean) => BigInt(String((await q(`SELECT COALESCE(SUM(l."debitMinor"-l."creditMinor"),0) AS v FROM "${t()}.journal_entry_lines" l JOIN "${t()}.journal_entries" e ON e."id"=l."entryId"
          JOIN "${t()}.accounting_accounts" a ON a."id"=l."accountId" WHERE a."code"='6135' AND e."accountingDate" BETWEEN :from AND :to AND e."sourceType" ${own ? '' : 'NOT'} IN ('SALE_COST','REFUND_COST')`, { from, to }))[0].v))
        // Un producto con ventas sin costo (control apagado) queda pendiente: su costo conocido no se publica como margen.
        const complete = [...margins.values()].filter(m => !m.unknown).reduce((a, m) => a + m.cost, 0n)

        check('Costo del reporte de margen = modelo de lo costeado', sum(marginReport.rows.filter((x: { cost: unknown }) => x.cost !== null), 'cost'), complete)
        check('6135 de ventas y devoluciones = modelo', await costBy(true), [...margins.values()].reduce((a, m) => a + m.cost, 0n))
        const foreign = (await q(`SELECT DISTINCT e."sourceType" AS st FROM "${t()}.journal_entry_lines" l JOIN "${t()}.journal_entries" e ON e."id"=l."entryId" JOIN "${t()}.accounting_accounts" a ON a."id"=l."accountId"
          WHERE a."code"='6135' AND e."sourceType" NOT IN ('SALE_COST','REFUND_COST','SUPPLIER_CREDIT_NOTE','SUPPLIER_INVOICE','PURCHASE_RETURN')`)).map(r => String(r.st))

        check('Orígenes inesperados en 6135', foreign, []); check('6135 total', (await costBy(true)) + (await costBy(false)), flow('6135'))
      }
    }
  }

  beforeAll(async () => { await sandbox.setup() })
  afterAll(async () => { jest.useRealTimers(); await sandbox.teardown() })

  it(`${STEPS} operaciones: el modelo, el libro y todos los reportes coinciden al centavo`, async () => {
    const { cash, parties } = lazy()

    supplierId = (await parties.Mutation.createThirdParty(null, { input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Andina', isSupplier: true, isCustomer: false, paymentTermDays: 30 }, profile: { vatResponsible: true, validFrom: '2026-01-01' } }, context)).thirdParty.id
    const register = await cash.operations.saveRegister({ code: 'CAJA-1', name: 'Principal', defaultFloat: '0.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })
    const methods = await cash.financialMethodReader.findAll(STORE)

    cashId = methods.find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    transferId = methods.find((x: { financialKind: string }) => x.financialKind === 'BANK_TRANSFER').payId
    sessionId = (await cash.operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 10 }], source: 'TREASURY', reference: 'Cero', idempotencyKey: 'open-sim', selectedPaymentMethodIds: [cashId, transferId] })).id
    for (const [name, price, tax, rate, family, managed] of [['Gaseosa', 3333, 'IVA_19', 19, 'IVA', true], ['Pan', 1250, 'IVA_5', 5, 'IVA', true], ['Hamburguesa', 18900, 'INC_8', 8, 'INC', true], ['Arroz', 4100, 'IVA_EXCLUIDO', 0, null, true], ['Almuerzo', 15000, 'INC_8', 8, 'INC', false], ['Bandeja', 21000, 'INC_8', 8, 'INC', false]] as const) {
      const row = await sandbox.db.models.Product.schema(t()).create({ pName: name, pCode: name, ProPrice: price, pState: 1, idStore: STORE, manageStock: managed, stock: 0, taxCode: tax, priceIncludesTax: true })
      const id = String(row.get('pId'))
      const extra = await sandbox.db.models.ProductExtra.schema(t()).create({ pId: id, extraName: 'Extra', extraPrice: 777, exState: 1, state: 1, manageStock: name === 'Arroz' || name === 'Almuerzo', stock: 0, idStore: STORE })
      const fiscal = { tax, rate: BigInt(rate), family }

      items.push({ id, type: 'PRODUCT', name, price: BigInt(price) * 100n, ...fiscal, managed, stock: 0, value: 0n, extraPrice: 77700n, unitsSold: 0, recipe: [], toggles: name === 'Gaseosa',
        extra: { id: String(extra.get('exPid')), type: 'EXTRA', name: `Extra de ${name}`, ...fiscal, managed: name === 'Arroz' || name === 'Almuerzo', stock: 0, value: 0n } })
    }
    const { createMethod } = require('../../delivery/main/factories/delivery-services.factory').DeliveryServicesTenantFactory(STORE)

    couriers.own = await createMethod.execute({ code: 'PROPIO', name: 'Propio', mode: 'MERCHANT', defaultFeeMinor: null, allowFeeOverride: true, active: true }, actor.id)
    couriers.third = await createMethod.execute({ code: 'TERCERO', name: 'Tercero', mode: 'THIRD_PARTY_COLLECTED', defaultFeeMinor: null, allowFeeOverride: true, active: true }, actor.id)
    const named = (name: string) => items.find(i => i.name === name)!

    named('Bandeja').recipe = [{ unit: named('Arroz'), qty: 2 }, { unit: named('Pan'), qty: 1 }]
    await lazy().recipes().save(named('Bandeja').id, named('Bandeja').recipe.map(r => ({ ingredientId: r.unit.id, qty: r.qty })), actor.id)
    for (let i = 0; i < 4; i++) { tick(); await buy() }
    const actions: Array<[string, number, () => Promise<void>]> = [['venta', 50, sell], ['devolución', 18, refund], ['compra', 10, buy], ['entrada', 7, entry], ['merma', 5, waste], ['cancelación', 5, cancel], ['pago', 5, pay], ['nota crédito', 5, creditNote], ['control', 4, toggle], ['recepción', 8, receiveOnly], ['factura tardía', 7, billLate], ['corregir medio', 6, fixMethod], ['corregir venta', 10, fixContent]]

    for (let i = 0; i < STEPS; i++) {
      tick()
      let roll = rnd() * 140; const [name, , run] = actions.find(([, weight]) => (roll -= weight) < 0) ?? actions[0]

      log.push(name)
      try { await run(); await trace(`${i} ${name}`) } catch (e) { problems.push(`paso ${i} ${name}: excepción ${(e as Error).message}`) }
    }
    await verify()
    if (process.env.POS_SIM_TRACE === '1') {
      const dup = (await auditReconcile(q, t(), STORE)).duplicatedEconomicEntries

      for (const pair of dup.slice(0, 3)) for (const id of pair.split('=')) problems.push(`TRAZA duplicado ${JSON.stringify(await q(`SELECT e."sourceType",e."sourceId",e."accountingDate",a."code",l."debitMinor",l."creditMinor" FROM "${t()}.journal_entries" e JOIN "${t()}.journal_entry_lines" l ON l."entryId"=e."id" JOIN "${t()}.accounting_accounts" a ON a."id"=l."accountId" WHERE e."id"=:id`, { id }))}`)
    }
    const counts = log.reduce<Record<string, number>>((a, x) => ({ ...a, [x]: (a[x] ?? 0) + 1 }), {})

    process.stdout.write(`\nSIM ${seed} ${JSON.stringify(counts)} ventas=${model.saleCount} en espera=${parked} ajuste de costo por factura=${money(lateSold)} domicilios=${money(model.delivery)}/${money(model.thirdParty)} días con ganancia verificada=${profitDays} hasta=${day()} correcciones=${fixes.join(',')} rechazos=${rejected.length} diferencias=${problems.length}\n${[...rejected.slice(0, 12).map(x => `  R ${x}`), ...problems.slice(0, 40).map(x => `  D ${x}`)].join('\n')}\n`)
    expect(problems).toEqual([])
  })
})
