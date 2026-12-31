import {
 lostChoices, type LotAllocation, lotGroupOf, lotOriginOf, matchesOrigin, type OriginDemand, type OriginLot, parseStockOrigin, planLotExit, planLotReturn, planSaleExit, settleAllocations
} from './inventory-lots'

const lot = (id: string, qtyOnHand: number, blockedQty = 0) => ({ id, qtyOnHand, blockedQty })

describe('Lotes de procedencia — reglas', () => {
  it('sale por orden de entrada y reparte entre lotes', () => {
    expect(planLotExit([lot('a', 10), lot('b', 5)], 12)).toEqual({ takes: [{ lotId: 'a', qty: 10, blocked: 0 }, { lotId: 'b', qty: 2, blocked: 0 }], missing: 0 })
  })
  it('el lote elegido va primero', () => {
    expect(planLotExit([lot('a', 10), lot('b', 5)], 3, { preferred: ['b'] }).takes).toEqual([{ lotId: 'b', qty: 3, blocked: 0 }])
  })
  it('lo apartado solo sale cuando no queda nada más', () => {
    expect(planLotExit([lot('a', 4, 4), lot('b', 5)], 5).takes).toEqual([{ lotId: 'b', qty: 5, blocked: 0 }])
    expect(planLotExit([lot('a', 4, 4), lot('b', 5)], 6).takes).toEqual([{ lotId: 'b', qty: 5, blocked: 0 }, { lotId: 'a', qty: 1, blocked: 1 }])
  })
  it('una merma del lote empieza por lo apartado; una venta del lote, no', () => {
    expect(planLotExit([lot('a', 4, 2)], 2, { preferred: ['a'] }).takes).toEqual([{ lotId: 'a', qty: 2, blocked: 2 }])
    expect(planLotExit([lot('a', 4, 2)], 2, { preferred: ['a'], fromBlocked: false }).takes).toEqual([{ lotId: 'a', qty: 2, blocked: 0 }])
  })
  it('informa lo que ningún lote cubre', () => { expect(planLotExit([lot('a', 1)], 3)).toMatchObject({ missing: 2 }) })
  it('devuelve primero a lo último que salió y no adivina el resto', () => {
    expect(planLotReturn([{ lotId: 'a', qty: 10 }, { lotId: 'b', qty: 2 }], 3)).toEqual({ gives: [{ lotId: 'b', qty: 2 }, { lotId: 'a', qty: 1 }], unknown: 0 })
    expect(planLotReturn([{ lotId: 'a', qty: 1 }], 3)).toEqual({ gives: [{ lotId: 'a', qty: 1 }], unknown: 2 })
  })
  it('la reserva se asigna por orden de entrada y no se mueve si aún cabe', () => {
    expect(settleAllocations([lot('a', 3), lot('b', 5)], [{ id: 'r', outstanding: 4, allocations: [] }]).get('r')).toEqual([{ lotId: 'a', qty: 3, pinned: false }, { lotId: 'b', qty: 1, pinned: false }])
    expect(settleAllocations([lot('a', 3), lot('b', 5)], [{ id: 'r', outstanding: 2, allocations: [{ lotId: 'b', qty: 2, pinned: false }] }]).get('r')).toEqual([{ lotId: 'b', qty: 2, pinned: false }])
  })
  it('una elección desplaza la asignación automática de otra cuenta, que pasa a otro lote', () => {
    const next = settleAllocations([lot('a', 3), lot('b', 5)], [
      { id: 'auto', outstanding: 3, allocations: [{ lotId: 'a', qty: 3, pinned: false }] }, { id: 'elige', outstanding: 2, allocations: [{ lotId: 'a', qty: 2, pinned: true }] }])

    expect(next.get('elige')).toEqual([{ lotId: 'a', qty: 2, pinned: true }])
    expect(next.get('auto')).toEqual([{ lotId: 'a', qty: 1, pinned: false }, { lotId: 'b', qty: 2, pinned: false }])
  })
  it('lo vencido no se asigna de nuevo, pero la cuenta que ya lo tenía lo conserva', () => {
    const old = { ...lot('a', 3), expired: true }

    expect(settleAllocations([old, lot('b', 1)], [{ id: 'r', outstanding: 2, allocations: [{ lotId: 'a', qty: 1, pinned: false }] }]).get('r')).toEqual([{ lotId: 'a', qty: 1, pinned: false }, { lotId: 'b', qty: 1, pinned: false }])
  })
  // Contraejemplo de TLA-ts: la merma del lote elegido salía de otro si sus unidades estaban elegidas por una cuenta.
  it('la merma de un lote sale de ese lote aunque una cuenta lo haya elegido', () => {
    expect(planLotExit([{ ...lot('a', 1), reservedQty: 1, pinnedQty: 1 }, lot('b', 5)], 1, { preferred: ['a'] })).toEqual({ takes: [{ lotId: 'a', qty: 1, blocked: 0 }], missing: 0 })
  })
  it('una venta sin elegir no toca lo asignado a otra cuenta', () => {
    expect(planLotExit([{ ...lot('a', 3), reservedQty: 3 }, lot('b', 5)], 2, { fromBlocked: false }).takes).toEqual([{ lotId: 'b', qty: 2, blocked: 0 }])
    expect(planLotExit([lot('a', 3), lot('b', 5)], 2, { fromBlocked: false, own: new Map([['b', 2]]) }).takes).toEqual([{ lotId: 'b', qty: 2, blocked: 0 }])
  })
  it('lo que la cuenta tenía asignado no autoriza a tomar el lote que otra línea eligió', () => {
    const lots: OriginLot[] = [{ ...lot('a', 1), origin: 'PRODUCTION', thirdPartyId: null }, { ...lot('b', 5), origin: 'PURCHASE', thirdPartyId: 's' }]
    const own = new Map([['a', 1], ['b', 1]])

    expect(planSaleExit(lots, 1, { pending: [{ quantity: 1, stockOrigin: 'LOT:a' }], own }).takes).toEqual([{ lotId: 'b', qty: 1, blocked: 0 }])
    expect(planSaleExit(lots, 1, { own }).takes).toEqual([{ lotId: 'a', qty: 1, blocked: 0 }])
  })
  it('lo perdido por una merma cubre la misma elección, hasta esa cantidad; lo automático no cubre ninguna', () => {
    const lots: OriginLot[] = [{ ...lot('a', 1), origin: 'PRODUCTION', thirdPartyId: null }, { ...lot('b', 5), origin: 'PURCHASE', thirdPartyId: 's' }]
    const own = new Map([['a', 1], ['b', 2]])
    const lost = lostChoices([{ quantity: 3, stockOrigin: 'LOT:a' }], lots, new Map([['a', 1]]))

    expect(lost).toEqual(new Map([['LOT:a', 2]]))
    expect(planSaleExit(lots, 3, { stockOrigin: 'LOT:a', own, lost })).toMatchObject({ covered: true, movedQty: 2, takes: [{ lotId: 'a', qty: 1 }, { lotId: 'b', qty: 2 }] })
    expect(planSaleExit(lots, 4, { stockOrigin: 'LOT:a', own, lost }).covered).toBe(false)
    expect(planSaleExit(lots, 3, { stockOrigin: 'GROUP:OWN', own, lost }).covered).toBe(false)
    expect(lostChoices([{ quantity: 3, stockOrigin: null }], lots, new Map())).toEqual(new Map())
    expect(planSaleExit(lots, 3, { stockOrigin: 'LOT:a', own }).covered).toBe(false)
  })
  it('una venta no toma lo apartado aunque no quede nada más; una merma, sí', () => {
    expect(planLotExit([lot('a', 1), lot('b', 5, 5)], 3, { fromBlocked: false })).toEqual({ takes: [{ lotId: 'a', qty: 1, blocked: 0 }], missing: 2 })
    expect(planLotExit([lot('a', 1), lot('b', 5, 5)], 3)).toMatchObject({ takes: [{ lotId: 'a', qty: 1 }, { lotId: 'b', qty: 2, blocked: 2 }], missing: 0 })
    const own = new Map([['b', 1]])
    const old: OriginLot[] = [{ ...lot('a', 0), origin: 'PRODUCTION', thirdPartyId: null }, { ...lot('b', 5, 4), origin: 'PURCHASE', thirdPartyId: 's', expired: true }]

    expect(planSaleExit(old, 3, { own })).toMatchObject({ takes: [{ lotId: 'b', qty: 1, blocked: 0 }], missing: 2 })
  })
  it('un pedido completo se cobra con sus unidades en cualquier orden de líneas, con el mismo resultado', () => {
    // Pedidos, mermas y vencimientos al azar (semilla fija): 1–3 líneas contra otra cuenta con elecciones propias.
    let seed = 20261222
    const random = (max: number): number => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff

 return (seed >>> 8) % max }
    const orders = <T>(items: T[]): T[][] => items.length < 2 ? [items] : items.flatMap((item, index) => orders([...items.slice(0, index), ...items.slice(index + 1)]).map(rest => [item, ...rest]))
    const choices = [null, 'LOT:a', 'LOT:b', 'LOT:c', 'LOT:d', 'SUPPLIER:s', 'GROUP:OWN', 'GROUP:SUPPLIER', 'GROUP:OTHER']
    const [seen, moved] = [new Set<number>(), new Set<number>()]

    for (let round = 0; round < 20000; round++) {
      let lots: OriginLot[] = [['a', 'PRODUCTION', null], ['b', 'PURCHASE', 's'], ['c', 'COUNT', null], ['d', 'PURCHASE', 's']].map(([id, origin, thirdPartyId]) => ({ ...lot(String(id), random(5)), origin: origin as OriginLot['origin'], thirdPartyId }))
      const live: Array<{ id: string, outstanding: number, choice: string | null, allocations: LotAllocation[] }> = []
      const held = (id: string, pinned: boolean, mine?: boolean): number => live.filter(item => mine === undefined || item.id.startsWith('x') === mine).flatMap(item => item.allocations)
        .filter(item => item.lotId === id && (item.pinned || !pinned)).reduce((sum, item) => sum + item.qty, 0)
      const settle = (): void => { const next = settleAllocations(lots, live)

 for (const item of live) item.allocations = next.get(item.id)! }

      for (const id of ['other', ...['x1', 'x2', 'x3'].slice(0, 1 + random(3))]) {
        const [quantity, choice] = [1 + random(3), choices[random(choices.length)]]
        const total = lots.reduce((sum, item) => sum + item.qtyOnHand, 0) - live.reduce((sum, item) => sum + item.outstanding, 0)
        const own: LotAllocation[] = []
        let left = quantity

        if (choice !== null) for (const item of lots) if (matchesOrigin(item, choice)) { const qty = Math.min(left, item.qtyOnHand - held(item.id, true))

 if (qty > 0) { own.push({ lotId: item.id, qty, pinned: true }); left -= qty } }
        if (total < quantity || (choice !== null && left > 0)) continue
        live.push({ id, outstanding: quantity, choice, allocations: own })
        settle()
      }
      const lines = live.filter(item => item.id !== 'other').map(item => ({ quantity: item.outstanding, stockOrigin: item.choice }))

      if (lines.length === 0) continue
      const wasted = lots[random(4)]
      const qty = Math.min(wasted.qtyOnHand, random(5))

      lots = lots.map(item => item === wasted ? { ...item, qtyOnHand: item.qtyOnHand - qty } : item)
      settle()
      const expired = random(8)

      lots = lots.map((item, index) => index === expired ? { ...item, expired: true, blockedQty: item.qtyOnHand - held(item.id, false) } : item)
      const mine = live.filter(item => item.id !== 'other')

      if (mine.some(item => item.allocations.reduce((sum, own) => sum + own.qty, 0) < item.outstanding)) continue
      const own = new Map(lots.map(item => [item.id, held(item.id, false, true)]))
      const lost = lostChoices(lines, lots, new Map(lots.map(item => [item.id, held(item.id, true, true)])))
      const results = new Set(orders(lines).map(cart => {
        let [current, ownLeft, lostLeft] = [lots.map(item => ({ ...item, reservedQty: held(item.id, false, false), pinnedQty: held(item.id, true, false) })), new Map(own), new Map(lost)]

        for (const [index, line] of cart.entries()) {
          const plan = planSaleExit(current, line.quantity, { stockOrigin: line.stockOrigin, pending: cart.slice(index + 1), own: ownLeft, lost: lostLeft })

          if (!plan.covered || plan.missing > 0) throw new Error(JSON.stringify({ round, lots, cart, index, own: [...own], lost: [...lost] }))
          current = current.map(item => ({ ...item, qtyOnHand: item.qtyOnHand - (plan.takes.find(take => take.lotId === item.id)?.qty ?? 0) }))
          for (const [id, used] of plan.ownUsed) ownLeft.set(id, ownLeft.get(id)! - used)
          if (line.stockOrigin !== null) lostLeft.set(line.stockOrigin, (lostLeft.get(line.stockOrigin) ?? 0) - plan.movedQty)
          if (plan.movedQty > 0) moved.add(round)
        }
        // Lo apartado y lo que otra cuenta eligió siguen en su lote.
        for (const item of current) expect(item.qtyOnHand).toBeGreaterThanOrEqual(item.blockedQty + item.pinnedQty)

        return current.map(item => item.qtyOnHand).join()
      }))

      if (results.size !== 1) throw new Error(JSON.stringify({ round, lots, lines, results: [...results] }))
      if (lines.length > 1) seen.add(round)
    }
    expect(seen.size).toBeGreaterThan(5000)
    expect(moved.size).toBeGreaterThan(500)
  })
  it('de un lote vencido solo sale lo que la cuenta ya tenía', () => {
    const lots: OriginLot[] = [{ ...lot('a', 5), reservedQty: 1, origin: 'PURCHASE', thirdPartyId: 's', expired: true }, { ...lot('b', 5), origin: 'PURCHASE', thirdPartyId: 's' }]
    const own = new Map([['a', 2]])

    expect(planSaleExit(lots, 2, { stockOrigin: 'LOT:a', own })).toMatchObject({ covered: true, takes: [{ lotId: 'a', qty: 2 }] })
    expect(planSaleExit(lots, 3, { stockOrigin: 'LOT:a', own })).toMatchObject({ covered: false, chosenQty: 2 })
    expect(planSaleExit(lots, 1, { stockOrigin: 'LOT:a' })).toMatchObject({ covered: false, chosenQty: 0 })
    expect(planSaleExit(lots, 4, { own }).takes).toEqual([{ lotId: 'a', qty: 2, blocked: 0 }, { lotId: 'b', qty: 2, blocked: 0 }])
  })
  it('el origen que no es texto se rechaza; vacío o ausente es orden de entrada', () => {
    for (const value of [null, undefined, '', '  ']) expect(parseStockOrigin(value)).toBeNull()
    for (const value of [0, 5, false, true, {}, ['LOT:a']]) expect(() => parseStockOrigin(value)).toThrow('El origen elegido no es válido')
    expect(parseStockOrigin(' LOT:a ')).toBe('LOT:a')
  })
  it('si las elecciones de una venta caben juntas, caben en cualquier orden de líneas', () => {
    const base: OriginLot[] = [
      { id: 'a', origin: 'PRODUCTION', thirdPartyId: null, qtyOnHand: 0, blockedQty: 0 }, { id: 'b', origin: 'PURCHASE', thirdPartyId: 's', qtyOnHand: 0, blockedQty: 0 },
      { id: 'c', origin: 'PURCHASE', thirdPartyId: 's', qtyOnHand: 0, blockedQty: 0 }, { id: 'd', origin: 'PURCHASE', thirdPartyId: 'z', qtyOnHand: 0, blockedQty: 0 }
    ]
    const origins = [null, 'LOT:a', 'LOT:b', 'LOT:c', 'SUPPLIER:s', 'GROUP:SUPPLIER', 'GROUP:OWN']
    const fits = (lots: OriginLot[], lines: OriginDemand[]): boolean => {
      const [line, ...rest] = lines

      return !line || lots.some(lot => lot.qtyOnHand > 0 && (line.stockOrigin === null || matchesOrigin(lot, line.stockOrigin)) && fits(lots.map(item => item === lot ? { ...item, qtyOnHand: item.qtyOnHand - 1 } : item), rest))
    }
    let feasible = 0

    for (let code = 0; code < 81; code++) {
      const start = base.map((lot, index) => ({ ...lot, qtyOnHand: Math.floor(code / 3 ** index) % 3 }))

      for (const x of origins) for (const y of origins) for (const z of origins) {
        const lines = [x, y, z].map(stockOrigin => ({ quantity: 1, stockOrigin }))

        if (!fits(start, lines)) continue
        feasible++
        let lots = start

        lines.forEach((line, index) => {
          const plan = planSaleExit(lots, 1, { stockOrigin: line.stockOrigin, pending: lines.slice(index + 1) })

          if (!plan.covered || plan.missing > 0) throw new Error(JSON.stringify({ start, lines, index }))
          const taken = lots.find(lot => lot.id === plan.takes[0].lotId)!

          if (line.stockOrigin !== null && !matchesOrigin(taken, line.stockOrigin)) throw new Error(JSON.stringify({ start, lines, index, taken }))
          lots = lots.map(lot => lot === taken ? { ...lot, qtyOnHand: lot.qtyOnHand - 1 } : lot)
        })
      }
    }
    expect(feasible).toBeGreaterThan(5000)
  })
  it('clasifica el origen por su documento; sin documento no inventa', () => {
    expect(lotOriginOf('GOODS_RECEIPT', {})).toBe('PURCHASE')
    expect(lotOriginOf('INVENTORY_ENTRY', { origin: 'PRODUCTION' })).toBe('PRODUCTION')
    expect(lotOriginOf(null, { initial: true })).toBe('OPENING')
    expect(lotOriginOf('REFUND', {})).toBe('RETURN')
    expect(lotOriginOf(null, {})).toBe('LEGACY')
    expect(lotGroupOf('LEGACY')).toBe('OTHER')
  })
})
