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
    }))).toBe('ALREADY_CHARGED')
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

  it('cobrar una orden cancelada se rechaza como CLOSED, sin decir que se cobró ni guardar referencia', async () => {
    const service = PendingSalesFactory(STORE)

    await service.save(input('order_x_0001', 'ESP-X1'), 'cashier-1')
    await service.setStatus('order_x_0001', 'CANCELLED', 'cashier-1')
    const error = await sandbox.db.connect().transaction(async tx => {
      await pendingSaleSettlement(STORE).complete({ id: 'order_x_0001', saleReference: 'SALE-X', actorId: 'cashier-1' }, tx)
    }).then(() => null, (e: unknown) => e)

    expect(error).toMatchObject({ code: 'CLOSED', saleReference: null })
    expect((await service.list({ statuses: ['CANCELLED'] })).find(sale => sale.id === 'order_x_0001')).toMatchObject({ status: 'CANCELLED', saleReference: null })
  })

  it('una cantidad 0, negativa, decimal o ausente se rechaza al guardar: ni orden ni reserva', async () => {
    const service = PendingSalesFactory(STORE)
    const before = await reservedOf('p-5')
    const cart = (ProQuantity: unknown, dataExtra: unknown[] = []) => ({
      id: 'order_q_0001', ticket: 'ESP-Q1', itemCount: 2, total: '7000',
      snapshot: JSON.stringify({ products: [
        { pId: 'p-5', pName: 'Hamburguesa', ProQuantity: 1, ProPrice: 7000 },
        { pId: 'p-5', pName: 'Hamburguesa', ProQuantity, ProPrice: 7000, dataExtra }], values: {} })
    })

    for (const quantity of [0, -1, 1.5, '0', 'x', null, undefined]) {
      await expect(service.save(cart(quantity), 'cashier-1')).rejects.toMatchObject({ code: 'INVALID_INPUT', message: 'La cantidad de «Hamburguesa» debe ser un número entero mayor que cero.' })
    }
    for (const quantity of [-1, 0.5, 'x']) expect(await code(service.save(cart(1, [{ exPid: 'e-1', quantity }]), 'cashier-1'))).toBe('INVALID_INPUT')
    expect((await service.list({ statuses: ['PENDING', 'IN_PROGRESS', 'CANCELLED', 'COMPLETED'] })).some(sale => sale.id === 'order_q_0001')).toBe(false)
    expect(await reservedOf('p-5')).toBe(before)
    // Un adicional sin elegir viaja con cantidad 0: la orden se guarda y aparta las 2 unidades del producto.
    await service.save(cart(1, [{ exPid: 'e-1', quantity: 0 }]), 'cashier-1')
    expect(await reservedOf('p-5')).toBe(before + 2)
    await service.setStatus('order_q_0001', 'CANCELLED', 'cashier-1')
    expect(await reservedOf('p-5')).toBe(before)
  })

  it('el total debe salir del carrito y la cantidad de productos la cuenta el servidor', async () => {
    const service = PendingSalesFactory(STORE)
    // Formato real del POS: ProPrice y newExtraPrice son netos de línea (7.000 + 2 × 1.500 = 10.000).
    const cart = (total: string, extra: object = {}, itemCount = 99) => ({
      id: 'order_t_0001', ticket: 'ESP-T1', itemCount, total,
      snapshot: JSON.stringify({ products: [{ pId: 'p-5', pName: 'Hamburguesa', ProQuantity: 1, unitPrice: 7000, ProPrice: 7000,
        dataExtra: [{ quantity: 2, extraPrice: 1500, newExtraPrice: 3000 }, { quantity: 0, newExtraPrice: 800 }] }], ...extra })
    })
    const message = 'El total de la orden no coincide con sus productos. Revisa el carrito y vuelve a guardarla.'

    for (const wrong of [cart('1'), cart('9999.97'), cart('10000', { taxAdded: '800.00' }), cart('10800.02', { taxAdded: '798' }), cart('99999', { taxAdded: 0 })]) {
      await expect(service.save(wrong, 'cashier-1')).rejects.toMatchObject({ code: 'INVALID_INPUT', message })
    }
    expect((await service.list()).some(sale => sale.id === 'order_t_0001')).toBe(false)
    expect(await service.save(cart('10800', { taxAdded: '800.00' }), 'cashier-1')).toMatchObject({ total: '10800', itemCount: 1 })
    // Un equipo anterior no informa el impuesto que se suma: se acepta si no es menor que los productos.
    expect(await service.save({ ...cart('10800'), id: 'order_t_0002', ticket: 'ESP-T2' }, 'cashier-1')).toMatchObject({ itemCount: 1 })
    for (const id of ['order_t_0001', 'order_t_0002']) await service.setStatus(id, 'CANCELLED', 'cashier-1')
  })

  it('repetir una acción cuya respuesta se perdió no falla ni aplica dos veces: retomar, cancelar y borrar', async () => {
    const service = PendingSalesFactory(STORE)
    const free = await reservedOf('p-5')

    await service.save(burger('order_r_0001', 'ESP-R1', 2), 'cashier-1')
    const first = await service.claim('order_r_0001', 'cashier-1')
    const again = await service.claim('order_r_0001', 'cashier-1')

    expect([first.status, again.status, again.claimedBy]).toEqual(['IN_PROGRESS', 'IN_PROGRESS', 'cashier-1'])
    expect(await reservedOf('p-5')).toBe(free + 2)
    const cancelled = await service.setStatus('order_r_0001', 'CANCELLED', 'cashier-1')

    expect(await service.setStatus('order_r_0001', 'CANCELLED', 'cashier-1')).toEqual(cancelled)
    expect(await reservedOf('p-5')).toBe(free)
    expect([await service.remove('order_r_0001', 'cashier-1'), await service.remove('order_r_0001', 'cashier-1')]).toEqual([true, true])
    expect((await service.list({ statuses: ['CANCELLED'] })).some(sale => sale.id === 'order_r_0001')).toBe(false)
  })

  it('un estado inválido o una orden que atiende otro cajero no cambian nada; la referencia se guarda hasta 120 letras y queda la última', async () => {
    const service = PendingSalesFactory(STORE)

    await service.save(burger('order_w_0001', 'ESP-W1', 1), 'cashier-1')
    const read = async () => (await service.list()).find(sale => sale.id === 'order_w_0001')
    const before = await read()

    for (const status of ['COMPLETED', 'IN_PROGRESS', '', 'x']) expect(await code(service.setStatus('order_w_0001', status as 'PENDING', 'cashier-1'))).toBe('INVALID_INPUT')
    expect(await read()).toEqual(before)

    const claimed = await service.claim('order_w_0001', 'cashier-1')

    expect(await code(service.setStatus('order_w_0001', 'CANCELLED', 'cashier-2'))).toBe('LOCKED')
    expect(await code(service.setStatus('order_w_0001', 'PENDING', 'cashier-2'))).toBe('LOCKED')
    expect(await code(service.setReference('order_w_0001', 'Mesa 9', 'cashier-2'))).toBe('LOCKED')
    expect(await read()).toEqual(claimed)

    await service.setStatus('order_w_0001', 'PENDING', 'cashier-1')
    expect((await service.setReference('order_w_0001', ` ${'a'.repeat(130)} `, 'cashier-1')).reference).toBe('a'.repeat(120))
    await Promise.all([service.setReference('order_w_0001', 'Mesa 1', 'cashier-1'), service.setReference('order_w_0001', 'Mesa 2', 'cashier-2')])
    // Cada cambio sube la versión: un cobro con la versión anterior se detecta.
    expect(await read()).toMatchObject({ reference: expect.stringMatching(/^Mesa [12]$/), version: claimed.version + 4, snapshot: claimed.snapshot })
    await service.setStatus('order_w_0001', 'CANCELLED', 'cashier-1')
  })

  it('alcance OWN: una orden ajena no se guarda, cancela, renombra, borra ni cobra; queda intacta', async () => {
    const service = PendingSalesFactory(STORE)
    const saved = await service.save(input('order_own_0009', 'ESP-O9'), 'cashier-own-2')
    const mine = PendingSalesFactory(STORE, { id: 'cashier-own-1', scope: 'OWN' })

    expect(await code(mine.save({ ...input('order_own_0009', 'ESP-O9'), customerName: 'Otro' }, 'cashier-own-1'))).toBe('FORBIDDEN')
    expect(await code(mine.setStatus('order_own_0009', 'CANCELLED', 'cashier-own-1'))).toBe('FORBIDDEN')
    expect(await code(mine.setReference('order_own_0009', 'Mesa 1', 'cashier-own-1'))).toBe('FORBIDDEN')
    expect(await code(mine.remove('order_own_0009', 'cashier-own-1'))).toBe('FORBIDDEN')
    expect(await code(sandbox.db.connect().transaction(async tx => {
      await pendingSaleSettlement(STORE, 'OWN').complete({ id: 'order_own_0009', saleReference: 'SALE-OWN', actorId: 'cashier-own-1' }, tx)
    }))).toBe('FORBIDDEN')
    expect((await service.list()).find(sale => sale.id === 'order_own_0009')).toEqual(saved)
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

  it('reintentar un guardado sin respuesta con el carrito cambiado deja una sola orden y una sola reserva, con lo de ahora', async () => {
    const service = PendingSalesFactory(STORE)
    const cart = (quantity: number) => ({ id: 'order_y_0001', ticket: 'ESP-Y1', itemCount: 1, total: String(7000 * quantity), expectedVersion: 1,
      snapshot: JSON.stringify({ products: [{ pId: 'p-5', pName: 'Hamburguesa', ProQuantity: quantity, unitPrice: 7000, ProPrice: 7000 * quantity }], values: {} }) })
    const lines = async () => (await service.list()).filter(sale => sale.id === 'order_y_0001').map(sale => [sale.version, sale.total, JSON.parse(sale.snapshot).products[0].ProQuantity])

    // La versión esperada de una orden que aún no existe no impide crearla.
    await service.save(cart(1), 'cashier-1')
    expect(await lines()).toEqual([[1, '7000', 1]])
    await service.save(cart(2), 'cashier-1')
    expect(await lines()).toEqual([[2, '14000', 2]])
    // Otro cambio entretanto: el reintento viejo no lo pisa.
    await expect(service.save(cart(3), 'cashier-1')).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await lines()).toEqual([[2, '14000', 2]])
    await service.setStatus('order_y_0001', 'CANCELLED', 'cashier-1')
  })

  it('referencia: con la versión leída, el cambio de otro equipo no se pisa; repetir la misma no falla; sin versión sigue funcionando', async () => {
    const service = PendingSalesFactory(STORE)
    const { version } = await service.save({ ...input('order_xr_001', 'ESP-XR1') }, 'cashier-1')

    expect(await service.setReference('order_xr_001', 'Mesa 4', 'cashier-1', version)).toMatchObject({ reference: 'Mesa 4', version: version + 1 })
    await expect(service.setReference('order_xr_001', 'Mesa 9', 'cashier-2', version)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await service.setReference('order_xr_001', 'Mesa 4', 'cashier-1', version)).toMatchObject({ reference: 'Mesa 4', version: version + 1 })
    expect(await service.setReference('order_xr_001', 'Mesa 5', 'cashier-1')).toMatchObject({ reference: 'Mesa 5', version: version + 2 })
    await service.setStatus('order_xr_001', 'CANCELLED', 'cashier-1')
  })
})
