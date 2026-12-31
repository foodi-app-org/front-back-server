import {
 activityFromCiiu, defaultItemType, isItemType
} from './activity-from-ciiu'

describe('activityFromCiiu', () => {
  it('división 56 → RESTAURANT_INC', () => {
    expect(activityFromCiiu('5611')).toBe('RESTAURANT_INC')
    expect(activityFromCiiu('5630')).toBe('RESTAURANT_INC')
  })

  it('cualquier otro CIIU → RETAIL_IVA', () => {
    expect(activityFromCiiu('1082')).toBe('RETAIL_IVA')
    expect(activityFromCiiu('4711')).toBe('RETAIL_IVA')
    expect(activityFromCiiu('0561')).toBe('RETAIL_IVA')
  })

  it('sin CIIU o malformado → null', () => {
    expect(activityFromCiiu(null)).toBeNull()
    expect(activityFromCiiu(undefined)).toBeNull()
    expect(activityFromCiiu('')).toBeNull()
    expect(activityFromCiiu('56')).toBeNull()
  })
})

describe('R5.07 defaultItemType', () => {
  it('restaurante (CIIU 56) → SERVICIO; otra actividad o sin actividad → BIEN', () => {
    expect(defaultItemType(activityFromCiiu('5611'))).toBe('SERVICIO')
    expect(defaultItemType(activityFromCiiu('4711'))).toBe('BIEN')
    expect(defaultItemType(null)).toBe('BIEN')
    expect(isItemType('SERVICIO')).toBe(true)
    expect(isItemType('service')).toBe(false)
  })
})
