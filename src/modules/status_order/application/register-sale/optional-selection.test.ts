import { resolveSelectionRules } from '@modules/product_optional_extra/domain/entities/product-optional-extra.entity'

import { findOptionalSelectionError, OptionalRule } from './optional-selection'

const salsas: OptionalRule = { opExPid: 'op-1', code: 'SAL', name: 'Salsas', min: 1, max: 2 }
const group = (checks: boolean[]) => ({
  opExPid: 'op-1',
  code: 'SAL',
  ExtProductFoodsSubOptionalAll: checks.map(check => ({ check }))
})

describe('resolveSelectionRules', () => {
  it('infiere el mínimo desde required en datos previos', () => {
    expect(resolveSelectionRules({ numbersOptionalOnly: 3, required: 1 })).toEqual({ min: 1, max: 3, required: 1 })
    expect(resolveSelectionRules({ numbersOptionalOnly: 3, required: 0 })).toEqual({ min: 0, max: 3, required: 0 })
  })

  it('dato antiguo: required=1 con mínimo 0 equivale a mínimo 1', () => {
    expect(resolveSelectionRules({ numbersOptionalOnly: 5, numbersOptionalMin: 0, required: 1 })).toEqual({ min: 1, max: 5, required: 1 })
  })

  it('deriva required del mínimo', () => {
    expect(resolveSelectionRules({ numbersOptionalOnly: 3, numbersOptionalMin: 2, required: 0 }).required).toBe(1)
  })

  it('rechaza combinaciones sin sentido', () => {
    expect(() => resolveSelectionRules({ numbersOptionalOnly: 1, numbersOptionalMin: 2 })).toThrow('mínimo')
    expect(() => resolveSelectionRules({ numbersOptionalOnly: 0 })).toThrow('máximo')
  })
})

describe('findOptionalSelectionError', () => {
  it('acepta selecciones dentro del rango', () => {
    expect(findOptionalSelectionError([salsas], [group([true])])).toBeNull()
    expect(findOptionalSelectionError([salsas], [group([true, true])])).toBeNull()
  })

  it('POS: el mínimo no bloquea la venta (flexible)', () => {
    expect(findOptionalSelectionError([salsas], [])).toBeNull()
  })

  it('con enforceMinimum exige el mínimo aunque el grupo no venga', () => {
    expect(findOptionalSelectionError([salsas], [], { enforceMinimum: true })).toContain('al menos 1')
  })

  it('rechaza superar el máximo', () => {
    expect(findOptionalSelectionError([salsas], [group([true, true, true])])).toContain('máximo 2')
  })

  it('listas opcionales no bloquean sin selección', () => {
    expect(findOptionalSelectionError([{ ...salsas, min: 0 }], undefined)).toBeNull()
  })
})
