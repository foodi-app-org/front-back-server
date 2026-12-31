import { InsufficientStockError } from '@modules/stock/domain/errors/errors'

import type { RegisterSaleCommand, RegisterSaleDeps } from './register-sale.ports'
import { RegisterSaleUseCase } from './register-sale.usecase'

/**
 * RegisterSaleUseCase without GraphQL or a database: in-memory ports that
 * record every call, so the order of locks, writes and events is visible.
 */
const PRICES: Record<string, number> = { 'prod-a': 10000, 'prod-b': 2500 }
/** Active tables of the tenant (inactive or foreign tables are simply absent). */
const TABLES: Record<string, { tableId: string; tableName: string; section: string | null }> = {
  'table-1': { tableId: 'table-1', tableName: 'Mesa 1', section: 'Salón' }
}

function harness (overrides: Partial<RegisterSaleDeps> = {}) {
  const calls: string[] = []
  const lines: Array<Record<string, unknown>> = []
  let committed = false
  const deps: RegisterSaleDeps = {
    storeId: 'store-1',
    financialEnabled: false,
    createPayment: () => { throw new Error('not used') },
    runInTransaction: async work => {
      calls.push('tx:begin')
      const result = await work('tx')

      committed = true
      calls.push('tx:commit')

      return result
    },
    storeExists: async () => true,
    orders: {
      findByReference: async () => null,
      create: async sale => { calls.push('order:create')

 return { success: true, data: { ...sale, stPId: 'sale-1', id: 'client-1' } } }
    },
    lookups: { concludedStatusId: async () => 'status-concluded', defaultClientId: async () => 'client-1' },
    catalog: {
      lockProducts: async ids => { calls.push(`lock:${ids.join(',')}`) },
      getProduct: async pId => {
        calls.push(`price:${pId}`)
        if (!(pId in PRICES)) throw new Error(`Active product not found: ${pId}`)

        return { unitPrice: PRICES[pId] }
      },
      getExtras: async () => [],
      readSoldRows: async () => lines.map(l => ({
        shoppingCartId: String(l.shoppingCartId), idStore: 'store-1', priceProduct: l.priceProduct, cantProducts: l.cantProducts,
        free: l.free, products: { ProPrice: l.unitPrice, free: l.free, dataExtra: [] }
      })) as never
    },
    stock: {
      decrementProduct: async (pId, qty) => { calls.push(`stock:${pId}:${qty}`) },
      decrementExtra: async () => undefined
    },
    cart: {
      createLine: async line => {
        const shoppingCartId = `cart-${lines.length + 1}`

        lines.push({ ...line, shoppingCartId, unitPrice: PRICES[String(line.pId)] })

        return { success: true, data: { pId: `sold-${line.pId}`, shoppingCartId } }
      },
      createSoldExtras: async () => ({ success: true }),
      createSoldOptionals: async () => ({ success: true })
    },
    delivery: {
      validateQuote: raw => raw as never,
      quote: async () => { throw new Error('no delivery in these tests') },
      record: async () => undefined,
      getSaleDelivery: async () => null
    },
    validation: { line: () => null, header: sale => ({ errors: null, value: sale }) },
    tables: {
      findActive: async tableId => {
        calls.push(`table:${tableId}`)

        return TABLES[tableId] ?? null
      }
    },
    publishSale: jest.fn(async () => { calls.push('publish') }),
    publishTableSale: jest.fn(async () => { calls.push('publish:table') }),
    ...overrides
  }

  return { deps, calls, lines, useCase: new RegisterSaleUseCase(deps), isCommitted: () => committed }
}

const command = (input: RegisterSaleCommand['input'], totalProductsPrice: number, extra: Partial<RegisterSaleCommand> = {}): RegisterSaleCommand => ({
  input, totalProductsPrice, pCodeRef: 'SALE-1', shoppingCartRefCode: 'CART-1', tip: 0, change: 0, valueDelivery: 0, ...extra
} as RegisterSaleCommand)
const line = (pId: string, cantProducts: number, extra: Record<string, unknown> = {}) =>
  ({ pId, cantProducts, refCodePid: `ref-${pId}`, dataExtra: [], dataOptional: [], ...extra })
const actor = { userId: 'cashier-1' }
/** D-12: dueño u orders.approve (cortesías y descuentos por encima del umbral). */
const approver = { userId: 'admin-1', canApproveDiscount: true }

describe('RegisterSaleUseCase', () => {
  it('bloquea los productos ordenados y sin repetir antes de cualquier otra lectura o escritura', async () => {
    const { useCase, calls } = harness()
    const result = await useCase.execute(command([line('prod-b', 1), line('prod-a', 1), line('prod-b', 1)], 15000), actor)

    expect(result.success).toBe(true)
    expect(calls.slice(0, 2)).toEqual(['tx:begin', 'lock:prod-a,prod-b'])
  })

  it('cobra el precio del catálogo, no el que envía el cliente', async () => {
    const { useCase, lines } = harness()
    const result = await useCase.execute(command([line('prod-a', 2, { ProPrice: 1 })], 20000), actor)

    expect(result.success).toBe(true)
    expect(lines[0]).toMatchObject({ priceProduct: 10000, cantProducts: 2 })
    expect(result.data).toMatchObject({ totalProductsPrice: 20000, idStatus: 'status-concluded', pCodeRef: 'SALE-1' })
  })

  it('rechaza la venta si el total del cliente no cuadra con el catálogo', async () => {
    const { useCase, deps, isCommitted } = harness()
    const result = await useCase.execute(command([line('prod-a', 2)], 15000), actor)

    expect(result.success).toBe(false)
    expect(result.message).toMatch(/monetary mismatch \(expected 20000\.00, received 15000\)/)
    // H7: definitivo y tipado para que el POS refresque catálogo/impuestos (nunca "verifica el pago").
    expect(result.errors).toEqual([expect.objectContaining({ type: 'pricing.mismatch' })])
    expect(isCommitted()).toBe(false)
    expect(deps.publishSale).not.toHaveBeenCalled()
  })

  it('una línea gratis se registra a precio cero', async () => {
    const { useCase, lines } = harness()
    const result = await useCase.execute(command([line('prod-a', 1), line('prod-b', 1, { free: true })], 10000), approver)

    expect(result.success).toBe(true)
    expect(lines[1]).toMatchObject({ priceProduct: 0, free: true })
  })

  it('sin stock revierte todo y responde con el detalle, sin publicar el evento', async () => {
    const { useCase, deps, isCommitted } = harness({
      stock: {
        decrementProduct: async pId => { throw new InsufficientStockError(pId, 5, 2) },
        decrementExtra: async () => undefined
      }
    })
    const result = await useCase.execute(command([line('prod-a', 5)], 50000), actor)

    expect(result).toMatchObject({ success: false, message: 'Solo hay 2 unidades disponibles de este producto.' })
    // Sin nombre en el catálogo: mensaje genérico, pero la unidad sigue identificada.
    expect(result.errors?.[0]).toMatchObject({ type: 'stock.insufficient', context: { value: 5, limit: 2, pId: 'prod-a', unitType: 'PRODUCT', name: null } })
    expect(isCommitted()).toBe(false)
    expect(deps.publishSale).not.toHaveBeenCalled()
  })

  it('sin stock de un producto o adicional: el error nombra la unidad real y su tipo', async () => {
    const base = harness().deps.catalog
    const named = (stock: RegisterSaleDeps['stock']) => harness({
      catalog: {
        ...base,
        getProduct: async pId => ({ unitPrice: PRICES[pId], name: 'Combo Familiar' }),
        getExtras: async () => [{ exPid: 'ex-1', extraName: 'Queso extra', extraPrice: 0, quantity: 1 }]
      },
      stock
    }).useCase.execute(command([line('prod-a', 5)], 50000), actor)
    const product = await named({ decrementProduct: async pId => { throw new InsufficientStockError(pId, 5, 2, { reserved: 3, onHand: 5 }) }, decrementExtra: async () => undefined })

    expect(product).toMatchObject({ success: false, message: 'Solo hay 2 unidades disponibles de Combo Familiar. Otras 3 están comprometidas en pedidos activos.' })
    expect(product.errors?.[0]).toMatchObject({ context: { pId: 'prod-a', unitType: 'PRODUCT', name: 'Combo Familiar', reserved: 3, onHand: 5 } })

    const extra = await named({ decrementProduct: async () => undefined, decrementExtra: async exPid => { throw new InsufficientStockError(exPid, 1, 0) } })

    expect(extra).toMatchObject({ success: false, message: 'Queso extra no tiene unidades disponibles.' })
    expect(extra.errors?.[0]).toMatchObject({ context: { pId: 'ex-1', unitType: 'EXTRA', name: 'Queso extra', value: 1, limit: 0 } })
  })

  it('publica el evento una sola vez y solo después del commit', async () => {
    const { useCase, calls, deps } = harness()

    await useCase.execute(command([line('prod-a', 1)], 10000), actor)
    expect(deps.publishSale).toHaveBeenCalledTimes(1)
    expect(deps.publishSale).toHaveBeenCalledWith({ id: 'client-1', idStore: 'store-1', pCodeRef: 'SALE-1' })
    expect(calls.indexOf('publish')).toBeGreaterThan(calls.indexOf('tx:commit'))
  })

  it('avisa la venta nueva con su total solo después del commit', async () => {
    const notifySale = jest.fn()
    const { useCase, calls } = harness({ notifySale: (sale: unknown) => { calls.push('notify'); notifySale(sale) } })

    await useCase.execute(command([line('prod-a', 1)], 10000), actor)
    expect(notifySale).toHaveBeenCalledTimes(1)
    expect(notifySale).toHaveBeenCalledWith({ idStore: 'store-1', pCodeRef: 'SALE-1', total: expect.any(String) })
    expect(Number(notifySale.mock.calls[0][0].total)).toBe(10000)
    expect(calls.indexOf('notify')).toBeGreaterThan(calls.indexOf('tx:commit'))
  })

  it('no avisa al reintentar una venta ya registrada', async () => {
    const notifySale = jest.fn()
    const { useCase } = harness({
      notifySale,
      orders: { findByReference: async () => ({ success: true, data: { stPId: 'sale-0', pCodeRef: 'SALE-1', idStore: 'store-1' } }), create: async () => { throw new Error('no debe crear') } }
    })
    const result = await useCase.execute(command([line('prod-a', 1)], 10000), actor)

    expect(result).toMatchObject({ success: true, message: 'Sale already registered' })
    expect(notifySale).not.toHaveBeenCalled()
  })

  it('una línea inválida se rechaza antes de abrir la transacción', async () => {
    const { useCase, calls } = harness({
      validation: { line: () => [{ message: 'cantProducts inválido', path: ['cantProducts'], type: 'number.base' }], header: sale => ({ errors: null, value: sale }) }
    })
    const result = await useCase.execute(command([line('prod-a', 1)], 10000), actor)

    expect(result).toMatchObject({ success: false, message: 'Validation error' })
    expect(calls).not.toContain('tx:begin')
  })

  it('sin caja: reintentar una referencia existente devuelve la venta original sin escribir', async () => {
    const original = { stPId: 'sale-0', pCodeRef: 'SALE-1', idStore: 'store-1' }
    const { useCase, calls } = harness({
      orders: { findByReference: async () => ({ success: true, data: original }), create: async () => { throw new Error('no debe crear') } }
    })
    const result = await useCase.execute(command([line('prod-a', 1)], 10000), actor)

    expect(result).toMatchObject({ success: true, message: 'Sale already registered', data: original })
    expect(calls).toEqual([])
  })

  it('sin caja: rechaza una petición que trae datos de pago', async () => {
    const { useCase, calls } = harness()
    const result = await useCase.execute(command([line('prod-a', 1)], 10000, { cashSessionId: 'session-1' } as never), actor)

    expect(result).toMatchObject({ success: false, message: 'Verifica el pago original: la gestión de caja no está habilitada' })
    expect(calls).toEqual([])
  })

  it('disco lleno: rechazo definitivo solo si se comprobó que no hay venta con esa referencia', async () => {
    // Forma real de Sequelize cuando SQLite no puede confirmar por falta de espacio.
    const full = Object.assign(new Error('SQLITE_FULL: database or disk is full'), { parent: Object.assign(new Error('full'), { code: 'SQLITE_FULL' }) })
    const attempt = async (findVerifiedReplay: jest.Mock) => {
      const payment = { findVerifiedReplay, prepare: jest.fn(async () => ({ __prepared: true as const })), record: jest.fn(async () => { throw full }) }

      return await harness({ financialEnabled: true, createPayment: () => payment }).useCase.execute(command([line('prod-a', 1)], 10000), actor)
    }

    expect(await attempt(jest.fn(async () => null))).toMatchObject({ success: false, message: expect.stringContaining('La venta no se registró: el disco'), errors: [{ type: 'storage.full' }] })
    expect((await attempt(jest.fn().mockResolvedValueOnce(null).mockRejectedValue(new Error('disk I/O error')))).message).toContain('Verifica el pago original')
  })

  it('con caja: un error de infraestructura nunca se presenta como venta fallida definitiva', async () => {
    const payment = {
      findVerifiedReplay: jest.fn(async () => null),
      prepare: jest.fn(async () => ({ __prepared: true as const })),
      record: jest.fn(async () => { throw new Error('connection reset') })
    }
    const { useCase } = harness({ financialEnabled: true, createPayment: () => payment })
    const result = await useCase.execute(command([line('prod-a', 1)], 10000), actor)

    expect(result).toMatchObject({ success: false, message: 'Verifica el pago original: no fue posible confirmar el resultado' })
    expect(payment.findVerifiedReplay).toHaveBeenCalledTimes(2)
  })

  it('con caja: si la evidencia del pago original existe, el reintento devuelve esa venta', async () => {
    const original = { stPId: 'sale-0', pCodeRef: 'SALE-1', idStore: 'store-1' }
    const payment = { findVerifiedReplay: jest.fn(async () => ({ stPId: 'sale-0' })), prepare: jest.fn(), record: jest.fn() }
    const { useCase, calls } = harness({
      financialEnabled: true, createPayment: () => payment as never,
      orders: { findByReference: async () => ({ success: true, data: original }), create: async () => { throw new Error('no debe crear') } }
    })
    const result = await useCase.execute(command([line('prod-a', 1)], 10000), actor)

    expect(result).toMatchObject({ success: true, message: 'Sale already registered', data: original })
    expect(payment.prepare).not.toHaveBeenCalled()
    expect(calls).toEqual([])
  })
})

describe('RegisterSaleUseCase · D-12 cortesías y descuentos (RT-06-02)', () => {
  const forbidden = expect.objectContaining({ type: 'SALE_DISCOUNT_FORBIDDEN', path: ['input'] })
  const percent = (value: number) => ({ discount: { type: 'PERCENT', value } })
  const amount = (value: number) => ({ discount: { type: 'AMOUNT', value } })

  it('cajero (solo orders.create) con 5 % pasa y queda registrado quién lo aplicó', async () => {
    const { useCase } = harness()
    const result = await useCase.execute(command([line('prod-a', 1)], 9500, percent(5)), actor)

    expect(result.success).toBe(true)
    expect(result.data).toMatchObject({ netTotal: 9500, discountAmount: 500, discountAppliedBy: 'cashier-1' })
  })

  it('el descuento se persiste en los campos estructurados; la columna heredada discount (INTEGER) queda en null', async () => {
    const pct = await harness().useCase.execute(command([line('prod-a', 1)], 9500, percent(5)), actor)

    expect(pct.success).toBe(true)
    expect(pct.data).toMatchObject({ discount: null, discountType: 'PERCENT', discountValue: 5, discountAmount: 500, netTotal: 9500 })
    const amt = await harness().useCase.execute(command([line('prod-a', 1)], 9500, amount(500)), actor)

    expect(amt.success).toBe(true)
    expect(amt.data).toMatchObject({ discount: null, discountType: 'AMOUNT', discountValue: 500, discountAmount: 500, netTotal: 9500 })
  })

  it('cajero con 15 % o con cortesía → SALE_DISCOUNT_FORBIDDEN antes de abrir la transacción', async () => {
    const { useCase, calls } = harness()
    const over = await useCase.execute(command([line('prod-a', 1)], 8500, percent(15)), actor)
    const free = await useCase.execute(command([line('prod-a', 1), line('prod-b', 1, { free: true })], 10000), actor)

    for (const result of [over, free]) {
      expect(result.success).toBe(false)
      expect(result.errors).toEqual([forbidden])
    }
    expect(calls).not.toContain('tx:begin')
  })

  it('administrador (orders.approve) con cortesía y 100 % pasa; sin descuento discountAppliedBy queda en null', async () => {
    // One harness per sale: its in-memory cart keeps every line it created.
    const free = await harness().useCase.execute(command([line('prod-a', 1), line('prod-b', 1, { free: true })], 10000), approver)

    expect(free.data).toMatchObject({ netTotal: 10000, discountAppliedBy: 'admin-1' })
    const all = await harness().useCase.execute(command([line('prod-a', 1)], 0, percent(100)), approver)

    expect(all.data).toMatchObject({ netTotal: 0, discountAppliedBy: 'admin-1' })
    const plain = await harness().useCase.execute(command([line('prod-a', 1)], 10000), actor)

    expect(plain.data).toMatchObject({ discountAppliedBy: null })
  })

  it('el umbral configurado en la tienda cambia el resultado', async () => {
    const at20 = harness({ maxDiscountPercent: async () => 20 })

    expect((await at20.useCase.execute(command([line('prod-a', 1)], 8500, percent(15)), actor)).success).toBe(true)
    const at0 = harness({ maxDiscountPercent: async () => 0 })

    expect((await at0.useCase.execute(command([line('prod-a', 1)], 9500, percent(5)), actor)).errors).toEqual([forbidden])
  })

  it('AMOUNT se compara como % exacto del elegible: 1.250 de 10.000 con tope 12,5 % pasa; 1.250,01 se revierte', async () => {
    const ok = harness({ maxDiscountPercent: async () => 12.5 })

    expect((await ok.useCase.execute(command([line('prod-a', 1)], 8750, amount(1250)), actor)).data).toMatchObject({ discountAmount: 1250, netTotal: 8750 })
    const over = harness({ maxDiscountPercent: async () => 12.5 })
    const result = await over.useCase.execute(command([line('prod-a', 1)], 8749.99, amount(1250.01)), actor)

    expect(result.errors).toEqual([forbidden])
    expect(over.calls).not.toContain('order:create')
    expect(over.isCommitted()).toBe(false)
  })

  it('R2: el pendiente con cortesía registra a quien la guardó, no a quien cobra', async () => {
    const complete = jest.fn(async () => ({ discountSavedBy: 'waiter-1' }))
    const result = await harness({ pendingSales: { complete } }).useCase.execute(
      command([line('prod-a', 1), line('prod-b', 1, { free: true })], 10000, { pendingSaleId: 'pending-1' } as never), approver)

    expect(result.data).toMatchObject({ discountAppliedBy: 'waiter-1', netTotal: 10000 })
    const direct = await harness().useCase.execute(command([line('prod-a', 1), line('prod-b', 1, { free: true })], 10000), approver)

    expect(direct.data).toMatchObject({ discountAppliedBy: 'admin-1' })
  })

  it('R1: el rechazo dice qué tiene la venta y qué hacer', async () => {
    const result = await harness().useCase.execute(command([line('prod-a', 1)], 8500, percent(15)), actor)

    expect(result.message).toBe('La venta no se registró: Esta venta tiene un descuento mayor al 10 % permitido. Quítalo o pide a un usuario con permiso para aprobar descuentos que la registre')
  })

  it('pedido pendiente: el cajero con 15 % no lo cobra ni lo completa', async () => {
    const complete = jest.fn(async () => undefined)
    const { useCase, calls } = harness({ pendingSales: { complete } })
    const result = await useCase.execute(command([line('prod-a', 1)], 8500, { ...percent(15), pendingSaleId: 'pending-1' } as never), actor)

    expect(result.errors).toEqual([forbidden])
    expect(complete).not.toHaveBeenCalled()
    expect(calls).not.toContain('tx:begin')
  })

  it('mesa: la cuenta no admite cortesías ni descuentos ni siquiera con orders.approve', async () => {
    const settle = jest.fn(async () => ({ version: 2 }))
    const { useCase } = harness({ tableSessions: { consume: async () => undefined, settle } })
    const tab = { tableId: 'table-1', tableSessionId: 'session-1' }

    expect((await useCase.execute(command([line('prod-a', 1)], 8500, { ...tab, ...percent(15) }), actor)).errors)
      .toEqual([expect.objectContaining({ type: 'table.session.discount' })])
    expect((await useCase.execute(command([line('prod-a', 1, { free: true })], 0, tab), approver)).errors)
      .toEqual([expect.objectContaining({ type: 'table.session.free_line' })])
    expect(settle).not.toHaveBeenCalled()
  })
})

describe('RegisterSaleUseCase · mesas (fase 1)', () => {
  it('venta directa sin mesa: tableId vacío se guarda como null y no publica actividad de mesa', async () => {
    const { useCase, deps, calls } = harness()
    const result = await useCase.execute(command([line('prod-a', 1)], 10000, { tableId: '  ' }), actor)

    expect(result.success).toBe(true)
    expect(result.data).toMatchObject({ tableId: null, tableNameSnapshot: null, tableSectionSnapshot: null, tableSessionId: null })
    expect(calls.some(call => call.startsWith('table:'))).toBe(false)
    expect(deps.publishTableSale).not.toHaveBeenCalled()
  })

  it('venta directa en mesa: guarda el snapshot y publica después del commit', async () => {
    const { useCase, deps, calls } = harness()
    const result = await useCase.execute(command([line('prod-a', 1)], 10000, { tableId: 'table-1' }), actor)

    expect(result.success).toBe(true)
    expect(result.data).toMatchObject({ tableId: 'table-1', tableNameSnapshot: 'Mesa 1', tableSectionSnapshot: 'Salón' })
    expect(deps.publishTableSale).toHaveBeenCalledWith(expect.objectContaining({
      storeId: 'store-1', tableId: 'table-1', sessionId: null, saleId: 'sale-1', saleReference: 'SALE-1'
    }))
    expect(calls.indexOf('publish:table')).toBeGreaterThan(calls.indexOf('tx:commit'))
  })

  it.each([['inexistente', 'table-404'], ['de otro comercio o inactiva', 'table-foreign']])(
    'rechaza una mesa %s sin escribir nada', async (_label, tableId) => {
      const { useCase, deps, calls, isCommitted } = harness()
      const result = await useCase.execute(command([line('prod-a', 1)], 10000, { tableId }), actor)

      expect(result.success).toBe(false)
      expect(result.errors).toEqual([expect.objectContaining({ type: 'table.invalid', path: ['tableId'] })])
      expect(calls).not.toContain('order:create')
      expect(calls.some(call => call.startsWith('stock:'))).toBe(false)
      expect(isCommitted()).toBe(false)
      expect(deps.publishSale).not.toHaveBeenCalled()
      expect(deps.publishTableSale).not.toHaveBeenCalled()
    })

  it('rechaza una cuenta de mesa sin mesa', async () => {
    const { useCase, calls } = harness()
    const result = await useCase.execute(command([line('prod-a', 1)], 10000, { tableSessionId: 'session-1' }), actor)

    expect(result.success).toBe(false)
    expect(result.errors).toEqual([expect.objectContaining({ type: 'table.required' })])
    expect(calls).not.toContain('tx:begin')
  })

  it('rechaza una cuenta de mesa cuando las sesiones no están disponibles', async () => {
    const { useCase } = harness()
    const result = await useCase.execute(command([line('prod-a', 1)], 10000, { tableId: 'table-1', tableSessionId: 'session-1' }), actor)

    expect(result.success).toBe(false)
    expect(result.errors).toEqual([expect.objectContaining({ type: 'table.session.unavailable' })])
  })
})

describe('RegisterSaleUseCase · cobro de una cuenta de mesa (fase 2)', () => {
  const sessionError = (code: string) => Object.assign(new Error('La cuenta cambió'), { name: 'TableSessionError', code })

  it('cierra la cuenta dentro de la transacción y publica la actividad con la sesión después del commit', async () => {
    const settle = jest.fn(async (_input: unknown, _tx: unknown) => ({ version: 7 }))
    const { useCase, deps, calls } = harness({ tableSessions: { consume: async () => { calls.push('consume') }, settle: async (input, tx) => { calls.push('settle')

 return settle(input, tx) } } })
    const result = await useCase.execute(command([line('prod-a', 2, { dataExtra: [{ exPid: 'ex-1', quantity: 1 }] })], 20000, {
      tableId: 'table-1', tableSessionId: 'session-1', expectedTableSessionVersion: 6
    }), actor)

    expect(result.success).toBe(true)
    expect(result.data).toMatchObject({ tableId: 'table-1', tableSessionId: 'session-1' })
    expect(settle).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'session-1', tableId: 'table-1', expectedVersion: 6, saleId: 'sale-1', saleReference: 'SALE-1',
      lines: [{ pId: 'prod-a', quantity: 2, extras: [{ exPid: 'ex-1', quantity: 1 }] }]
    }), 'tx')
    expect(calls.indexOf('settle')).toBeLessThan(calls.indexOf('tx:commit'))
    // Reservations are consumed BEFORE the first stock decrement.
    expect(calls.indexOf('consume')).toBeLessThan(calls.findIndex(call => call.startsWith('stock:')))
    expect(deps.publishTableSale).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-1', version: 7 }))
  })

  it('si la cuenta cambió, la venta completa se revierte (sin stock, sin publicar) con un rechazo definitivo', async () => {
    const { useCase, deps, isCommitted } = harness({ tableSessions: { consume: async () => undefined, settle: async () => { throw sessionError('TABLE_SESSION_VERSION_CONFLICT') } } })
    const result = await useCase.execute(command([line('prod-a', 1)], 10000, { tableId: 'table-1', tableSessionId: 'session-1' }), actor)

    expect(result.success).toBe(false)
    expect(result.errors).toEqual([expect.objectContaining({ type: 'TABLE_SESSION_VERSION_CONFLICT', path: ['tableSessionId'] })])
    expect(isCommitted()).toBe(false)
    expect(deps.publishSale).not.toHaveBeenCalled()
    expect(deps.publishTableSale).not.toHaveBeenCalled()
  })

  it('no permite cortesías ni descuentos al cobrar una cuenta de mesa', async () => {
    const settle = jest.fn(async () => ({ version: 2 }))
    const { useCase, calls } = harness({ tableSessions: { consume: async () => undefined, settle } })
    const free = await useCase.execute(command([line('prod-a', 1, { free: true })], 0, { tableId: 'table-1', tableSessionId: 'session-1' }), actor)

    expect(free.errors).toEqual([expect.objectContaining({ type: 'table.session.free_line' })])
    const discounted = await useCase.execute(command([line('prod-a', 1)], 9000, {
      tableId: 'table-1', tableSessionId: 'session-1', discount: { type: 'AMOUNT', value: 1000 }
    }), actor)

    expect(discounted.errors).toEqual([expect.objectContaining({ type: 'table.session.discount' })])
    expect(settle).not.toHaveBeenCalled()
    expect(calls).not.toContain('tx:begin')
  })

  it('publica los eventos persistidos de la liquidación (mismos ids que la auditoría)', async () => {
    const events = [{ eventId: 'ev-1', type: 'TABLE_SESSION_CLOSED', version: 3, occurredAt: '2026-11-30T10:00:00.000Z' }]
    const { useCase, deps } = harness({ tableSessions: { consume: async () => undefined, settle: async () => ({ version: 3, events }) } })

    await useCase.execute(command([line('prod-a', 1)], 10000, { tableId: 'table-1', tableSessionId: 'session-1' }), actor)
    expect(deps.publishTableSale).toHaveBeenCalledWith(expect.objectContaining({ sessionEvents: events }))
  })
})

describe('RegisterSaleUseCase — impuestos (TAX-2.3)', () => {
  const profile = { taxEnabled: true, activity: null, regime: null, defaultTaxCode: 'IVA_19', pricesIncludeTax: true, deliveryTaxable: true } as never
  const taxes = (resolve: () => unknown) => ({
    loadProfile: jest.fn(async () => profile),
    resolveLineTax: jest.fn(resolve) as never,
    recordLineTaxes: jest.fn(async () => undefined),
    recordSaleTaxLines: jest.fn(async () => undefined)
  })

  it('todas las líneas sin impuesto → cabecera sin campos fiscales y sin escrituras fiscales', async () => {
    const t = taxes(() => null)
    const { useCase } = harness({ taxes: t })
    const result = await useCase.execute(command([line('prod-a', 1)], 10000), actor)

    expect(result.success).toBe(true)
    expect(result.data).not.toHaveProperty('taxEngineVersion')
    expect(t.loadProfile).toHaveBeenCalledTimes(1)
    expect(t.recordLineTaxes).not.toHaveBeenCalled()
    expect(t.recordSaleTaxLines).not.toHaveBeenCalled()
  })

  it('C1: el perfil fiscal se carga en el mismo instante con que se resuelven las líneas', async () => {
    const t = taxes(() => null)
    const { useCase } = harness({ taxes: t })

    await useCase.execute(command([line('prod-a', 1)], 10000), actor)
    const at = (t.loadProfile.mock.calls[0] as unknown[])[0]

    expect(at).toBeInstanceOf(Date)
    expect((t.resolveLineTax as unknown as jest.Mock).mock.calls[0][0].at).toBe(at)
  })

  it('R5.09: con taxEnabled, la línea sin categoría (ni default) se registra NO_GRAVADO y suma a taxBase', async () => {
    const ng = { code: 'NO_GRAVADO', kind: 'PERCENT', rate: 0, included: true, deductible: false }
    const t = taxes(((input: { product: { taxCode: string | null } }) => input.product.taxCode === 'NO_GRAVADO' ? ng : null) as never)
    const base = harness({ taxes: t })
    const created: Record<string, unknown>[] = []
    const { useCase } = harness({
      taxes: t,
      catalog: { ...base.deps.catalog, readSoldRows: async (...args) => (await base.deps.catalog.readSoldRows(...args)).map(row => ({ ...row, tax: ng })) as never },
      orders: {
        findByReference: async () => null as never,
        create: async sale => { created.push(sale as Record<string, unknown>)

 return { success: true, data: { ...sale, stPId: 'sale-1' } as never } }
      }
    })

    ;(useCase as unknown as { deps: { cart: unknown } }).deps.cart = base.deps.cart
    const result = await useCase.execute(command([line('prod-a', 1)], 10000), actor)

    expect(result.success).toBe(true)
    expect(t.resolveLineTax).toHaveBeenLastCalledWith(expect.objectContaining({ product: expect.objectContaining({ taxCode: 'NO_GRAVADO' }) }))
    expect(created[0]).toMatchObject({ taxIncludedTotal: '0.00' })
    expect((t.recordSaleTaxLines.mock.calls[0] as unknown as [{ rows: unknown[] }])[0].rows)
      .toEqual([expect.objectContaining({ code: 'NO_GRAVADO', base: 10000, tax: 0, lines: 1 })])
    // Disabled store (resolveLineTax → null): no NO_GRAVADO fallback; the sale is exactly as before.
    const off = { ...taxes(() => null), loadProfile: jest.fn(async () => ({ ...(profile as object), taxEnabled: false }) as never) }
    const offResult = await harness({ taxes: off }).useCase.execute(command([line('prod-a', 1)], 10000), actor)

    expect(offResult.data).not.toHaveProperty('taxEngineVersion')
    expect(off.resolveLineTax).toHaveBeenCalledTimes(1)
  })

  it('una categoría sin tasa vigente rechaza la venta de forma definitiva (no "verifica el pago")', async () => {
    const t = taxes(() => { const e = new Error('Sin tasa vigente para IVA_19')

 e.name = 'TaxResolutionError'; throw e })
    const { useCase, isCommitted } = harness({ taxes: t })
    const result = await useCase.execute(command([line('prod-a', 1)], 10000), actor)

    expect(result).toMatchObject({ success: false, message: 'La venta no se registró: Sin tasa vigente para IVA_19' })
    expect(result.errors?.[0]).toMatchObject({ type: 'tax.resolution' })
    expect(isCommitted()).toBe(false)
  })

  it('la cabecera persistida debe repetir el snapshot fiscal exacto', async () => {
    const t = taxes(() => ({ code: 'IVA_19', kind: 'PERCENT', rate: 19, included: true, deductible: true }))
    const base = harness({ taxes: t })
    const { useCase, isCommitted } = harness({
      taxes: t,
      catalog: {
        ...base.deps.catalog,
        // The sold rows echo the tax snapshot so the pre-commit verification passes.
        readSoldRows: async (...args) => (await base.deps.catalog.readSoldRows(...args)).map(row => ({ ...row, tax: { code: 'IVA_19', kind: 'PERCENT', rate: 19, included: true } })) as never
      },
      orders: {
        findByReference: async () => null as never,
        create: async sale => ({ success: true, data: { ...sale, stPId: 'sale-1', taxIncludedTotal: 0 } as never })
      }
    })

    // Base harness lines are recorded by `base`; reuse them through its readSoldRows.
    ;(useCase as unknown as { deps: { cart: unknown } }).deps.cart = base.deps.cart
    const result = await useCase.execute(command([line('prod-a', 1)], 10000), actor)

    expect(result.success).toBe(false)
    expect(result.message).toMatch(/taxIncludedTotal/)
    expect(isCommitted()).toBe(false)
    expect(t.recordSaleTaxLines).not.toHaveBeenCalled()
  })

  describe('H5: domicilio propio gravado', () => {
    const inc = { code: 'INC_8', kind: 'PERCENT', rate: 8, included: true, deductible: false }
    const run = async (opts: { deliveryTaxable?: boolean, own?: boolean, echoDelivery?: boolean, lineTax?: typeof inc, defaultTax?: typeof inc, freeLineTax?: typeof inc, onlyFree?: boolean } = {}) => {
      // C5: la primera resolución es la de la línea vendida; la siguiente, el default para el domicilio.
      const lineTax = opts.lineTax ?? inc
      const defaultTax = opts.defaultTax ?? inc
      let resolutions = 0
      const pricingModule = require('../sale-pricing') as typeof import('../sale-pricing')
      const real = pricingModule.calculateSalePricing
      const spy = jest.spyOn(pricingModule, 'calculateSalePricing').mockImplementation((rows, request) => {
        const out = real(rows, request)
        // Liquidación clasificada con 5.000 de domicilio: propio (DELIVERY_REVENUE) o de terceros.
        const settlement = { ...out.totals.settlement, classification: 'CLASSIFIED', posCharge: '5000.00',
          deliveryRevenue: opts.own === false ? '0.00' : '5000.00', thirdPartyPayable: opts.own === false ? '5000.00' : '0.00' }

        return { ...out, totals: { ...out.totals, settlement } } as never
      })

      try {
        // H7: con cortesía, la segunda resolución es la de la línea gratis.
        const sequence = opts.freeLineTax ? [lineTax, opts.freeLineTax] : [lineTax]
        const t = { ...taxes(() => sequence[resolutions++] ?? defaultTax), loadProfile: jest.fn(async () => ({ ...(profile as object), defaultTaxCode: 'INC_8', pricesIncludeTax: false, deliveryTaxable: opts.deliveryTaxable ?? true }) as never) }
        const created: Record<string, unknown>[] = []
        const base = harness({ taxes: t })
        const { useCase } = harness({
          taxes: t,
          catalog: { ...base.deps.catalog, readSoldRows: async (...args) => (await base.deps.catalog.readSoldRows(...args)).map((row, index) => ({ ...row, tax: index === 1 && opts.freeLineTax ? opts.freeLineTax : lineTax })) as never },
          orders: {
            findByReference: async () => null as never,
            create: async sale => {
              created.push(sale as Record<string, unknown>)
              const echo = opts.echoDelivery === false ? { ...sale, taxDeliveryTotal: null, taxDeliveryCode: null } : sale

              return { success: true, data: { ...echo, stPId: 'sale-1' } as never }
            }
          }
        })

        ;(useCase as unknown as { deps: { cart: unknown } }).deps.cart = base.deps.cart
        const result = opts.onlyFree
          ? await useCase.execute(command([line('prod-a', 1, { free: true })], 0), approver)
          : opts.freeLineTax
          ? await useCase.execute(command([line('prod-a', 1), line('prod-b', 1, { free: true })], 10000), approver)
          : await useCase.execute(command([line('prod-a', 1)], 10000), actor)

        return { result, header: created[0], rows: (t.recordSaleTaxLines.mock.calls[0] as unknown as [{ rows: unknown[] }] | undefined)?.[0]?.rows }
      } finally {
        spy.mockRestore()
      }
    }

    it('5.000 con INC_8 → cabecera taxDeliveryTotal 370,37 (taxIncludedTotal solo mercancía) y fila INC_8 fusionada', async () => {
      const { result, header, rows } = await run()

      expect(result.success).toBe(true)
      expect(header).toMatchObject({ taxIncludedTotal: '740.74', taxDeliveryTotal: '370.37', taxDeliveryCode: 'INC_8' })
      expect(rows).toEqual([expect.objectContaining({ code: 'INC_8', rate: 8, base: 13888.89, tax: 1111.11, lines: 1 })])
    })

    it('deliveryTaxable=false o domicilio de terceros → como hoy (sin impuesto en el domicilio)', async () => {
      for (const opts of [{ deliveryTaxable: false }, { own: false }]) {
        const { result, header, rows } = await run(opts)

        expect(result.success).toBe(true)
        expect(header).not.toHaveProperty('taxDeliveryTotal')
        expect(rows).toEqual([expect.objectContaining({ code: 'INC_8', tax: 740.74 })])
      }
    })

    describe('C5: en comercio el domicilio sigue la tarifa del pedido', () => {
      const iva19 = { code: 'IVA_19', kind: 'PERCENT', rate: 19, included: true, deductible: true }
      const iva5 = { code: 'IVA_5', kind: 'PERCENT', rate: 5, included: true, deductible: true }
      const excluded = { code: 'IVA_EXCLUIDO', kind: 'PERCENT', rate: 0, included: true, deductible: false }

      it('pedido al 5 % con default 19 %: domicilio 5.000 al 5 % → 238,10 con código IVA_5', async () => {
        const { result, header, rows } = await run({ lineTax: iva5, defaultTax: iva19 })

        expect(result.success).toBe(true)
        expect(header).toMatchObject({ taxDeliveryTotal: '238.10', taxDeliveryCode: 'IVA_5' })
        expect(rows).toEqual([expect.objectContaining({ code: 'IVA_5', rate: 5, lines: 1 })])
      })

      it('pedido solo de excluidos con default 19 %: el domicilio no causa impuesto', async () => {
        const { result, header, rows } = await run({ lineTax: excluded, defaultTax: iva19 })

        expect(result.success).toBe(true)
        expect(header).not.toHaveProperty('taxDeliveryTotal')
        expect(rows).toEqual([expect.objectContaining({ code: 'IVA_EXCLUIDO', tax: 0 })])
      })

      it('H7: excluidos pagados más una cortesía al 19 %: la cortesía no define la tarifa, el domicilio no causa impuesto', async () => {
        const { result, header } = await run({ lineTax: excluded, freeLineTax: iva19, defaultTax: iva19 })

        expect(result.success).toBe(true)
        expect(header).not.toHaveProperty('taxDeliveryTotal')
        expect(header).not.toHaveProperty('taxDeliveryCode')
      })

      it('H7: 5 % pagado más una cortesía al 19 %: el domicilio sigue lo cobrado (238,10 con IVA_5), no el default por mezcla', async () => {
        const { result, header } = await run({ lineTax: iva5, freeLineTax: iva19, defaultTax: iva19 })

        expect(result.success).toBe(true)
        expect(header).toMatchObject({ taxDeliveryTotal: '238.10', taxDeliveryCode: 'IVA_5' })
      })

      it('R3: solo cortesía al 19 % con domicilio 5.000 y default 19 %: no hay pedido cobrado que seguir → default (798,32 con IVA_19)', async () => {
        const { result, header } = await run({ lineTax: iva19, defaultTax: iva19, onlyFree: true })

        expect(result.success).toBe(true)
        expect(header).toMatchObject({ taxDeliveryTotal: '798.32', taxDeliveryCode: 'IVA_19' })
      })

      it('pedido al 19 % con default 19 %: igual que antes (798,32)', async () => {
        const { result, header } = await run({ lineTax: iva19, defaultTax: iva19 })

        expect(result.success).toBe(true)
        expect(header).toMatchObject({ taxDeliveryTotal: '798.32', taxDeliveryCode: 'IVA_19' })
      })
    })

    it('guard: la cabecera persistida sin taxDeliveryTotal se rechaza', async () => {
      const { result, rows } = await run({ echoDelivery: false })

      expect(result.success).toBe(false)
      expect(result.message).toMatch(/taxDeliveryTotal/)
      expect(rows).toBeUndefined()
    })
  })

  it('H4: línea gravada sin taxSummary del motor (< 16) rechaza la venta de forma definitiva, sin cabecera v1 vacía', async () => {
    const pricingModule = require('../sale-pricing') as typeof import('../sale-pricing')
    const real = pricingModule.calculateSalePricing
    const spy = jest.spyOn(pricingModule, 'calculateSalePricing').mockImplementation((rows, request) => {
      const out = real(rows, request)

      return { ...out, totals: { ...out.totals, taxSummary: undefined } } as never
    })

    try {
      const t = taxes(() => ({ code: 'IVA_19', kind: 'PERCENT', rate: 19, included: true, deductible: true }))
      const { useCase, isCommitted } = harness({ taxes: t })
      const result = await useCase.execute(command([line('prod-a', 1)], 10000), actor)

      expect(result.success).toBe(false)
      expect(result.message).toMatch(/taxSummary/)
      expect(isCommitted()).toBe(false)
      expect(t.recordLineTaxes).not.toHaveBeenCalled()
      expect(t.recordSaleTaxLines).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })
})

describe('parseMaxDiscountPercent (D-12)', () => {
  const { parseMaxDiscountPercent } = jest.requireActual('../sale-pricing-policy') as typeof import('../sale-pricing-policy')

  it('ausente o inválido → 10; trunca a 2 decimales sin ruido binario', () => {
    expect([undefined, null, '', 'x', -1, 101, Number.NaN].map(parseMaxDiscountPercent)).toEqual([10, 10, 10, 10, 10, 10, 10])
    expect([0, 15, '12.5', 0.29, 12.345].map(parseMaxDiscountPercent)).toEqual([0, 15, 12.5, 0.29, 12.34])
  })
})

describe('RegisterSaleUseCase · licencia (venta nueva bloqueada; orden abierta solo dentro de la gracia)', () => {
  const blocked = 'Tu suscripción venció'
  const OPENED = '2027-03-01T10:00:00.000Z'
  const settle = async () => ({ version: 2 })
  /** Verdict of a blocked store; `withinGrace` decides orders opened before the cutoff. */
  const gate = (withinGrace = true) => ({ newSale: blocked, settleOrder: jest.fn((_openedAt: Date) => withinGrace ? null : blocked) })

  it('rechaza una venta nueva con LICENSE_REQUIRED sin abrir la transacción', async () => {
    const { useCase, calls } = harness({ license: gate() })
    const result = await useCase.execute(command([line('prod-a', 1)], 10000), actor)

    expect(result).toMatchObject({ success: false, message: blocked })
    expect(result.errors).toEqual([expect.objectContaining({ type: 'LICENSE_REQUIRED', path: ['license'] })])
    expect(calls).not.toContain('tx:begin')
  })

  it('cobra una cuenta de mesa abierta dentro de la gracia, medida desde su apertura', async () => {
    const license = gate(true)
    const consume = jest.fn(async () => ({ openedAt: OPENED }))
    const { useCase } = harness({ license, tableSessions: { consume, settle } })
    const result = await useCase.execute(command([line('prod-a', 1)], 10000, { tableId: 'table-1', tableSessionId: 'session-1' }), actor)

    expect(result.success).toBe(true)
    expect(consume).toHaveBeenCalledWith({ sessionId: 'session-1', tableId: 'table-1' }, 'tx')
    expect(license.settleOrder).toHaveBeenCalledWith(new Date(OPENED))
  })

  it('fuera de la gracia (o sin fecha de apertura) la cuenta de mesa no se cobra y todo se revierte', async () => {
    for (const [license, opened] of [[gate(false), { openedAt: OPENED }], [gate(true), undefined]] as const) {
      const { useCase, isCommitted } = harness({ license, tableSessions: { consume: async () => opened, settle } })
      const result = await useCase.execute(command([line('prod-a', 1)], 10000, { tableId: 'table-1', tableSessionId: 'session-1' }), actor)

      expect(result.errors).toEqual([expect.objectContaining({ type: 'LICENSE_REQUIRED' })])
      expect(isCommitted()).toBe(false)
    }
  })

  it('una cuenta de mesa inexistente o cerrada no evade el bloqueo: la venta no se registra', async () => {
    const consume = jest.fn(async () => { throw Object.assign(new Error('La cuenta ya fue cerrada'), { name: 'TableSessionError', code: 'TABLE_SESSION_CLOSED' }) })
    const { useCase, isCommitted } = harness({ license: gate(), tableSessions: { consume, settle } })
    const result = await useCase.execute(command([line('prod-a', 1)], 10000, { tableId: 'table-1', tableSessionId: 'forged' }), actor)

    expect(result.success).toBe(false)
    expect(isCommitted()).toBe(false)
  })

  it('pedido en espera: dentro de la gracia se cobra; fuera, no', async () => {
    const complete = jest.fn(async () => ({ discountSavedBy: null, openedAt: OPENED }))
    const inside = gate(true)
    const ok = await harness({ license: inside, pendingSales: { complete } }).useCase.execute(command([line('prod-a', 1)], 10000, { pendingSaleId: 'pending-1' } as never), actor)

    expect(ok.success).toBe(true)
    expect(inside.settleOrder).toHaveBeenCalledWith(new Date(OPENED))
    const late = harness({ license: gate(false), pendingSales: { complete } })
    const denied = await late.useCase.execute(command([line('prod-a', 1)], 10000, { pendingSaleId: 'pending-1' } as never), actor)

    expect(denied.errors).toEqual([expect.objectContaining({ type: 'LICENSE_REQUIRED' })])
    expect(late.isCommitted()).toBe(false)
  })

  it('un pedido en espera inexistente no evade el bloqueo: la venta no se registra', async () => {
    const complete = jest.fn(async () => { throw Object.assign(new Error('La orden en espera no existe'), { name: 'PendingSaleError', code: 'NOT_FOUND' }) })
    const { useCase, isCommitted } = harness({ license: gate(), pendingSales: { complete } })
    const result = await useCase.execute(command([line('prod-a', 1)], 10000, { pendingSaleId: 'forged' } as never), actor)

    expect(result.success).toBe(false)
    expect(isCommitted()).toBe(false)
  })

  it('sin cableado de pedidos en espera, el id no exime del bloqueo', async () => {
    const { useCase, calls } = harness({ license: gate() })
    const result = await useCase.execute(command([line('prod-a', 1)], 10000, { pendingSaleId: 'pending-1' } as never), actor)

    expect(result.errors).toEqual([expect.objectContaining({ type: 'LICENSE_REQUIRED' })])
    expect(calls).not.toContain('tx:begin')
  })
})
