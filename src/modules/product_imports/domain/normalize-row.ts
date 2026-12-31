import { normalizeSku } from '@modules/products/domain/services/sku.service'
import type { SupplyType } from '@modules/products/domain/supply-type'
import {
 rateAt, TAX_CATALOG, TAX_CODES, type TaxCode
} from '@modules/taxes/domain/tax-catalog'

import { type DecimalConvention, parseMoney } from './money'
import {
  BARCODE_MAX, error, foldName, type Issue, MAX_QUANTITY, NAME_MAX, type NormalizedRow, RAW_CELL_MAX, RAW_TEXT_FIELDS,
  type RawRow, SKU_MAX, SUPPLIER_SKU_MAX, warning
} from './product-import'

const squeeze = (value: string | null | undefined): string | null => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()

  return text === '' ? null : text
}

/** Celdas crudas acotadas: lo que se guarda del archivo. Solo recorta espacios extremos y longitud. */
export function sanitizeRaw (input: Partial<Record<keyof RawRow, unknown>>): RawRow {
  const text = (value: unknown): string | null => {
    if (value === null || value === undefined) return null
    const trimmed = String(value).trim()

    return trimmed === '' ? null : trimmed.slice(0, RAW_CELL_MAX)
  }
  const raw = Object.fromEntries(RAW_TEXT_FIELDS.map(field => [field, text(input[field])])) as Omit<RawRow, 'quantity'>
  const quantity = input.quantity === null || input.quantity === undefined ? null : Number(input.quantity)
  const quantityText = quantity === null ? text(input.quantityText) : null

  return { ...raw, quantity, ...(quantityText === null ? {} : { quantityText }) }
}

/** Impuestos con tarifa vigente en `at`, con su etiqueta para el comerciante. */
export const currentTaxOptions = (at: Date): Array<{ code: TaxCode, label: string }> =>
  TAX_CODES.filter(code => rateAt(code, at) !== null).map(code => ({ code, label: TAX_CATALOG[code].label }))

/** Acepta el código ("IVA_19") o la etiqueta de la plantilla ("IVA 19%"), sin distinguir mayúsculas ni tildes. */
export function resolveTaxCode (value: string | null): TaxCode | null {
  const key = foldName(value)

  if (key === '') return null

  return TAX_CODES.find(code => code.toLowerCase() === key || foldName(TAX_CATALOG[code].label) === key || code.toLowerCase().replace(/_/g, ' ') === key) ?? null
}

/** «Sí»/«No» de una celda (también si/no, x, true/false, 1/0). null si está vacía o no se entiende. */
export function parseYesNo (value: string | null): boolean | null {
  const key = foldName(value)

  if (key === '') return null
  if (['si', 'sí', 'yes', 'true', '1', 'x', 'incluido', 'incluye'].includes(key)) return true
  if (['no', 'false', '0', 'sin iva', 'antes de iva'].includes(key)) return false

  return null
}

/** «Preparado» / «Comprado» de una celda. null si está vacía o no se entiende. */
export function parseSupplyType (value: string | null | undefined): SupplyType | null {
  const key = foldName(squeeze(value))

  if (['preparado', 'preparada', 'lo preparo yo', 'prepared'].includes(key)) return 'PREPARED'
  if (['comprado', 'comprada', 'lo compro para vender', 'purchased'].includes(key)) return 'PURCHASED'

  return null
}

const MONEY_LABEL = { salePrice: 'precio de venta', unitCost: 'costo' } as const

function money (raw: string | null, field: keyof typeof MONEY_LABEL, convention: DecimalConvention, issues: Issue[]): string | null {
  const parsed = parseMoney(raw, convention)

  if (parsed.ok) return parsed.value
  if (parsed.reason === 'AMBIGUOUS') {
    issues.push(error('MONEY_INVALID', field, `No es claro si «${raw}» usa el punto o la coma para los decimales. Escribe el ${MONEY_LABEL[field]} sin separador de miles, por ejemplo 1250 o 1250,50.`))
  } else if (parsed.reason === 'INVALID') {
    issues.push(error('MONEY_INVALID', field, `El ${MONEY_LABEL[field]} «${raw}» no es un valor válido. Usa solo números, con máximo dos decimales.`))
  }

  return null
}

/**
 * Interpreta una fila cruda. Las incidencias de formato son ERROR: la fila no se procesa hasta corregir la celda.
 * El código de barras es TEXTO: conserva ceros iniciales y nunca se convierte a número.
 */
export function normalizeRow (raw: RawRow, convention: DecimalConvention = null): { row: NormalizedRow, issues: Issue[] } {
  const issues: Issue[] = []
  let name = squeeze(raw.name)

  if (name === null) issues.push(error('NAME_REQUIRED', 'name', 'Falta el nombre del producto.'))
  else if (name.length > NAME_MAX) {
    issues.push(error('NAME_TOO_LONG', 'name', `El nombre no puede tener más de ${NAME_MAX} caracteres.`))
    name = name.slice(0, NAME_MAX)
  }

  let barcode = raw.barcode === null ? null : String(raw.barcode).trim() || null

  if (barcode !== null && /^\d+(?:[.,]\d+)?E\+?\d+$/i.test(barcode)) {
    issues.push(error('BARCODE_INVALID', 'barcode', 'La hoja de cálculo convirtió el código de barras en un número. Da formato de texto a la columna y vuelve a escribirlo completo.'))
    barcode = null
  } else if (barcode !== null && barcode.length > BARCODE_MAX) {
    issues.push(error('BARCODE_TOO_LONG', 'barcode', `El código de barras no puede tener más de ${BARCODE_MAX} caracteres.`))
    barcode = null
  }

  let sku: string | null = normalizeSku(raw.sku) || null

  if (sku !== null && sku.length > SKU_MAX) {
    issues.push(error('SKU_TOO_LONG', 'sku', `La referencia no puede tener más de ${SKU_MAX} caracteres.`))
    sku = null
  }

  let quantity: number | null = raw.quantity

  if (quantity === null && raw.quantityText) issues.push(error('QUANTITY_INVALID', 'quantity', `La cantidad «${raw.quantityText}» no es un número entero. Escribe las unidades completas, o 0 si no hay.`))
  if (quantity !== null && (!Number.isInteger(quantity) || quantity < 0)) {
    issues.push(error('QUANTITY_INVALID', 'quantity', 'La cantidad debe ser un número entero, cero o mayor.'))
    quantity = null
  } else if (quantity !== null && quantity > MAX_QUANTITY) {
    issues.push(error('QUANTITY_TOO_LARGE', 'quantity', `La cantidad no puede ser mayor que ${MAX_QUANTITY.toLocaleString('es-CO')}.`))
    quantity = null
  }

  let supplierSku = squeeze(raw.supplierSku)

  if (supplierSku !== null && supplierSku.length > SUPPLIER_SKU_MAX) {
    issues.push(error('SUPPLIER_SKU_TOO_LONG', 'supplierSku', `La referencia del proveedor no puede tener más de ${SUPPLIER_SKU_MAX} caracteres.`))
    supplierSku = null
  }

  const taxText = squeeze(raw.taxCode)
  const taxCode = resolveTaxCode(taxText)

  if (taxText !== null && taxCode === null) issues.push(error('TAX_UNKNOWN', 'taxCode', `No reconocemos el impuesto «${taxText}». Elige uno de la lista de la plantilla o deja la celda vacía.`))

  // Impuesto de COMPRA: no se deriva del de venta. Vacío = no declarado (distinto de «Excluido de IVA», que es explícito).
  const purchaseTaxText = squeeze(raw.purchaseTaxCode)
  const purchaseTaxCode = resolveTaxCode(purchaseTaxText)

  if (purchaseTaxText !== null && purchaseTaxCode === null) issues.push(error('PURCHASE_TAX_UNKNOWN', 'purchaseTaxCode', `No reconocemos el impuesto de compra «${purchaseTaxText}». Elige uno de la lista de la plantilla.`))
  const includesText = squeeze(raw.costIncludesTax)
  const costIncludesTax = parseYesNo(includesText)

  if (includesText !== null && costIncludesTax === null) issues.push(error('COST_INCLUDES_TAX_INVALID', 'costIncludesTax', `«${includesText}» no es una respuesta válida para «Costo incluye IVA». Escribe Sí o No.`))

  const supplyText = squeeze(raw.supplyType)

  if (supplyText !== null && parseSupplyType(supplyText) === null) issues.push(warning('SUPPLY_TYPE_UNKNOWN', 'supplyType', `«${supplyText}» no es un tipo válido: escribe Preparado o Comprado. El producto se importa sin tipo.`))

  return {
    row: {
      name,
      barcode,
      sku,
      category: squeeze(raw.category),
      salePrice: money(raw.salePrice, 'salePrice', convention, issues),
      unitCost: money(raw.unitCost, 'unitCost', convention, issues),
      quantity,
      supplier: squeeze(raw.supplier),
      supplierSku,
      taxCode,
      purchaseTaxCode,
      costIncludesTax
    },
    issues
  }
}
