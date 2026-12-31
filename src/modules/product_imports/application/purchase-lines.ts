import { minor } from 'exact-cart-totals'
import { splitTaxIncluded } from '@modules/purchases/domain/purchase-order'
import { isTaxCode, type TaxCode } from '@modules/taxes/domain/tax-catalog'

import {
 importFail, type NormalizedRow, type PurchaseDestination, type RowDecisions
} from '../domain/product-import'

/** Línea de factura de compra con los MISMOS campos que la compra directa manual (`DirectPurchaseInput.lines`). */
export interface ImportPurchaseLine {
  unitPrice: string
  taxCode: string | null
  /** Impuesto declarado; solo cuando el costo del archivo incluye el impuesto (la suma debe ser lo facturado). */
  taxAmount: string | null
  destination: PurchaseDestination | null
}

const formatMinor = (value: bigint): string => {
  const negative = value < 0n
  const abs = negative ? -value : value

  return `${negative ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`
}

/**
 * Única traducción fila → línea de compra (D-01): la usan la validación previa a confirmar y el procesador, así la
 * vista previa y el documento registrado coinciden. No calcula impuestos: el registro de la factura los calcula y
 * valida con sus reglas. Un impuesto no declarado no se convierte en cero: se rechaza.
 */
export function purchaseLineOf (row: Pick<NormalizedRow, 'unitCost' | 'purchaseTaxCode' | 'costIncludesTax'>, decisions: Pick<RowDecisions, 'purchaseDestination'>, qty: number, issueDate: string): ImportPurchaseLine {
  if (row.unitCost === null) importFail('PRODUCT_IMPORT_ROW_INVALID', 'Falta el costo unitario de la compra.')
  if (row.purchaseTaxCode === null) importFail('PRODUCT_IMPORT_PURCHASE_TAX_REQUIRED', 'Falta el impuesto de compra de la línea.')
  const taxCode = row.purchaseTaxCode as string

  if (!isTaxCode(taxCode)) importFail('PRODUCT_IMPORT_PURCHASE_TAX_REQUIRED', `Impuesto de compra desconocido: ${taxCode}`)
  const destination = decisions.purchaseDestination ?? null

  if (row.costIncludesTax !== true) return { unitPrice: row.unitCost as string, taxCode, taxAmount: null, destination }
  const split = splitTaxIncluded(taxCode as TaxCode, minor(row.unitCost as string, 'unitCost'), qty, new Date(`${issueDate}T12:00:00-05:00`))

  return { unitPrice: formatMinor(split.unitPriceMinor), taxCode, taxAmount: formatMinor(split.taxMinor), destination }
}
