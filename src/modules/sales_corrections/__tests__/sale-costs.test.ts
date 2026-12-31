import { LatestOnly } from '../application/latest-only'
import {
 countExplains, nextReference, normalizeDraft
} from '../domain/sale-correction'
import {
 type CostRow, netCost, recipeProblem, returnedCosts
} from '../domain/sale-costs'

const row = (over: Partial<CostRow>): CostRow => ({ unitType: 'PRODUCT', unitId: 'pan', sourceUnitId: null, kind: 'SALE', qty: 1, costMinor: 100n, ...over })

describe('costos de una venta', () => {
  it('neto: vendido menos devuelto; desconocido si falta uno', () => {
    expect(netCost([row({ costMinor: 300n }), row({ kind: 'RETURN' })])).toBe(200n); expect(netCost([row({ costMinor: null })])).toBeNull(); expect(netCost([])).toBe(0n)
  })
  it('lo que volvió sale al mismo costo; lo que no volvió se queda en la original, conocido o no', () => {
    const costs = returnedCosts([row({ qty: 2, costMinor: 200n }), row({ kind: 'RETURN' }), row({ unitId: 'corte', costMinor: null }), row({ unitId: 'raro' }), row({ unitId: 'raro', kind: 'RETURN', costMinor: null })])

    expect(costs.get('PRODUCT:pan')).toEqual({ qty: 1, costMinor: 100n }); expect(costs.get('PRODUCT:corte')).toEqual({ qty: 1, costMinor: 0n, keptByOriginal: true }); expect(costs.has('PRODUCT:raro')).toBe(false)
  })
})

describe('receta de hoy frente a la vendida', () => {
  const dish = (qty: number) => ({ unitId: 'arroz', qty, dish: 'bandeja', name: 'Bandeja' })
  const loose = { unitId: 'arroz', qty: 1, dish: null, name: 'Arroz' }
  const sold = [row({ unitId: 'arroz', sourceUnitId: 'bandeja', qty: 3 }), row({ unitId: 'arroz', qty: 1 })]

  it('igual: el insumo suelto y el del plato se suman', () => { expect(recipeProblem(sold, [dish(3), loose])).toBeNull() })
  it('cambió la cantidad, dejó de tener receta o la estrenó después', () => {
    expect(recipeProblem(sold, [dish(4), loose])).toMatch(/cambió después/); expect(recipeProblem(sold, [{ unitId: 'bandeja', qty: 1, dish: null, name: 'Bandeja' }, loose])).toMatch(/tenía receta/); expect(recipeProblem([], [dish(3)])).toMatch(/No quedó registro/)
  })
  it('un servicio vendido antes del registro de costos no es un cambio de receta', () => { expect(recipeProblem([], [{ unitId: 'corte', qty: 1, dish: null, name: 'Corte' }])).toBeNull() })
})

describe('LatestOnly', () => {
  it('uno a la vez y, en espera, solo el último; otra llave no espera; un fallo no traba la fila', async () => {
    const queue = new LatestOnly(() => new Error('reemplazada')); const log: string[] = []; let free = (): void => undefined
    const first = queue.run('a', async () => { log.push('1'); await new Promise<void>(resolve => { free = resolve }); throw new Error('falló') }).catch((e: Error) => e.message)
    const second = queue.run('a', async () => { log.push('2') }).catch((e: Error) => e.message)
    const third = queue.run('a', async () => { log.push('3')

 return 'ok' })

    await queue.run('b', async () => { log.push('b') }); expect(await second).toBe('reemplazada'); expect(log).toEqual(['1', 'b']); free()
    expect(await first).toBe('falló'); expect(await third).toBe('ok'); expect(log).toEqual(['1', 'b', '3']); expect(await queue.run('a', async () => 'libre')).toBe('libre')
  })
})

describe('reglas de la corrección', () => {
  it('lo explicado queda siempre entre cero y la diferencia del conteo', () => {
    const can = (varianceMinor: bigint, explainedMinor: bigint, delta: bigint) => countExplains({ varianceMinor, explainedMinor }, delta)

    expect([can(-100n, 0n, -100n), can(-100n, -60n, -60n), can(-100n, -100n, 100n), can(-100n, 0n, 1n), can(100n, 0n, 100n), can(100n, 100n, -100n), can(100n, 0n, -1n), can(0n, 0n, 1n)]).toEqual([true, false, true, false, true, true, false, false])
  })
  it('referencias de versión y de pago', () => {
    expect([nextReference('T-1'), nextReference('T-1-V2'), nextReference('T-1-V9')]).toEqual(['T-1-V2', 'T-1-V3', 'T-1-V10'])
    const proof = (externalReference: string) => normalizeDraft({ kind: 'PAYMENT', methodId: 'm', externalReference }).externalReference

    expect(proof(' NQ-88/41 #2 ')).toBe('NQ-88/41 #2'); expect(proof(' ')).toBeNull(); for (const bad of ['a\nb', 'ok) listo', '«x»', 'x'.repeat(61), 'a\u202eb']) expect(() => proof(bad)).toThrow()
  })
})
