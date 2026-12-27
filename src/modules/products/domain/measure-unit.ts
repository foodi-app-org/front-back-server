/**
 * En qué se mide cada unidad del producto (1 de inventario = 1 kilogramo, 1 libra…). Solo describe: el precio, las
 * cantidades y las existencias siguen siendo los mismos números enteros. Opcional: null = sin indicar.
 */
export const MEASURE_UNITS = [
  'UNIT', 'GRAM', 'KILOGRAM', 'POUND', 'OUNCE', 'ARROBA', 'TON', 'MILLILITER', 'LITER', 'GALLON', 'CENTIMETER', 'METER', 'PAIR', 'DOZEN', 'PACK', 'BOX'
] as const
export type MeasureUnit = typeof MEASURE_UNITS[number]
