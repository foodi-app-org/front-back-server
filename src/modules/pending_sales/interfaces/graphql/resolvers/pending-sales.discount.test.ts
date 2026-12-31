import { LicensingError } from '@modules/licensing/domain/license'
import { LicensingServices } from '@modules/licensing/main/licensing.factory'

import { snapshotDiscount } from '../../../domain/pending-sale'
import { pendingSalesResolvers } from './pending-sales.resolver'

/**
 * D-12 (R1): la cortesía o el descuento por encima del umbral se bloquean al GUARDAR el pendiente.
 */
const save = jest.fn(async (input: { id: string }) => ({ id: input.id, ticket: 'ESP-1', status: 'PENDING' }))
const cap = { value: 10 }
const factoryArgs: unknown[][] = []

jest.mock('../../../main/factories/pending-sales.factory', () => ({ PendingSalesFactory: (...args: unknown[]) => { factoryArgs.push(args)

 return { save } } }))
jest.mock('@modules/licensing/main/licensing.factory', () => ({ LicensingServices: { license: { gate: jest.fn(async () => ({ newSale: null, openOrder: () => null, settleOrder: () => null })) } } }))
jest.mock('../../../infrastructure/realtime/pending-sales-activity', () => ({ publishPendingSalesActivity: jest.fn(async () => undefined) }))
jest.mock('@modules/cash_management/infrastructure/validators/cash-access', () => ({ sessionActor: () => ({ id: 'waiter-1', storeId: 'store-1' }) }))
jest.mock('@modules/status_order/infrastructure/max-discount-percent.reader', () => ({ loadMaxDiscountPercent: jest.fn(async () => cap.value) }))

const cashier = { idStore: 'store-1', isOwner: false, permissions: { orders: ['create'] } }
const approver = { idStore: 'store-1', isOwner: false, permissions: { orders: ['create', 'approve'] } }
const input = (cart: Record<string, unknown>) => ({
  id: 'order_d12_0001', ticket: 'ESP-1', itemCount: 1, total: '9500', itemsSummary: 'Combo',
  snapshot: JSON.stringify({ products: [{ pId: 'p-1', ProPrice: 10000 }], values: {}, ...cart })
})
const run = async (access: unknown, cart: Record<string, unknown>) =>
  await (pendingSalesResolvers.Mutation.savePendingSale as unknown as (...args: unknown[]) => Promise<{ success: boolean, code: string | null, message: string }>)(
    null, { input: input(cart) }, { access, pubsub: { publish: jest.fn() } })

describe('savePendingSale · D-12 (R1)', () => {
  beforeEach(() => { save.mockClear(); cap.value = 10 })

  it('mesero sin orders.approve: cortesía o 15 % → SALE_DISCOUNT_FORBIDDEN con instrucción, sin guardar', async () => {
    const free = await run(cashier, { products: [{ pId: 'p-1', ProPrice: 0, free: true }] })
    const over = await run(cashier, { discountType: 'PERCENT', discountPercent: 15 })

    for (const result of [free, over]) {
      expect(result).toMatchObject({ success: false, code: 'SALE_DISCOUNT_FORBIDDEN' })
      expect(result.message).toMatch(/Quítalo o pide a un usuario con permiso para aprobar descuentos/)
    }
    expect(over.message).toMatch(/mayor al 10 %/)
    expect(save).not.toHaveBeenCalled()
  })

  it('5 % pasa; el umbral configurado cambia el resultado; con orders.approve la cortesía se guarda', async () => {
    expect((await run(cashier, { discountType: 'PERCENT', discountPercent: 5 })).success).toBe(true)
    cap.value = 20
    expect((await run(cashier, { discountType: 'PERCENT', discountPercent: 15 })).success).toBe(true)
    expect((await run(approver, { products: [{ pId: 'p-1', free: true }] })).success).toBe(true)
    expect(save).toHaveBeenCalledTimes(3)
  })

  it('sin access (o de otra tienda) no hay permiso', async () => {
    expect((await run(null, { products: [{ pId: 'p-1', free: true }] })).code).toBe('SALE_DISCOUNT_FORBIDDEN')
    expect((await run({ ...approver, idStore: 'otra' }, { products: [{ pId: 'p-1', free: true }] })).code).toBe('SALE_DISCOUNT_FORBIDDEN')
  })
})

describe('savePendingSale · licencia', () => {
  beforeEach(() => { save.mockClear(); factoryArgs.length = 0 })

  it('el servicio recibe el veredicto de licencia del comercio de la sesión', async () => {
    await run(cashier, {})
    const gate = factoryArgs[0]?.[2] as () => Promise<unknown>

    expect(typeof gate).toBe('function')
    await gate()
    expect(LicensingServices.license.gate).toHaveBeenCalledWith('store-1')
  })

  it('LICENSE_REQUIRED se responde como fallo tipado', async () => {
    save.mockRejectedValueOnce(new LicensingError('LICENSE_REQUIRED', 'Tu suscripción venció'))
    await expect(run(cashier, {})).resolves.toMatchObject({ success: false, code: 'LICENSE_REQUIRED', message: 'Tu suscripción venció' })
  })
})

describe('snapshotDiscount (D-12)', () => {
  it('lee cortesías y el descuento global tal como los serializa usePendingOrders', () => {
    expect(snapshotDiscount(JSON.stringify({ products: [{ free: true }] }))).toEqual({ hasFree: true, discount: null })
    expect(snapshotDiscount(JSON.stringify({ products: [], discountType: 'AMOUNT', discountAmount: 777, discountPercent: 50 })))
      .toEqual({ hasFree: false, discount: { type: 'AMOUNT', value: 777 } })
    expect(snapshotDiscount(JSON.stringify({ products: [{ free: false }], discountType: 'PERCENT', discountPercent: 0 }))).toEqual({ hasFree: false, discount: null })
    expect(snapshotDiscount('no-json')).toEqual({ hasFree: false, discount: null })
  })
})
