/** @jest-environment node */
import { spawn } from 'node:child_process'
import path from 'node:path'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import { NequiSimulator } from './nequi-simulator'

/** Nequi aprueba y el proceso muere antes de escribir: al volver a arrancar se resuelve el estado real, una sola vez. */
const STORE = '2e9d25ef-92fb-5a6e-affd-76183cfbb188'
const cashier = { id: 'cashier-c', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)

jest.setTimeout(240_000)
process.env.POS_NEQUI_ENVIRONMENT = 'QA'
process.env.POS_FISCAL_MASTER_KEY = Buffer.alloc(32, 7).toString('base64')

describe('caída del proceso con el pago aprobado — integración SQLite', () => {
  const nequi = new NequiSimulator({ 'client-a': 'secret-a' })
  const main = () => ({ factory: require('../main/wallet.factory') as typeof import('../main/wallet.factory'), worker: require('../main/wallet-worker') as typeof import('../main/wallet-worker') })
  const select = async (sql: string): Promise<Array<Record<string, any>>> => await sandbox.db.connect().query(sql, { type: 'SELECT' }) as Array<Record<string, any>>
  const t = (name: string): string => `"${sandbox.db.tenant}.${name}"`
  let sessionId = ''; let wallet = ''; let product = ''

  beforeAll(async () => {
    await sandbox.setup()
    const services = require('../../cash_management/main/factories/cash-services.factory').CashServicesTenantFactory(cashier)
    const drawer = await services.operations.saveRegister({ code: 'CAJA-1', name: 'Caja', defaultFloat: '0.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true })

    wallet = String((await sandbox.db.models.PaymentMethod.schema(sandbox.db.tenant).create({ name: 'Nequi QR', icon: 'IconQr', type: 'STATIC', paymentPriority: 30, state: 'active' })).get('payId'))
    await sandbox.db.connect().query(`UPDATE ${t('payment_methods')} SET "financialKind"='DIGITAL_WALLET' WHERE "payId"='${wallet}'`)
    sessionId = (await services.operations.open({ registerId: drawer.id, details: [{ denominationMinor: '5000000', quantity: 1 }], source: 'TREASURY', reference: 'Fondo', idempotencyKey: 'open-1', selectedPaymentMethodIds: [wallet] })).id
    product = String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName: 'Unidad', pCode: 'U-1', ProPrice: 100, pState: 1, idStore: STORE, manageStock: true, stock: 1000 })).get('pId'))
    const { NequiGateway } = require('../infrastructure/nequi/nequi-gateway') as typeof import('../infrastructure/nequi/nequi-gateway')

    main().factory.configureWallet({ gateway: new NequiGateway(nequi.transport) })
    await main().factory.walletContext(STORE).service.saveAccount(cashier.id, { payId: wallet, merchantCode: 'NIT_1', clientId: 'client-a', clientSecret: 'secret-a', apiKey: 'key-a' })
  })
  afterAll(() => sandbox.teardown())

  const crash = (ref: string, point: string): Promise<{ id: string, qrValue: string, value: string }> => new Promise((resolve, reject) => {
    const command = JSON.stringify({
      input: [{ pId: product, shoppingCartRefCode: `C-${ref}`, refCodePid: `R-${ref}`, cantProducts: 3, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, shoppingCartRefCode: `C-${ref}`, payId: wallet, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: 300,
      paymentInput: { methodId: wallet, amountApplied: '300.00', idempotencyKey: `payment:${ref}`, confirmed: true }
    })
    const child = spawn(process.execPath, ['-r', 'ts-node/register/transpile-only', '-r', 'tsconfig-paths/register', path.join(__dirname, 'crash-checkout.ts'), STORE, cashier.id, command, point],
      { cwd: path.resolve(__dirname, '../../../..'), env: { ...process.env, TS_NODE_TRANSPILE_ONLY: 'true' } })
    let output = ''

    child.stdout.on('data', chunk => { output += String(chunk) })
    child.stderr.on('data', chunk => { output += String(chunk) })
    child.on('exit', (_code, signal) => {
      const line = output.split('\n').find(item => item.startsWith('QR '))

      if (signal === 'SIGKILL' && line) resolve(JSON.parse(line.slice(3))); else reject(new Error(output.slice(-2000)))
    })
  })

  it.each([['K-1', 'AFTER_RECEIPT', 'HELD'], ['K-2', 'BEFORE_RECEIPT', undefined]])('%s %s', async (ref, point, held) => {
    const qr = await crash(ref, point)

    expect(await select(`SELECT "saleId" FROM ${t('sale_index')} WHERE "pCodeRef"='${ref}'`)).toEqual([])
    expect((await select(`SELECT "status" FROM ${t('wallet_receipts')} WHERE "checkoutId"='${qr.id}'`))[0]?.status).toBe(held)
    // Nequi conserva el pago; el equipo arranca de nuevo y su proceso de fondo lo retoma sin que nadie abra la venta.
    nequi.payments.set(qr.qrValue, { value: qr.value, status: '35', trnId: `M-${ref}`, merchant: 'NIT_1' })
    await sandbox.db.connect().query(`UPDATE ${t('wallet_attempts')} SET "nextCheckAtMs"=0 WHERE "nextCheckAtMs" IS NOT NULL`)
    await Promise.all([main().worker.runWallet(STORE), main().worker.runWallet(STORE)])
    await main().worker.runWallet(STORE)

    expect(await main().factory.walletContext(STORE).service.view(qr.id)).toMatchObject({ checkout: { status: 'COMPLETED' }, outstandingMinor: BigInt(0), receipts: [{ status: 'APPLIED' }] })
    const paid = await select(`SELECT p."amountAppliedMinor" AS minor FROM ${t('sale_payments')} p JOIN ${t('sale_index')} s ON s."saleId"=p."saleId" WHERE s."pCodeRef"='${ref}'`)

    expect(paid.map(row => Number(row.minor))).toEqual([30_000])
    expect((await select('PRAGMA integrity_check'))[0]).toEqual({ integrity_check: 'ok' })
  })
})
