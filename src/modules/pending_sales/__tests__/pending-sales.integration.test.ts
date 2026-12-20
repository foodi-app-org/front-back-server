/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Lista de espera del POS contra un tenant SQLite real creado por las
 * migraciones REALES: SQL del servicio, ticket único, versión y transacciones.
 */
const STORE = 'pending-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(120_000)

describe('Lista de espera (pending_sales) — integración SQLite', () => {
  let PendingSalesFactory: typeof import('../main/factories/pending-sales.factory').PendingSalesFactory
  let pendingSaleSettlement: typeof import('../main/factories/pending-sales.factory').pendingSaleSettlement
  let PendingSaleError: typeof import('../domain/pending-sale').PendingSaleError

  const snapshot = JSON.stringify({ products: [{ pId: 'p-1', pName: 'Combo', ProQuantity: 2, ProPrice: 1000 }], values: {} })
  const input = (id: string, ticket: string) => ({
    id, ticket, itemCount: 1, total: '2000', snapshot, itemsSummary: 'Combo', customerName: 'Ana', customerPhone: '3001234567'
  })
  const code = async (promise: Promise<unknown>) => {
    try { await promise } catch (error) { if (error instanceof PendingSaleError) return error.code; throw error }
    return 'OK'
  }

  beforeAll(async () => {
    await sandbox.setup()
    ;({ PendingSalesFactory, pendingSaleSettlement } = await import('../main/factories/pending-sales.factory'))
    ;({ PendingSaleError } = await import('../domain/pending-sale'))
    const { models } = await import('@shared/infrastructure/db/sequelize/orm/models')
    // Producto real con control de stock: 100 para los casos generales, 5 para el de stock.
    await models.Product.schema(sandbox.db.tenant).create({
      pId: 'p-1', pName: 'Combo', pCode: 'P1', pState: 1, sTateLogistic: 1, ProPrice: 1000, stock: 100, manageStock: true
    } as never)
    await models.Product.schema(sandbox.db.tenant).create({
      pId: 'p-5', pName: 'Hamburguesa', pCode: 'P5', pState: 1, sTateLogistic: 1, ProPrice: 7000, stock: 5, manageStock: true
    } as never)
  })

  const reservedOf = async (pId: string): Promise<number> => {
    const [row] = await sandbox.db.connect().query(
      `SELECT COALESCE(SUM("quantity"-"consumedQty"-"releasedQty"),0) AS "n" FROM "${sandbox.db.tenant}.inventory_reservations" WHERE "unitId"=:pId AND "status"='ACTIVE'`,
      { type: 'SELECT', replacements: { pId } }) as Array<{ n: number }>
    return Number(row?.n ?? 0)
  }
  const burger = (id: string, ticket: string, quantity: number) => ({
    id, ticket, itemCount: 1, total: String(7000 * quantity),
    snapshot: JSON.stringify({ products: [{ pId: 'p-5', pName: 'Hamburguesa', ProQuantity: quantity, ProPrice: 7000 }], values: {} })
  })
  afterAll(() => sandbox.teardown())

  it('guarda, lista y busca por cliente o producto', async () => {
    const service = PendingSalesFactory(STORE)
    const saved = await service.save(input('order_a_0001', 'ESP-A1'), 'cashier-1')
    expect(saved).toMatchObject({ status: 'PENDING', version: 1, ticket: 'ESP-A1', createdBy: 'cashier-1' })

    expect((await service.list()).map(sale => sale.id)).toContain('order_a_0001')
    expect(await service.list({ search: 'ana' })).toHaveLength(1)
    expect(await service.list({ search: 'combo' })).toHaveLength(1)
    expect(await service.list({ search: 'no-existe' })).toHaveLength(0)
  })

  it('licencia: crear es venta nueva (el id lo genera el cliente); editar una existente, solo dentro de la gracia', async () => {
    const created = await PendingSalesFactory(STORE).save(input('order_lic_0001', 'ESP-L1'), 'cashier-1')
    const openOrder = jest.fn((_openedAt: Date) => null as string | null)
    const blocked = PendingSalesFactory(STORE, undefined, async () => ({ newSale: 'Tu suscripción venció', openOrder }))
    await expect(code(blocked.save(input('order_lic_0002', 'ESP-L2'), 'cashier-1'))).resolves.toBe('LICENSE_REQUIRED')
    expect((await blocked.list()).map(sale => sale.id)).not.toContain('order_lic_0002')
    await expect(blocked.save({ ...input('order_lic_0001', 'ESP-L1'), customerName: 'Beto' }, 'cashier-1'))
      .resolves.toMatchObject({ id: 'order_lic_0001', customerName: 'Beto', version: 2 })
    expect(openOrder).toHaveBeenCalledWith(new Date(created.createdAt))
    openOrder.mockReturnValue('Tu suscripción venció')
    await expect(code(blocked.save({ ...input('order_lic_0001', 'ESP-L1'), customerName: 'Caro' }, 'cashier-1'))).resolves.toBe('LICENSE_REQUIRED')
  })

  it('alcance OWN: la lista solo trae las propias y no se puede tomar una ajena (FORBIDDEN)', async () => {
    await PendingSalesFactory(STORE).save(input('order_own_0001', 'ESP-O1'), 'cashier-own-1')
    await PendingSalesFactory(STORE).save(input('order_own_0002', 'ESP-O2'), 'cashier-own-2')
    const mine = PendingSalesFactory(STORE, { id: 'cashier-own-1', scope: 'OWN' })
    const ids = (await mine.list()).map(sale => sale.id)
    expect(ids).toContain('order_own_0001')
    expect(ids).not.toContain('order_own_0002')
    expect(await code(mine.claim('order_own_0002', 'cashier-own-1'))).toBe('FORBIDDEN')
    expect((await PendingSalesFactory(STORE, { id: 'owner-1', scope: 'ALL' }).list()).map(sale => sale.id)).toEqual(expect.arrayContaining(['order_own_0001', 'order_own_0002']))
  })

  it('guardar dos veces el mismo id es idempotente (no duplica)', async () => {
    const service = PendingSalesFactory(STORE)
    await service.save(input('order_b_0001', 'ESP-B1'), 'cashier-1')
    const again = await service.save(input('order_b_0001', 'ESP-B1'), 'cashier-1')
    expect(again.version).toBe(2)
    expect((await service.list()).filter(sale => sale.id === 'order_b_0001')).toHaveLength(1)
  })

  it('rechaza guardar sobre una versión vieja (edición concurrente)', async () => {
    const service = PendingSalesFactory(STORE)
    const first = await service.save(input('order_v_0001', 'ESP-V1'), 'cashier-1')
    // Otro dispositivo guarda primero (versión 2)…
    await service.save({ ...input('order_v_0001', 'ESP-V1'), expectedVersion: first.version }, 'cashier-2')
    // …y este intenta guardar sobre la versión 1 que tenía en pantalla.
    expect(await code(service.save({ ...input('order_v_0001', 'ESP-V1'), expectedVersion: first.version }, 'cashier-1'))).toBe('CONFLICT')
  })

  it('rechaza ticket repetido, carrito vacío y total inválido', async () => {
    const service = PendingSalesFactory(STORE)
    expect(await code(service.save(input('order_c_0001', 'ESP-A1'), 'cashier-1'))).toBe('CONFLICT')
    expect(await code(service.save({ ...input('order_c_0002', 'ESP-C2'), itemCount: 0 }, 'cashier-1'))).toBe('INVALID_INPUT')
    expect(await code(service.save({ ...input('order_c_0003', 'ESP-C3'), total: '-5' }, 'cashier-1'))).toBe('INVALID_INPUT')
  })

  it('retomar es exclusivo: otro cajero no puede tomarla ni borrarla', async () => {
    const service = PendingSalesFactory(STORE)
    await service.save(input('order_d_0001', 'ESP-D1'), 'cashier-1')
    const claimed = await service.claim('order_d_0001', 'cashier-1')
    expect(claimed).toMatchObject({ status: 'IN_PROGRESS', claimedBy: 'cashier-1' })

    expect(await code(service.claim('order_d_0001', 'cashier-2'))).toBe('LOCKED')
    expect(await code(service.remove('order_d_0001', 'cashier-2'))).toBe('LOCKED')
    // El mismo cajero puede volver a retomarla (idempotente) y devolverla a la espera.
    expect((await service.claim('order_d_0001', 'cashier-1')).version).toBe(claimed.version)
    const parked = await service.save(input('order_d_0001', 'ESP-D1'), 'cashier-1')
    expect(parked).toMatchObject({ status: 'PENDING', claimedBy: null })
  })

  it('cancelar y referencia; una orden cerrada ya no se modifica', async () => {
    const service = PendingSalesFactory(STORE)
    await service.save(input('order_e_0001', 'ESP-E1'), 'cashier-1')
    expect((await service.setReference('order_e_0001', ' Mesa 12 ', 'cashier-1')).reference).toBe('Mesa 12')
    expect((await service.setStatus('order_e_0001', 'CANCELLED', 'cashier-1')).status).toBe('CANCELLED')
    expect(await code(service.claim('order_e_0001', 'cashier-1'))).toBe('CLOSED')
    expect((await service.list()).some(sale => sale.id === 'order_e_0001')).toBe(false)
    expect((await service.list({ statuses: ['CANCELLED'] })).some(sale => sale.id === 'order_e_0001')).toBe(true)
  })

  it('la venta la marca COMPLETED en su transacción y un rollback la deja pendiente', async () => {
    const service = PendingSalesFactory(STORE)
    await service.save(input('order_f_0001', 'ESP-F1'), 'cashier-1')
    await service.claim('order_f_0001', 'cashier-1')
    const settlement = pendingSaleSettlement(STORE)
    const db = sandbox.db.connect()

    await expect(db.transaction(async tx => {
      await settlement.complete({ id: 'order_f_0001', saleReference: 'SALE-1', actorId: 'cashier-1' }, tx)
      throw new Error('venta fallida')
    })).rejects.toThrow('venta fallida')
    expect((await service.list()).find(sale => sale.id === 'order_f_0001')?.status).toBe('IN_PROGRESS')

    await db.transaction(async tx => {
      await settlement.complete({ id: 'order_f_0001', saleReference: 'SALE-2', actorId: 'cashier-1' }, tx)
    })
    const [completed] = await service.list({ statuses: ['COMPLETED'] })
    expect(completed).toMatchObject({ id: 'order_f_0001', status: 'COMPLETED', saleReference: 'SALE-2' })
    // Reintento de la MISMA venta (misma referencia): idempotente, no falla.
    await db.transaction(async tx => {
      await settlement.complete({ id: 'order_f_0001', saleReference: 'SALE-2', actorId: 'cashier-1' }, tx)
    })
    // R2.02: otra venta sobre la orden ya cobrada se rechaza (aborta su transacción).
    expect(await code(db.transaction(async tx => {
      await settlement.complete({ id: 'order_f_0001', saleReference: 'SALE-3', actorId: 'cashier-1' }, tx)
    }))).toBe('CLOSED')
    expect(await code(db.transaction(async tx => {
      await settlement.complete({ id: 'order_inexistente', saleReference: 'SALE-4', actorId: 'cashier-1' }, tx)
    }))).toBe('NOT_FOUND')
    expect((await service.list({ statuses: ['COMPLETED'] }))[0].saleReference).toBe('SALE-2')
    // D2: una orden cobrada no se elimina ni se cancela; el reintento de la venta sigue siendo idempotente.
    expect(await code(service.remove('order_f_0001', 'cashier-1'))).toBe('CLOSED')
    expect(await code(service.setStatus('order_f_0001', 'CANCELLED', 'cashier-1'))).toBe('CLOSED')
    await db.transaction(async tx => {
      await settlement.complete({ id: 'order_f_0001', saleReference: 'SALE-2', actorId: 'cashier-1' }, tx)
    })
    expect((await service.list({ statuses: ['COMPLETED'] }))[0]).toMatchObject({ id: 'order_f_0001', saleReference: 'SALE-2' })
  })

  it('eliminar quita la orden', async () => {
    const service = PendingSalesFactory(STORE)
    await service.save(input('order_g_0001', 'ESP-G1'), 'cashier-1')
    await service.remove('order_g_0001', 'cashier-1')
    expect((await service.list()).some(sale => sale.id === 'order_g_0001')).toBe(false)
  })

  it('aparta stock al guardar y no deja pasarse de lo disponible', async () => {
    const service = PendingSalesFactory(STORE)
    await service.save(burger('order_s_0001', 'ESP-S1', 3), 'cashier-1')
    expect(await reservedOf('p-5')).toBe(3)
    // Quedan 2 disponibles: 3 más no caben.
    expect(await code(service.save(burger('order_s_0002', 'ESP-S2', 3), 'cashier-1'))).toBe('INSUFFICIENT_STOCK')
    expect(await reservedOf('p-5')).toBe(3)
    await service.save(burger('order_s_0002', 'ESP-S2', 2), 'cashier-1')
    expect(await reservedOf('p-5')).toBe(5)
  })

  it('volver a guardar reemplaza la reserva; cancelar y eliminar la liberan', async () => {
    const service = PendingSalesFactory(STORE)
    // order_s_0001 pasa de 3 a 1 unidad: se liberan 2.
    await service.save(burger('order_s_0001', 'ESP-S1', 1), 'cashier-1')
    expect(await reservedOf('p-5')).toBe(3)
    await service.setStatus('order_s_0001', 'CANCELLED', 'cashier-1')
    expect(await reservedOf('p-5')).toBe(2)
    await service.remove('order_s_0002', 'cashier-1')
    expect(await reservedOf('p-5')).toBe(0)
  })

  it('retomar mantiene la reserva: otro cajero no puede vender esas unidades', async () => {
    const service = PendingSalesFactory(STORE)
    await service.save(burger('order_s_0004', 'ESP-S4', 4), 'cashier-1')
    await service.claim('order_s_0004', 'cashier-1')
    expect(await reservedOf('p-5')).toBe(4)
    // Solo queda 1 libre mientras cashier-1 atiende la orden.
    expect(await code(service.save(burger('order_s_0005', 'ESP-S5', 2), 'cashier-2'))).toBe('INSUFFICIENT_STOCK')
    // Devolverla a la espera con otra cantidad ajusta la reserva (no la duplica).
    await service.save(burger('order_s_0004', 'ESP-S4', 2), 'cashier-1')
    expect(await reservedOf('p-5')).toBe(2)
    // Cobrarla tras retomarla consume la reserva una sola vez.
    await service.claim('order_s_0004', 'cashier-1')
    await sandbox.db.connect().transaction(async tx => {
      await pendingSaleSettlement(STORE).complete({ id: 'order_s_0004', saleReference: 'SALE-S4', actorId: 'cashier-1' }, tx)
    })
    expect(await reservedOf('p-5')).toBe(0)
  })

  it('al cobrar, la venta consume la reserva (no compite con su propia orden)', async () => {
    const service = PendingSalesFactory(STORE)
    await service.save(burger('order_s_0003', 'ESP-S3', 5), 'cashier-1')
    expect(await reservedOf('p-5')).toBe(5)
    await sandbox.db.connect().transaction(async tx => {
      await pendingSaleSettlement(STORE).complete({ id: 'order_s_0003', saleReference: 'SALE-S3', actorId: 'cashier-1' }, tx)
    })
    expect(await reservedOf('p-5')).toBe(0)
  })
})
