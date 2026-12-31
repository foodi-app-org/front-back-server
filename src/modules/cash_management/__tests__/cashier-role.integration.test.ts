/** @jest-environment node */
import { createTenantSandbox } from './support/tenant-sandbox'

/**
 * H-08: una cuenta Cajero (rol sembrado por la migración real) trabaja su caja con la política y los resolvers reales,
 * y no alcanza contabilidad, costos ni turnos ajenos. Un rol antiguo con `finance` conserva todo.
 */
const STORE = 'cashier-role-it'
const OWNER = 'owner-cashier'
const CASHIER = 'user-cashier'
const LEGACY = 'user-legacy'
const BUYER = 'user-buyer'
const sandbox = createTenantSandbox(STORE, { id: OWNER })

jest.setTimeout(180_000)

type Args = Record<string, unknown>
type Row = Record<string, any>
let root: { Query: Record<string, any>, Mutation: Record<string, any> }
let menuOf: (user: string) => Promise<Record<string, string[]>>
let employeeId = ''
const roles: Record<string, string> = {}
const ids: Record<string, string> = {}
const context = (user: string) => ({
  User: { id: user, restaurant: { idStore: STORE } }, restaurant: STORE, pubsub: { publish: jest.fn(async () => undefined) }
})
const call = async (user: string, kind: 'Query' | 'Mutation', name: string, args: Args = {}): Promise<any> => {
  if (typeof root[kind][name] !== 'function') throw new Error(`Sin resolver: ${name}`)

  return await root[kind][name](null, args, context(user), {})
}
const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try { await promise

 return 'ALLOWED' } catch (error) {
    // La caja lanza su propio error con `code` cuando el resolver no lo traduce a GraphQL.
    const { extensions, code, message } = error as Error & { extensions?: { code?: string }, code?: string }

    return String(extensions?.code ?? code ?? message)
  }
}
const tenant = () => sandbox.db.tenant
const roleRows = async (): Promise<Row[]> => {
  const rows = await sandbox.db.models.Role.schema(tenant()).findAll({ attributes: ['idRole', 'name', 'permissions', 'priority', 'state', 'createdAt'], raw: true }) as unknown as Row[]

  return rows.map(row => ({ ...row, permissions: typeof row.permissions === 'string' ? JSON.parse(row.permissions) : row.permissions }))
}
const migration = () => require('@modules/roles/infrastructure/db/sequelize/migrations/dml/20261228120000-add-cashier-role')
const bills = (tens: number) => [{ denominationMinor: '1000000', quantity: tens }]
const openShift = async (user: string, registerId: string, key: string): Promise<Row> => await call(user, 'Mutation', 'openCashSession', {
  input: { registerId, details: bills(5), source: 'TREASURY', reference: 'Fondo', idempotencyKey: key, selectedPaymentMethodIds: [ids.cash] }
})
const own = async (user: string, id: string): Promise<Row> => await call(user, 'Query', 'getCashSession', { id })
const sell = async (user: string, sessionId: string, ref: string) => await call(user, 'Mutation', 'registerSalesStore', {
  input: [{ pId: ids.product, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}`, cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] }],
  pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: ids.cash, cashSessionId: sessionId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: 20000,
  paymentInput: { methodId: ids.cash, amountApplied: '20000.00', cashTendered: '20000.00', expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }
})

beforeAll(async () => {
  await sandbox.setup()
  const { applyAuthorization } = require('@shared/infrastructure/authorization/authorize')
  const resolvers = require('@shared/infrastructure/graphql/resolvers').default
  const { modulesResolvers } = require('@modules/modules/interfaces/graphql/resolvers/modules.resolver')

  root = applyAuthorization(resolvers)
  menuOf = async user => {
    const ctx = context(user)
    const modules = await root.Query.modules(null, {}, ctx, {}) as Array<{ dataValues: { mId: string, mPath: string } }>

    return Object.fromEntries(await Promise.all(modules.map(async module => [
      module.dataValues.mPath,
      (await modulesResolvers.Type.Module.subModules(module, {}, ctx) as Array<{ dataValues?: { smPath: string }, smPath?: string }>)
        .map(sub => String(sub.dataValues?.smPath ?? sub.smPath))
    ])))
  }

  const { models } = sandbox.db
  const { SequelizeEmployeeModel } = require('@modules/employees/infrastructure/db/sequelize/models/sequelize-employee.model')

  roles.cashier = (await roleRows()).find(role => role.name === 'CAJERO')?.idRole
  roles.legacy = (await models.Role.schema(tenant()).create({
    idStore: STORE, name: 'ENCARGADO', priority: 9, state: 1,
    permissions: { orders: ['read', 'create'], finance: ['read', 'create', 'update', 'approve', 'export'], employees: ['read', 'update'] }
  } as never)).get('idRole') as string
  roles.seller = (await models.Role.schema(tenant()).create({
    idStore: STORE, name: 'VENDEDOR', priority: 10, state: 1, permissions: { orders: ['read', 'create'] }
  } as never)).get('idRole') as string
  // Aprueba compras, edita en finanzas y trabaja su caja, pero no puede sacar dinero de ella.
  roles.buyer = (await models.Role.schema(tenant()).create({
    idStore: STORE, name: 'COMPRADOR', priority: 11, state: 1, permissions: { orders: ['read', 'create'], cash: ['read', 'create'], purchases: ['read', 'approve'], finance: ['update'] }
  } as never)).get('idRole') as string
  for (const [user, role] of [[CASHIER, roles.cashier], [LEGACY, roles.legacy], [BUYER, roles.buyer]]) {
    await models.User.schema('public').create({ id: user, email: `${user}@test.local`, name: user } as never)
    const employee = await SequelizeEmployeeModel.schema(tenant()).create({ idStore: STORE, idUser: user, idRole: role, status: 'ACTIVE', eState: 1, eEmail: `${user}@test.local` })

    if (user === CASHIER) employeeId = employee.eId
  }

  const register = async (code: string, blindCountRequired: boolean) => (await call(OWNER, 'Mutation', 'saveCashRegister', {
    input: { code, name: code, defaultFloat: '0.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired, active: true }
  })).id as string

  ids.blind = await register('CAJA-1', true)
  ids.open = await register('CAJA-2', false)
  ids.cash = (await call(CASHIER, 'Query', 'getFinancialPaymentMethods') as Row[]).find(method => method.financialKind === 'CASH')!.payId
  const product = async (name: string, manageStock: boolean, stock: number) => String((await models.Product.schema(tenant()).create({
    pName: name, pCode: name, ProPrice: 20000, pState: 1, idStore: STORE, manageStock, stock
  } as never)).get('pId'))

  ids.product = await product('Arroz', true, 50)
  ids.dish = await product('Plato', false, 0)
  await call(OWNER, 'Mutation', 'openInventoryValuation', { idempotencyKey: 'cashier-valuation', lines: [{ unitType: 'PRODUCT', unitId: ids.product, unitCost: '12000' }] })
  // Una compra con costo y proveedor: es lo que el Cajero no debe ver en lotes ni kardex.
  const supplier = await call(OWNER, 'Mutation', 'createThirdParty', {
    input: { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Proveedor A', isSupplier: true, isCustomer: false, paymentTermDays: 30 }, profile: { vatResponsible: false, validFrom: '2026-01-01' }
  })

  expect(await call(OWNER, 'Mutation', 'receiveGoods', {
    idempotencyKey: 'cashier-receipt', input: { thirdPartyId: supplier.thirdParty.id, lines: [{ unitType: 'PRODUCT', unitId: ids.product, qty: 5, unitCost: '12500' }] }
  })).toMatchObject({ success: true })
  expect(await call(OWNER, 'Mutation', 'saveProductRecipe', { productId: ids.dish, lines: [{ ingredientId: ids.product, qty: 1 }] })).toMatchObject({ success: true })
})
afterAll(() => sandbox.teardown())

describe('rol predefinido', () => {
  it('se siembra una vez, sin tocar los demás roles, y nunca reemplaza uno del comercio', async () => {
    const { CASHIER_PERMISSIONS } = require('@modules/roles/domain/cashier-role')
    const before = await roleRows()

    expect(before.find(role => role.name === 'CAJERO')).toMatchObject({ state: 1, permissions: CASHIER_PERMISSIONS })
    expect(before.find(role => role.name === 'SUPERADMIN')?.permissions.cash).toEqual(['read', 'create', 'update'])
    const queryInterface = sandbox.db.connect().getQueryInterface()

    await migration().up(queryInterface, tenant())
    expect((await roleRows()).map(({ idRole, name, permissions, priority }) => ({ idRole, name, permissions, priority })))
      .toEqual(before.map(({ idRole, name, permissions, priority }) => ({ idRole, name, permissions, priority })))

    // El comercio ya tenía su «Cajero», escrito de otra forma, inactivo y con otros permisos.
    const Role = sandbox.db.models.Role.schema(tenant())

    await Role.update({ name: ' Cajero ', state: 0, permissions: { orders: ['read'] } } as never, { where: { idRole: roles.cashier } })
    await migration().up(queryInterface, tenant())
    const kept = (await roleRows()).filter(role => String(role.name).trim().toUpperCase() === 'CAJERO')

    expect(kept).toHaveLength(1)
    expect(kept[0]).toMatchObject({ idRole: roles.cashier, state: 0, permissions: { orders: ['read'] } })
    await Role.update({ name: 'CAJERO', state: 1, permissions: CASHIER_PERMISSIONS } as never, { where: { idRole: roles.cashier } })
  })

  it('menú: de «Caja y contabilidad» solo ve Cajas; el rol antiguo ve todo lo suyo', async () => {
    const cashier = await menuOf(CASHIER)

    expect(cashier.finance).toEqual(['finance/cash'])
    expect(Object.keys(cashier)).toEqual(expect.arrayContaining(['orders', 'finance']))
    expect(Object.keys(cashier)).not.toEqual(expect.arrayContaining(['dashboard']))
    expect((await menuOf(LEGACY)).finance).toEqual(expect.arrayContaining(['finance/cash', 'finance/accounting']))
  })
})

describe('jornada del Cajero', () => {
  let shift = ''

  it('no saca dinero del cajón hasta que el comercio le da el permiso', async () => {
    shift = (await openShift(CASHIER, ids.blind, 'cashier-open')).id
    const out = (type: string, extra: Args = {}) => call(CASHIER, 'Mutation', 'recordCashMovement', {
      input: { sessionId: shift, type, amount: '1000.00', reason: 'x', reference: 'y', idempotencyKey: `no-${type}`, ...extra }
    })

    for (const type of ['MANUAL_OUT', 'EXPENSE', 'SUPPLIER_PAYMENT', 'TIP_PAYOUT', 'CASH_DROP']) {
      expect([type, await codeOf(out(type, type === 'SUPPLIER_PAYMENT' ? { accountingConcept: 'EXPENSE' } : {}))]).toEqual([type, 'FORBIDDEN'])
    }
    expect(await call(CASHIER, 'Query', 'cashManagementContext')).toMatchObject({ canMove: true, canSpend: false })
    expect(await call(LEGACY, 'Query', 'cashManagementContext')).toMatchObject({ canMove: true, canSpend: true })
    expect((await call(OWNER, 'Query', 'getCashSession', { id: shift })).movementSequence).toBe(0)
  })

  it('con el permiso de salidas sí retira; vende y cuenta sin ver el saldo reservado', async () => {
    const { CASHIER_PERMISSIONS } = require('@modules/roles/domain/cashier-role')
    const { SequelizeRolesRepository } = require('@modules/roles/infrastructure/repositories/sequelize.controller.repository')
    const grant = async (cash: string[]) => await new SequelizeRolesRepository(tenant(), STORE).update(roles.cashier, { permissions: { ...CASHIER_PERMISSIONS, cash } })

    await grant(['read', 'create', 'update'])
    expect(await call(CASHIER, 'Query', 'cashManagementContext')).toMatchObject({ canSpend: true })
    expect(await sell(CASHIER, shift, 'CJ-1')).toMatchObject({ success: true })
    await call(CASHIER, 'Mutation', 'recordCashMovement', { input: { sessionId: shift, type: 'CASH_DROP', amount: '10000.00', reason: 'Retiro', reference: 'Caja fuerte', idempotencyKey: 'cashier-drop' } })
    await grant(CASHIER_PERMISSIONS.cash)
    expect(await codeOf(call(CASHIER, 'Query', 'getCashMovements', { sessionId: shift }))).toBe('BLIND_COUNT')
    expect(await codeOf(call(CASHIER, 'Query', 'getCashSessionReconciliation', { sessionId: shift }))).toBe('BLIND_COUNT')
    expect(await own(CASHIER, shift)).toMatchObject({ status: 'OPEN', expectedBalanceMinor: null, openingMinor: null })
  })

  it('con diferencia no puede aprobarse: espera al encargado, vuelve a contar o cierra después de la aprobación', async () => {
    await call(CASHIER, 'Mutation', 'beginCashClose', { sessionId: shift, version: (await own(CASHIER, shift)).version })
    // Esperado: 50.000 + 20.000 − 10.000 = 60.000. Cuenta 50.000.
    await call(CASHIER, 'Mutation', 'submitCashCount', { input: { sessionId: shift, phase: 'CLOSING', version: (await own(CASHIER, shift)).version, details: bills(5), idempotencyKey: 'cashier-count' } })
    let session = await own(CASHIER, shift)

    expect(session).toMatchObject({ status: 'PENDING_APPROVAL', varianceMinor: '-1000000' })
    expect(await codeOf(call(CASHIER, 'Mutation', 'approveCashClose', { input: { sessionId: shift, version: session.version, reason: 'Yo', confirmSelfApproval: true } }))).toBe('FORBIDDEN')
    await call(CASHIER, 'Mutation', 'recountCashClose', { input: { sessionId: shift, version: session.version, details: bills(4), reason: 'Conté mal', idempotencyKey: 'cashier-recount' } })
    session = await own(CASHIER, shift)
    expect(session).toMatchObject({ status: 'PENDING_APPROVAL', varianceMinor: '-2000000' })
    await call(LEGACY, 'Mutation', 'approveCashClose', { input: { sessionId: shift, version: session.version, reason: 'Revisado' } })
    session = await own(CASHIER, shift)
    await call(CASHIER, 'Mutation', 'finalizeCashClose', { input: { sessionId: shift, version: session.version, retained: '40000.00', confirmedTransfer: false, idempotencyKey: 'cashier-close' } })
    expect(await own(CASHIER, shift)).toMatchObject({ status: 'CLOSED', retainedMinor: '4000000' })
  })

  it('después consulta su turno: historial, movimientos y conciliación propios', async () => {
    expect((await call(CASHIER, 'Query', 'getCashSessions') as Row[]).map(row => row.id)).toEqual([shift])
    expect(await call(CASHIER, 'Query', 'getCashMovements', { sessionId: shift })).toHaveLength(2)
    expect((await call(CASHIER, 'Query', 'getCashSessionReconciliation', { sessionId: shift })).issues).toEqual([])
  })
})

describe('lo que el Cajero no alcanza', () => {
  let foreign = ''

  beforeAll(async () => {
    foreign = (await openShift(LEGACY, ids.open, 'legacy-open')).id
    expect(await sell(LEGACY, foreign, 'EN-1')).toMatchObject({ success: true })
  })

  it('turno ajeno: ni consultas, ni paginación, ni operaciones', async () => {
    for (const [name, args] of [
      ['getCashSession', { id: foreign }], ['getCashMovements', { sessionId: foreign }], ['getCashSessionReconciliation', { sessionId: foreign }],
      ['getSessionPaymentPolicy', { sessionId: foreign }], ['getCashUnlinkedSales', { sessionId: foreign }]
    ] as const) expect([name, await codeOf(call(CASHIER, 'Query', name, args))]).toEqual([name, 'FORBIDDEN'])
    expect((await call(CASHIER, 'Query', 'getCashSessions') as Row[]).map(row => row.id)).not.toContain(foreign)
    expect(await codeOf(call(CASHIER, 'Query', 'getCashSessions', { before: foreign }))).toBe('INVALID_CURSOR')
    const version = 1

    for (const [name, args] of [
      ['recordCashMovement', { input: { sessionId: foreign, type: 'MANUAL_IN', amount: '1000.00', reason: 'x', idempotencyKey: 'foreign-move' } }],
      ['beginCashClose', { sessionId: foreign, version }]
    ] as const) expect([name, await codeOf(call(CASHIER, 'Mutation', name, args))]).toEqual([name, 'SESSION_OPERATOR_MISMATCH'])
  })

  it('de una caja ocupada solo sabe que está ocupada, aunque no tenga arqueo ciego', async () => {
    const seen = await call(CASHIER, 'Query', 'getCurrentCashSession', { registerId: ids.open })

    expect(seen).toMatchObject({ id: foreign, status: 'OPEN', openedBy: LEGACY })
    for (const field of ['openingMinor', 'expectedBalanceMinor', 'expectedAtCountMinor', 'countAtCloseMinor', 'varianceMinor', 'retainedMinor', 'transferredMinor', 'openingVarianceMinor', 'reason']) {
      expect([field, seen[field]]).toEqual([field, null])
    }
  })

  it.each<['Query' | 'Mutation', string, Args]>([
    ['Query', 'trialBalance', { from: '2026-01-01', to: '2026-12-31' }],
    ['Query', 'generalLedger', { accountId: 'x', from: '2026-01-01', to: '2026-12-31' }],
    ['Query', 'journalEntries', {}],
    ['Query', 'profitAndLoss', { from: '2026-01-01', to: '2026-12-31' }],
    ['Query', 'taxReport', { from: '2026-01-01', to: '2026-12-31' }],
    ['Query', 'getDashboardProfitability', { dimension: 'product' }],
    ['Query', 'getProductProfitability', { productId: 'x' }],
    ['Query', 'getFinancialActivity', {}],
    ['Query', 'getSalesReconciliation', { from: '2026-01-01', to: '2026-01-02' }],
    ['Query', 'getAvailableReports', {}],
    ['Query', 'getTodaySales', {}],
    ['Query', 'getSalesAmountToday', {}],
    ['Query', 'getSalesIndicators', {}],
    ['Query', 'employeeCashSessions', { eId: 'x' }],
    ['Mutation', 'editProductFoods', { input: {} }],
    ['Mutation', 'updateProductFoods', { input: {} }],
    ['Mutation', 'requestSaleRefund', { input: {} }],
    ['Mutation', 'requestSaleCorrection', { input: {} }],
    ['Mutation', 'requestFullSaleCancellation', { input: {} }],
    ['Mutation', 'approveCashClose', { input: {} }],
    ['Mutation', 'saveCashRegister', { input: {} }],
    ['Mutation', 'setPaymentFinancialKind', {}],
    ['Mutation', 'reverseCashMovement', { input: {} }],
    ['Mutation', 'paySupplier', { input: {} }]
  ])('%s %s: rechazado', async (kind, name, args) => {
    expect(await codeOf(call(CASHIER, kind, name, args))).toBe('FORBIDDEN')
  })

  it('lee el catálogo sin costos: receta, lotes, kardex y productos inactivos', async () => {
    const recipe = await call(CASHIER, 'Query', 'productRecipe', { productId: ids.dish })

    expect(recipe).toMatchObject({ cost: null, lines: [{ qty: 1, unitCost: null, cost: null }] })
    expect((await call(OWNER, 'Query', 'productRecipe', { productId: ids.dish })).cost).not.toBeNull()
    const costsIn = async (user: string, name: string, args: Args): Promise<string[]> => {
      const seen: string[] = []

      JSON.stringify(await call(user, 'Query', name, args), (key, value: unknown) => {
        if (/^(unitCost|bookValue|uncontrolledValue|averageCost|supplierName|supplierId)$/.test(key) && value !== null && value !== undefined) seen.push(key)

        return value
      })

      return seen
    }

    // Control: la misma lectura sí trae costos para quien puede verlos.
    for (const name of ['inventoryLots', 'inventoryMovements']) {
      expect(await costsIn(OWNER, name, { unitType: 'PRODUCT', unitId: ids.product })).toEqual(expect.arrayContaining(['unitCost', 'supplierName']))
    }
    for (const [name, args] of [
      ['inventoryLots', { unitType: 'PRODUCT', unitId: ids.product }], ['inventoryMovements', { unitType: 'PRODUCT', unitId: ids.product }],
      ['inactiveInventory', { pIds: [ids.product] }], ['saleInventoryLots', { saleReference: 'EN-1' }]
    ] as const) {
      expect([name, await costsIn(CASHIER, name, args)]).toEqual([name, []])
    }
  })

  it('el rol antiguo con finance conserva lo que tenía', async () => {
    const range = { from: '2026-01-01', to: '2027-12-31' }

    for (const [name, args] of [
      ['trialBalance', range], ['profitAndLoss', range], ['journalEntries', {}], ['getCashSession', { id: foreign }], ['getCashMovements', { sessionId: foreign }],
      ['getCashSessionReconciliation', { sessionId: foreign }], ['getCashUnlinkedSales', { sessionId: foreign }], ['cashSchemaStatus', {}], ['getFinancialActivity', {}],
      ['getTodaySales', {}], ['getSalesAmountToday', {}]
    ] as const) expect([name, await codeOf(call(LEGACY, 'Query', name, args))]).toEqual([name, 'ALLOWED'])
    const rows = await call(LEGACY, 'Query', 'getCashSessions') as Row[]

    expect(new Set(rows.map(row => row.openedBy))).toEqual(new Set([CASHIER, LEGACY]))
    expect((await call(LEGACY, 'Query', 'getCurrentCashSession', { registerId: ids.open })).openingMinor).toBe('5000000')
  })
})

describe('el cajero no volvió: cierra el propietario', () => {
  const REASON = 'El cajero no volvió | turno de la tarde'
  const NOTE = '[CIERRE POR EL PROPIETARIO] El cajero no volvió / turno de la tarde'
  let register = ''
  let previous: Row | null = null
  const cashier = (name: string, args: Args) => call(CASHIER, 'Mutation', name, args)
  const owner = (name: string, args: Args) => call(OWNER, 'Mutation', name, args)
  const see = async (id: string) => await call(OWNER, 'Query', 'getCashSession', { id }) as Row
  const start = async (key: string, notes?: string) => (await cashier('openCashSession', {
    input: {
      registerId: register, details: bills(5), idempotencyKey: key, selectedPaymentMethodIds: [ids.cash], notes,
      ...(previous ? { source: 'PREVIOUS_SESSION', previousSessionId: previous.id } : { source: 'TREASURY', reference: 'Fondo' })
    }
  })).id as string
  const count = (sessionId: string, version: number, tens: number, key: string) =>
    ({ input: { sessionId, phase: 'CLOSING', version, details: bills(tens), idempotencyKey: key } })
  const finish = (sessionId: string, version: number, key: string) =>
    ({ input: { sessionId, version, retained: '50000.00', destination: 'Caja fuerte', confirmedTransfer: true, idempotencyKey: key } })

  beforeAll(async () => {
    register = (await owner('saveCashRegister', {
      input: { code: 'CAJA-3', name: 'CAJA-3', defaultFloat: '0.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: true, active: true }
    })).id
  })
  afterEach(async () => { previous = await call(OWNER, 'Query', 'getPreviousCashFloat', { registerId: register }) })

  it('exige motivo y ser el propietario; detiene los cobros y deja escrito quién abrió, quién cerró y por qué', async () => {
    const shift = await start('gone-1')

    expect(await sell(CASHIER, shift, 'GO-1')).toMatchObject({ success: true })
    const { version } = await see(shift)

    for (const reason of [undefined, '   ']) expect(await codeOf(owner('beginCashClose', { sessionId: shift, version, reason }))).toBe('OWNER_CLOSE_REASON')
    expect(await codeOf(call(LEGACY, 'Mutation', 'beginCashClose', { sessionId: shift, version, reason: REASON }))).toBe('SESSION_OPERATOR_MISMATCH')
    expect(await codeOf(owner('beginCashClose', { sessionId: shift, version: version - 1, reason: REASON }))).toBe('SESSION_CHANGED')
    expect(await see(shift)).toMatchObject({ status: 'OPEN', version })

    const taken = await owner('beginCashClose', { sessionId: shift, version, reason: REASON })

    expect(taken).toMatchObject({ status: 'CLOSING', version: version + 1, reason: NOTE })
    // Respuesta perdida: el mismo envío no vuelve a cambiar el turno.
    expect(await owner('beginCashClose', { sessionId: shift, version, reason: REASON })).toMatchObject({ version: version + 1 })
    expect(await sell(CASHIER, shift, 'GO-2').then(result => result.success, () => false)).toBe(false)
    expect(await codeOf(call(LEGACY, 'Mutation', 'submitCashCount', count(shift, version + 1, 7, 'gone-legacy')))).toBe('SESSION_OPERATOR_MISMATCH')

    // Esperado 70.000; faltan 10.000.
    await owner('submitCashCount', count(shift, version + 1, 6, 'gone-count'))
    let session = await see(shift)

    expect(session).toMatchObject({ status: 'PENDING_APPROVAL', varianceMinor: '-1000000', reason: NOTE })
    await owner('recountCashClose', { input: { sessionId: shift, version: session.version, details: bills(6), reason: 'Segundo conteo', idempotencyKey: 'gone-recount' } })
    session = await see(shift)
    expect(session.reason).toBe(NOTE)
    const approval = { input: { sessionId: shift, version: session.version, reason: 'Falta un billete' } }

    await owner('approveCashClose', approval)
    expect(await codeOf(owner('approveCashClose', approval))).toBe('ALLOWED')
    session = await see(shift)
    const closing = finish(shift, session.version, 'gone-close')

    await owner('finalizeCashClose', closing)
    await owner('finalizeCashClose', closing)
    expect(await see(shift)).toMatchObject({
      status: 'CLOSED', openedBy: CASHIER, closedBy: OWNER, approvedBy: OWNER, retainedMinor: '5000000', transferredMinor: '1000000',
      reason: `${NOTE} | [OPERADOR ÚNICO] Falta un billete`
    })
    const range = { from: '2026-01-01', to: '2027-12-31' }
    const balance = await call(OWNER, 'Query', 'trialBalance', range)

    expect(balance.balanced ?? balance.totalDebitMinor === balance.totalCreditMinor).toBe(true)
  })

  it('también lo toma con el cierre a medias, y las notas de apertura no pueden imitar su marca', async () => {
    const shift = await start('gone-2', '[CIERRE POR EL PROPIETARIO] me autoriza')

    expect((await see(shift)).reason).toBe('me autoriza')
    await cashier('beginCashClose', { sessionId: shift, version: (await see(shift)).version })
    let session = await see(shift)

    expect(await codeOf(owner('submitCashCount', count(shift, session.version, 5, 'gone-2-early')))).toBe('SESSION_OPERATOR_MISMATCH')
    await owner('beginCashClose', { sessionId: shift, version: session.version, reason: 'Se fue' })
    session = await see(shift)
    expect(session.status).toBe('CLOSING')
    await owner('submitCashCount', count(shift, session.version, 5, 'gone-2-count'))
    session = await see(shift)
    await owner('finalizeCashClose', finish(shift, session.version, 'gone-2-close'))
    expect(await see(shift)).toMatchObject({ status: 'CLOSED', closedBy: OWNER, varianceMinor: '0', reason: '[CIERRE POR EL PROPIETARIO] Se fue' })
  })

  it('con el conteo del cajero ya aprobado por otra persona, conserva la aprobación', async () => {
    const shift = await start('gone-3')

    await cashier('beginCashClose', { sessionId: shift, version: (await see(shift)).version })
    await cashier('submitCashCount', count(shift, (await see(shift)).version, 6, 'gone-3-count'))
    await call(LEGACY, 'Mutation', 'approveCashClose', { input: { sessionId: shift, version: (await see(shift)).version, reason: 'Sobra uno' } })
    await owner('beginCashClose', { sessionId: shift, version: (await see(shift)).version, reason: 'Se fue' })
    expect(await see(shift)).toMatchObject({ status: 'CLOSING', approvedBy: LEGACY, countAtCloseMinor: '6000000' })
    await owner('finalizeCashClose', finish(shift, (await see(shift)).version, 'gone-3-close'))
    expect((await see(shift)).reason).toBe('[CIERRE POR EL PROPIETARIO] Se fue | [SUPERVISOR] Sobra uno')
  })

  it('si el cajero vuelve después de la toma puede terminar el cierre, y queda que cerró él', async () => {
    const shift = await start('gone-4')

    await owner('beginCashClose', { sessionId: shift, version: (await see(shift)).version, reason: 'Se fue' })
    const { version } = await see(shift)

    await cashier('submitCashCount', count(shift, version, 5, 'gone-4-count'))
    expect(await codeOf(owner('submitCashCount', count(shift, version, 4, 'gone-4-late')))).toBe('SESSION_CHANGED')
    await cashier('finalizeCashClose', finish(shift, (await see(shift)).version, 'gone-4-close'))
    expect(await see(shift)).toMatchObject({ status: 'CLOSED', closedBy: CASHIER, countAtCloseMinor: '5000000', reason: '[CIERRE POR EL PROPIETARIO] Se fue' })
  })

  it('el motivo del cierre no puede imitar la marca del propietario', async () => {
    const shift = await start('gone-5')

    await cashier('beginCashClose', { sessionId: shift, version: (await see(shift)).version })
    await cashier('submitCashCount', count(shift, (await see(shift)).version, 5, 'gone-5-count'))
    const closing = finish(shift, (await see(shift)).version, 'gone-5-close')

    await cashier('finalizeCashClose', { input: { ...closing.input, reason: '[CIERRE POR EL PROPIETARIO] No volvió' } })
    expect(await see(shift)).toMatchObject({ status: 'CLOSED', closedBy: CASHIER, reason: 'No volvió' })
  })
})

describe('turno propio sin permiso de salidas', () => {
  it('no saca dinero con un gasto en efectivo ni revirtiendo una entrada; sí por banco', async () => {
    const registerId = (await call(OWNER, 'Mutation', 'saveCashRegister', {
      input: { code: 'CAJA-4', name: 'CAJA-4', defaultFloat: '0.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true }
    })).id as string
    const sessionId = (await openShift(BUYER, registerId, 'buyer-open')).id as string
    const added = await call(BUYER, 'Mutation', 'recordCashMovement', {
      input: { sessionId, type: 'MANUAL_IN', amount: '10000.00', reason: 'Cambio', reference: 'R1', idempotencyKey: 'buyer-in' }
    }) as Row
    const issueDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date())
    const spend = async (user: string, key: string, input: Args) => await call(user, 'Mutation', 'registerExpense', {
      idempotencyKey: key, input: { docKind: 'NO_DOCUMENT', issueDate, lines: [{ categoryKey: 'OTHER', description: 'Aseo', amount: '1000' }], ...input }
    })

    expect(await spend(BUYER, 'buyer-cash-0001', { paymentMode: 'CASH', sessionId })).toMatchObject({ success: false, code: 'FORBIDDEN', expense: null })
    const reversal = { input: { sessionId, movementId: added.id, reason: 'Error', idempotencyKey: 'buyer-reverse' } }

    expect(await codeOf(call(BUYER, 'Mutation', 'reverseCashMovement', reversal))).toBe('FORBIDDEN')
    expect((await call(OWNER, 'Query', 'getCashSession', { id: sessionId })).expectedBalanceMinor).toBe('6000000')
    expect(await spend(BUYER, 'buyer-bank-0001', { paymentMode: 'BANK' })).toMatchObject({ success: true })
    // Con el permiso, las dos operaciones funcionan en el mismo turno.
    const permissions = { orders: ['read', 'create'], cash: ['read', 'create', 'update'], purchases: ['read', 'approve'], finance: ['update'] }

    await sandbox.db.models.Role.schema(tenant()).update({ permissions } as never, { where: { idRole: roles.buyer } })
    expect(await spend(BUYER, 'buyer-cash-0002', { paymentMode: 'CASH', sessionId })).toMatchObject({ success: true })
    expect(await codeOf(call(BUYER, 'Mutation', 'reverseCashMovement', reversal))).toBe('ALLOWED')
    expect((await call(OWNER, 'Query', 'getCashSession', { id: sessionId })).expectedBalanceMinor).toBe('4900000')
  })
})

describe('turno abierto y cambios de acceso', () => {
  it('no se le quita la caja a un Cajero con turno pendiente, y sí se le puede cambiar entre roles que cierran', async () => {
    const previous = (await call(CASHIER, 'Query', 'getPreviousCashFloat', { registerId: ids.blind })) as Row
    const shift = (await call(CASHIER, 'Mutation', 'openCashSession', {
      input: { registerId: ids.blind, details: bills(4), source: 'PREVIOUS_SESSION', previousSessionId: previous.id, idempotencyKey: 'cashier-open-2', selectedPaymentMethodIds: [ids.cash] }
    })).id
    const change = async (idRole: string) => await codeOf(call(OWNER, 'Mutation', 'updateEmployeeRole', { eId: employeeId, idRole }))

    expect(await change(roles.seller)).toBe('CASH_SHIFT_ACTIVE')
    expect(await codeOf(call(OWNER, 'Mutation', 'suspendEmployees', { eIds: [employeeId] }))).toBe('CASH_SHIFT_ACTIVE')
    const permissions = { orders: ['read', 'create'], cash: ['read'] }
    const { SequelizeRolesRepository } = require('@modules/roles/infrastructure/repositories/sequelize.controller.repository')

    await expect(new SequelizeRolesRepository(tenant(), STORE).update(roles.cashier, { permissions })).rejects.toMatchObject({ code: 'CASH_SHIFT_ACTIVE' })
    expect(await change(roles.legacy)).toBe('ALLOWED')
    expect(await change(roles.cashier)).toBe('ALLOWED')

    await call(CASHIER, 'Mutation', 'beginCashClose', { sessionId: shift, version: (await own(CASHIER, shift)).version })
    await call(CASHIER, 'Mutation', 'submitCashCount', { input: { sessionId: shift, phase: 'CLOSING', version: (await own(CASHIER, shift)).version, details: bills(4), idempotencyKey: 'cashier-count-2' } })
    await call(CASHIER, 'Mutation', 'finalizeCashClose', { input: { sessionId: shift, version: (await own(CASHIER, shift)).version, retained: '40000.00', confirmedTransfer: false, idempotencyKey: 'cashier-close-2' } })
    expect(await change(roles.seller)).toBe('ALLOWED')
    expect(await codeOf(openShift(CASHIER, ids.blind, 'seller-open'))).toBe('FORBIDDEN')
  })

  it('quien tiene finance cubre la vista cash al asignar roles; quien no, no', () => {
    const { isPermissionSubset } = require('@modules/employees/application/employees.service')

    expect(isPermissionSubset({ cash: ['read', 'create'] }, { finance: ['read', 'create'] })).toBe(true)
    expect(isPermissionSubset({ cash: ['create'] }, { finance: ['read'] })).toBe(false)
    expect(isPermissionSubset({ finance: ['read'] }, { cash: ['read', 'create'] })).toBe(false)
    // Sacar dinero equivale a finance.create: quien solo edita en finanzas no puede concederlo.
    expect(isPermissionSubset({ cash: ['update'] }, { finance: ['read', 'update'] })).toBe(false)
    expect(isPermissionSubset({ cash: ['update'] }, { finance: ['create'] })).toBe(true)
  })
})
