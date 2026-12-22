import { planInventoryEntry } from './inventory-entry'

const costed = { qtyOnHand: 3, valueMinor: 100n }
const uncosted = { qtyOnHand: 4, valueMinor: null }
const empty = { qtyOnHand: 0, valueMinor: 0n }
const code = (expected: string) => expect.objectContaining({ code: expected })

describe('planInventoryEntry', () => {
  it('sobrante: entra al promedio prorrateado, sin arrastrar el redondeo del costo unitario', () => {
    expect(planInventoryEntry('COUNT', 3, null, costed)).toEqual({ unitCostMinor: 33n, valueMinor: 100n, existingValueMinor: 0n })
    // El costo que envíe un cliente no reemplaza el promedio en un sobrante.
    expect(planInventoryEntry('COUNT', 3, 999n, costed).valueMinor).toBe(100n)
  })

  it('preparación: usa el costo indicado o, sin él, el promedio', () => {
    expect(planInventoryEntry('PRODUCTION', 2, 50n, costed)).toEqual({ unitCostMinor: 50n, valueMinor: 100n, existingValueMinor: 0n })
    expect(planInventoryEntry('PRODUCTION', 3, null, costed).valueMinor).toBe(100n)
  })

  it('sin costo conocido y sin indicarlo, las unidades entran sin costo', () => {
    for (const layer of [uncosted, empty]) {
      expect(planInventoryEntry('PRODUCTION', 20, null, layer)).toEqual({ unitCostMinor: null, valueMinor: null, existingValueMinor: 0n })
      expect(planInventoryEntry('COUNT', 1, null, layer).valueMinor).toBeNull()
    }
  })

  it('un costo nuevo no se mezcla con unidades que no lo tienen', () => {
    expect(() => planInventoryEntry('PRODUCTION', 1, 50n, uncosted)).toThrow(code('INVENTORY_ENTRY_OPENING_REQUIRED'))
    expect(planInventoryEntry('PRODUCTION', 2, 50n, empty).valueMinor).toBe(100n)
  })

  it('inventario inicial: exige costo, valora también lo que ya había y no aplica si ya hay costo', () => {
    expect(planInventoryEntry('OPENING', 6, 10n, uncosted)).toEqual({ unitCostMinor: 10n, valueMinor: 60n, existingValueMinor: 40n })
    expect(() => planInventoryEntry('OPENING', 6, null, uncosted)).toThrow(code('INVENTORY_ENTRY_COST_REQUIRED'))
    expect(() => planInventoryEntry('OPENING', 6, 0n, uncosted)).toThrow(code('INVENTORY_ENTRY_COST_REQUIRED'))
    expect(() => planInventoryEntry('OPENING', 6, 10n, costed)).toThrow(code('INVENTORY_ENTRY_ALREADY_COSTED'))
  })
})
