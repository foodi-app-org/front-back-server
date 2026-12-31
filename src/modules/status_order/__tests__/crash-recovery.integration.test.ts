/** @jest-environment node */
import { spawn } from 'node:child_process'
import path from 'node:path'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Interrupción abrupta del PROCESO (kill -9) mientras varias cajas registran ventas.
 * Comprueba que lo confirmado al cliente sigue ahí y que nada quedó a medias: venta, líneas,
 * inventario, kardex, pago, caja y asientos cuadran; integridad y claves foráneas intactas; un
 * reintento de lo que estaba en vuelo no duplica.
 *
 * NO prueba un corte de energía: el sistema operativo sobrevive al proceso y conserva lo que estaba
 * en su caché. Esa prueba exige cortar la alimentación del equipo (checklist, tarea 0.9).
 */
const STORE = 'store-crash-it'
const cashier = { id: 'cashier-crash', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)

jest.setTimeout(300_000)

type Row = Record<string, unknown>

describe('recuperación tras matar el proceso — integración SQLite', () => {
  const lazy = () => ({
    cash: require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier),
    orders: require('../interfaces/graphql/resolvers/order.resolver').orderResolvers
  })
  const select = async (sql: string, replacements: Row = {}): Promise<Row[]> =>
    await sandbox.db.connect().query(sql, { type: 'SELECT', replacements }) as Row[]
  const t = (name: string): string => `"${sandbox.db.tenant}.${name}"`
  // ADR-P10: sales are read through the light-history projections (same column names as before).
  const views = () => (require('../infrastructure/persistence/sale-history.views') as typeof import('../infrastructure/persistence/sale-history.views')).saleViewsForTenant(sandbox.db.tenant)
  let sessionId = ''
  let cashMethodId = ''
  const product = { A: '', B: '' }
  const INITIAL_STOCK = 100_000

  beforeAll(async () => {
    await sandbox.setup()
    const { cash } = lazy()
    const register = await cash.operations.saveRegister({ code: 'CAJA-1', name: 'Caja', defaultFloat: '100000.00', minimumFloat: '50000.00', closingTolerance: '0.00', blindCountRequired: false, active: true })

    cashMethodId = (await cash.financialMethodReader.findAll(STORE)).find((m: { financialKind: string }) => m.financialKind === 'CASH').payId
    sessionId = (await cash.operations.open({ registerId: register.id, details: [{ denominationMinor: '5000000', quantity: 2 }], source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-1', selectedPaymentMethodIds: [cashMethodId] })).id
    for (const [key, price] of [['A', 10000], ['B', 4000]] as const) {
      const row = await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName: `Producto ${key}`, pCode: `P-${key}`, ProPrice: price, pState: 1, idStore: STORE, manageStock: true, stock: INITIAL_STOCK })

      product[key] = String(row.get('pId'))
    }
  })
  afterAll(() => sandbox.teardown())

  /** Lanza un vendedor en otro proceso y lo mata con SIGKILL tras `killAfter` ventas confirmadas. */
  const runAndKill = (prefix: string, parallel: number, killAfter: number): Promise<{ committed: string[], attempted: string[] }> => new Promise((resolve, reject) => {
    const root = path.resolve(__dirname, '../../../..')
    const child = spawn(process.execPath, ['-r', 'ts-node/register/transpile-only', '-r', 'tsconfig-paths/register', path.join(__dirname, 'support/crash-seller.ts'),
      STORE, cashier.id, sessionId, cashMethodId, product.A, product.B, prefix, String(parallel)], { cwd: root, env: { ...process.env, TS_NODE_TRANSPILE_ONLY: 'true' } })
    const committed: string[] = []; const attempted: string[] = []; let buffer = ''; let killed = false; let stderr = ''

    child.stdout.on('data', chunk => {
      buffer += String(chunk)
      const lines = buffer.split('\n')

 buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (line.startsWith('ATTEMPT ')) attempted.push(line.slice(8).trim())
        if (line.startsWith('COMMITTED ')) committed.push(line.slice(10).trim())
        if (line.startsWith('ERROR ')) reject(new Error(line))
      }
      if (!killed && committed.length >= killAfter) { killed = true; child.kill('SIGKILL') }
    })
    child.stderr.on('data', chunk => { stderr += String(chunk) })
    child.on('exit', (code, signal) => (signal === 'SIGKILL' ? resolve({ committed, attempted }) : reject(new Error(`el vendedor terminó solo (${String(code)}): ${stderr.slice(-2000)}`))))
  })
  const invariants = async (): Promise<void> => {
    expect((await select('PRAGMA integrity_check'))[0]).toEqual({ integrity_check: 'ok' })
    expect(await select('PRAGMA foreign_key_check')).toEqual([])
    const sales = await select(`SELECT o."pCodeRef" AS ref, o."stPId" AS id, o."shoppingCartRefCode" AS cart, o."netTotal" AS net FROM ${(await views()).orders} o`)

    for (const sale of sales) {
      const [lines] = await select(`SELECT count(*) AS n FROM ${(await views()).carts} WHERE "shoppingCartRefCode" = :cart`, { cart: sale.cart })
      const [sold] = await select(`SELECT count(*) AS n FROM ${(await views()).sold} WHERE "pCodeRef" = :ref`, { ref: sale.ref })
      const [paid] = await select(`SELECT count(*) AS n, sum("amountAppliedMinor") AS minor FROM ${t('sale_payments')} WHERE "saleId" = :id AND "status" = 'CONFIRMED'`, { id: sale.id })
      const [moved] = await select(`SELECT count(*) AS n FROM ${t('cash_movements')} m JOIN ${t('sale_payments')} p ON p."id" = m."paymentId" WHERE p."saleId" = :id`, { id: sale.id })
      const [kardex] = await select(`SELECT count(*) AS n FROM ${t('stock_history')} WHERE "sourceDocType" = 'SALE' AND "sourceDocId" = :ref`, { ref: sale.ref })

      expect({ ref: sale.ref, lines: Number(lines.n), sold: Number(sold.n), payments: Number(paid.n), minor: Number(paid.minor), cash: Number(moved.n), kardex: Number(kardex.n) })
        .toEqual({ ref: sale.ref, lines: 2, sold: 2, payments: 1, minor: Math.round(Number(sale.net) * 100), cash: 1, kardex: 2 })
    }
    // Nada a medias: no hay líneas, pagos ni kardex de ventas que no existen.
    expect(await select(`SELECT "shoppingCartRefCode" FROM ${(await views()).carts} WHERE "shoppingCartRefCode" NOT IN (SELECT "shoppingCartRefCode" FROM ${(await views()).orders})`)).toEqual([])
    expect(await select(`SELECT "sourceDocId" FROM ${t('stock_history')} WHERE "sourceDocType" = 'SALE' AND "sourceDocId" NOT IN (SELECT "pCodeRef" FROM ${(await views()).orders})`)).toEqual([])
    // Existencias = inicial − unidades vendidas; el kardex dice lo mismo.
    for (const id of [product.A, product.B]) {
      const [row] = await select(`SELECT "stock" FROM ${t('product_models')} WHERE "pId" = :id`, { id })
      const [sold] = await select(`SELECT count(*) AS n FROM ${(await views()).sold} WHERE "optionalProductId" = :id`, { id })
      const [delta] = await select(`SELECT COALESCE(sum("delta"), 0) AS d FROM ${t('stock_history')} WHERE "pId" = :id`, { id })

      expect(Number(row.stock)).toBe(INITIAL_STOCK - Number(sold.n))
      expect(Number(delta.d)).toBe(-Number(sold.n))
    }
    // Caja: saldo esperado = fondo + lo cobrado. Contabilidad: débitos = créditos.
    const [collected] = await select(`SELECT COALESCE(sum("amountAppliedMinor"), 0) AS m FROM ${t('sale_payments')} WHERE "status" = 'CONFIRMED'`)

    expect(BigInt((await lazy().cash.operations.getSession(sessionId)).expectedBalanceMinor)).toBe(BigInt(10_000_000) + BigInt(Number(collected.m)))
    const [books] = await select(`SELECT COALESCE(sum("debitMinor"), 0) AS d, COALESCE(sum("creditMinor"), 0) AS c FROM ${t('journal_entry_lines')}`)

    expect(Number(books.d)).toBe(Number(books.c))
  }

  it.each([[1, 15], [3, 30]])('con %i caja(s) en paralelo, matar el proceso no pierde lo confirmado ni deja ventas a medias', async (parallel, killAfter) => {
    const prefix = `K${parallel}`
    const { committed, attempted } = await runAndKill(prefix, parallel, killAfter)

    expect(committed.length).toBeGreaterThanOrEqual(killAfter)
    const stored = new Set((await select(`SELECT "pCodeRef" AS ref FROM ${(await views()).orders} WHERE "pCodeRef" LIKE :p`, { p: `${prefix}-%` })).map(row => String(row.ref)))

    for (const ref of committed) expect(stored.has(ref)).toBe(true)
    await invariants()

    // Reintento de todo lo que estaba en vuelo: cada referencia queda registrada una sola vez.
    const inFlight = attempted.filter(ref => !committed.includes(ref))

    for (const ref of inFlight) {
      const items = Number(ref.slice(ref.lastIndexOf('-') + 1)) % 2 === 0 ? [product.A, product.B] : [product.B, product.A]

      await lazy().orders.Mutation.registerSalesStore(null, {
        input: items.map((pId, i) => ({ pId, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}-${i}`, cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] })),
        pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: cashMethodId, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: 14000,
        paymentInput: { methodId: cashMethodId, amountApplied: '14000.00', cashTendered: '14000.00', expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }
      }, { restaurant: STORE, User: { id: cashier.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })
    }
    const counts = await select(`SELECT "pCodeRef" AS ref, count(*) AS n FROM ${(await views()).orders} WHERE "pCodeRef" LIKE :p GROUP BY "pCodeRef" HAVING count(*) > 1`, { p: `${prefix}-%` })

    expect(counts).toEqual([])
    await invariants()
  })
})
