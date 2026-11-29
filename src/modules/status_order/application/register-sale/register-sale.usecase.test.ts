import { InsufficientStockError } from '@modules/stock/domain/errors/errors'

import type { RegisterSaleCommand, RegisterSaleDeps } from './register-sale.ports'
import { RegisterSaleUseCase } from './register-sale.usecase'

/**
 * RegisterSaleUseCase without GraphQL or a database: in-memory ports that
 * record every call, so the order of locks, writes and events is visible.
 */
const PRICES: Record<string, number> = { 'prod-a': 10000, 'prod-b': 2500 }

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
      create: async sale => { calls.push('order:create'); return { success: true, data: { ...sale, stPId: 'sale-1', id: 'client-1' } } }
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
    publishSale: jest.fn(async () => { calls.push('publish') }),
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
    expect(isCommitted()).toBe(false)
    expect(deps.publishSale).not.toHaveBeenCalled()
  })

  it('una línea gratis se registra a precio cero', async () => {
    const { useCase, lines } = harness()
    const result = await useCase.execute(command([line('prod-a', 1), line('prod-b', 1, { free: true })], 10000), actor)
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
    expect(result).toMatchObject({ success: false, message: 'Insufficient stock' })
    expect(result.errors?.[0]).toMatchObject({ type: 'stock.insufficient', context: { value: 5, limit: 2 } })
    expect(isCommitted()).toBe(false)
    expect(deps.publishSale).not.toHaveBeenCalled()
  })

  it('publica el evento una sola vez y solo después del commit', async () => {
    const { useCase, calls, deps } = harness()
    await useCase.execute(command([line('prod-a', 1)], 10000), actor)
    expect(deps.publishSale).toHaveBeenCalledTimes(1)
    expect(deps.publishSale).toHaveBeenCalledWith({ id: 'client-1', idStore: 'store-1', pCodeRef: 'SALE-1' })
    expect(calls.indexOf('publish')).toBeGreaterThan(calls.indexOf('tx:commit'))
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
