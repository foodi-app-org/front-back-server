import { computeLineTax } from 'exact-cart-totals'

import { ResolvedLineTax } from './resolve-line-tax'

/**
 * Vista previa base/impuesto de UN precio unitario (ProPrice), para el formulario de producto.
 * Delega en `computeLineTax` de exact-cart-totals (la misma regla con la que se cobra y se
 * persiste la venta): centavos exactos, half-up a 2 decimales. Solo informativa.
 * PER_UNIT incluido con valor > precio lanza (el motor no admite base negativa).
 */
export interface TaxPreview {
  base: number
  tax: number
}

export const computeTaxPreview = (price: number, tax: ResolvedLineTax): TaxPreview => {
  if (!Number.isFinite(price)) throw new RangeError(`Monto inválido: ${price}`)
  // El motor exige como máximo 2 decimales: el precio de catálogo ya los cumple; se normaliza el float.
  const { base, amount } = computeLineTax(price.toFixed(2), {
    code: tax.code, kind: tax.kind, rate: tax.rate, amountPerUnit: tax.amountPerUnit ?? null, included: tax.included
  }, 1)

  return { base, tax: amount }
}
