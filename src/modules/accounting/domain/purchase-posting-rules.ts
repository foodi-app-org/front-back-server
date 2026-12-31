import {
 credit, debit, type EntryDraft
} from './journal'

/**
 * Reglas de asiento de compras e inventario (roadmap 07 §47). Funciones puras: reciben hechos, devuelven un
 * borrador que `postEntry` valida (balance, sin negativos) e idempotentiza por (sourceType, sourceId).
 * Cuentas por defecto [VALIDAR CONTADOR]. Una sola regla por hecho: la recepción reconoce el inventario contra
 * la cuenta puente; la factura (F5) reconoce la deuda y el IVA contra esa misma cuenta, nunca otra vez 1435.
 */
export interface ReceiptFacts {
  receiptId: string
  number: number
  accountingDate: string
  createdBy: string
  thirdPartyId: string
  supplierName: string
  /** Costo capitalizable total de la recepción (provisional si aún no hay factura). */
  costMinor: bigint
}

/** Recepción de mercancía: Dr Inventario / Cr Recepciones por facturar (escenarios E y K). */
export function purchaseReceiptEntry (facts: ReceiptFacts): EntryDraft | null {
  if (facts.costMinor <= 0n) return null
  const dims = { thirdPartyId: facts.thirdPartyId }

  return {
    sourceType: 'PURCHASE_RECEIPT',
    sourceId: facts.receiptId,
    accountingDate: facts.accountingDate,
    description: `Recepción de mercancía #${facts.number} · ${facts.supplierName}`.slice(0, 300),
    createdBy: facts.createdBy,
    lines: [
      debit('INVENTORY', facts.costMinor, { ...dims, memo: 'Entrada de inventario' }),
      credit('GOODS_RECEIVED_NOT_INVOICED', facts.costMinor, { ...dims, memo: 'Pendiente de factura del proveedor' })
    ]
  }
}

export interface OpeningFacts {
  openingId: string
  accountingDate: string
  createdBy: string
  valueMinor: bigint
  units: number
}

/** Apertura valorada del inventario existente (D-P13): Dr Inventario / Cr Apertura de inventario (patrimonio). */
export function inventoryOpeningEntry (facts: OpeningFacts): EntryDraft | null {
  if (facts.valueMinor <= 0n) return null

  return {
    sourceType: 'INVENTORY_VALUATION',
    sourceId: facts.openingId,
    accountingDate: facts.accountingDate,
    description: `Inventario inicial valorado (${facts.units} unidades)`,
    createdBy: facts.createdBy,
    lines: [
      debit('INVENTORY', facts.valueMinor, { memo: 'Apertura valorada' }),
      credit('INVENTORY_OPENING', facts.valueMinor, { memo: 'Apertura valorada' })
    ]
  }
}

export interface SupplierInvoiceFacts {
  invoiceId: string
  docLabel: string
  accountingDate: string
  createdBy: string
  thirdPartyId: string
  supplierName: string
  /** Σ costo provisional de las recepciones facturadas (sale de la cuenta puente). */
  provisionalMinor: bigint
  /** Δ de costo que ajusta el inventario (con signo). */
  deltaInStockMinor: bigint
  /** Δ de costo de unidades ya salidas: costo de ventas del periodo de la factura (con signo). */
  deltaSoldMinor: bigint
  /** IVA descontable (240810). */
  deductibleMinor: bigint
  /** Total a pagar al proveedor (base + impuesto facturado). */
  totalMinor: bigint
}

/**
 * Factura de proveedor sobre recepciones (escenarios F y K): Dr 220510 provisional, Dr/Cr 1435 Δ en existencia,
 * Dr/Cr 6135 Δ ya vendido, Dr 240810 descontable / Cr 2205 total. El IVA no descontable ya está dentro de Δ
 * (capitalizado). Retenciones: apagadas por defecto (D-P4).
 */
export function supplierInvoiceEntry (facts: SupplierInvoiceFacts): EntryDraft {
  const dims = { thirdPartyId: facts.thirdPartyId }

  return {
    sourceType: 'SUPPLIER_INVOICE',
    sourceId: facts.invoiceId,
    accountingDate: facts.accountingDate,
    description: `Factura de proveedor ${facts.docLabel} · ${facts.supplierName}`.slice(0, 300),
    createdBy: facts.createdBy,
    lines: [
      debit('GOODS_RECEIVED_NOT_INVOICED', facts.provisionalMinor, { ...dims, memo: 'Recepciones facturadas' }),
      debit('INVENTORY', facts.deltaInStockMinor, { ...dims, memo: 'Ajuste al costo facturado' }),
      debit('COST_OF_SALES', facts.deltaSoldMinor, { ...dims, memo: 'Ajuste de costo de unidades ya vendidas' }),
      debit('TAX_RECEIVABLE_VAT', facts.deductibleMinor, { ...dims, memo: 'IVA descontable' }),
      credit('ACCOUNTS_PAYABLE', facts.totalMinor, { ...dims, memo: 'Cuenta por pagar al proveedor' })
    ]
  }
}

export interface SupplierPaymentFacts {
  paymentId: string
  number: number
  accountingDate: string
  createdBy: string
  thirdPartyId: string
  supplierName: string
  method: 'CASH' | 'BANK'
  amountMinor: bigint
  appliedMinor: bigint
}

/**
 * Pago a proveedor (F9). BANK: Dr 2205 aplicado + Dr 1330 excedente / Cr 111005. CASH: el movimiento de caja ya
 * contabilizó Dr 1330 (sin tercero) / Cr 1105; aquí se re-etiqueta el anticipo con el tercero y se aplica lo pagado
 * a facturas (Dr 2205 / Cr 1330), así 1330 y 2205 cuadran por tercero sin tocar la regla de caja.
 */
export function supplierPaymentEntry (facts: SupplierPaymentFacts): EntryDraft {
  const dims = { thirdPartyId: facts.thirdPartyId }
  const advance = facts.amountMinor - facts.appliedMinor
  const lines = facts.method === 'BANK'
    ? [
        debit('ACCOUNTS_PAYABLE', facts.appliedMinor, { ...dims, memo: 'Pago de facturas' }),
        debit('SUPPLIER_ADVANCES', advance, { ...dims, memo: 'Anticipo' }),
        credit('BANK_ACCOUNT', facts.amountMinor, { ...dims, memo: 'Pago por banco' })
      ]
    : [
        debit('SUPPLIER_ADVANCES', facts.amountMinor, { ...dims, memo: 'Pago en efectivo: anticipo del proveedor' }),
        credit('SUPPLIER_ADVANCES', facts.amountMinor, { memo: 'Re-etiqueta del movimiento de caja' }),
        debit('ACCOUNTS_PAYABLE', facts.appliedMinor, { ...dims, memo: 'Pago de facturas' }),
        credit('SUPPLIER_ADVANCES', facts.appliedMinor, { ...dims, memo: 'Anticipo aplicado' })
      ]

  return {
    sourceType: 'SUPPLIER_PAYMENT',
    sourceId: facts.paymentId,
    accountingDate: facts.accountingDate,
    description: `Pago a proveedor #${facts.number} · ${facts.supplierName}`.slice(0, 300),
    createdBy: facts.createdBy,
    lines
  }
}

/** Aplicación de un anticipo a facturas: Dr 2205 / Cr 1330 con tercero. */
export function advanceApplicationEntry (facts: { applicationId: string, accountingDate: string, createdBy: string, thirdPartyId: string, amountMinor: bigint }): EntryDraft {
  const dims = { thirdPartyId: facts.thirdPartyId }

  return {
    sourceType: 'ADVANCE_APPLICATION',
    sourceId: facts.applicationId,
    accountingDate: facts.accountingDate,
    description: 'Aplicación de anticipo a facturas de proveedor',
    createdBy: facts.createdBy,
    lines: [debit('ACCOUNTS_PAYABLE', facts.amountMinor, { ...dims }), credit('SUPPLIER_ADVANCES', facts.amountMinor, { ...dims })]
  }
}

/** Devolución de mercancía no facturada (F10): Dr 220510 / Cr 1435 al costo de la recepción. */
export function purchaseReturnEntry (facts: { returnId: string, accountingDate: string, createdBy: string, thirdPartyId: string, costMinor: bigint, soldMinor: bigint, reason: string }): EntryDraft | null {
  if (facts.costMinor <= 0n && facts.soldMinor === 0n) return null
  const dims = { thirdPartyId: facts.thirdPartyId }

  return {
    sourceType: 'PURCHASE_RETURN',
    sourceId: facts.returnId,
    accountingDate: facts.accountingDate,
    description: `Devolución a proveedor: ${facts.reason}`.slice(0, 300),
    createdBy: facts.createdBy,
    lines: [
      debit('GOODS_RECEIVED_NOT_INVOICED', facts.costMinor, { ...dims }),
      credit('INVENTORY', facts.costMinor - facts.soldMinor, { ...dims, memo: 'Salida al costo de compra' }),
      credit('COST_OF_SALES', facts.soldMinor, { ...dims, memo: 'Diferencia de costo al agotar la existencia' })
    ]
  }
}

/**
 * Nota crédito del proveedor (F10): Dr 2205 total / Cr 1435 parte en existencia / Cr 6135 parte ya vendida /
 * Cr 240810 IVA descontable revertido. total = capital (base + IVA no recuperable) + descontable.
 */
export function supplierCreditNoteEntry (facts: { creditNoteId: string, docLabel: string, accountingDate: string, createdBy: string, thirdPartyId: string, totalMinor: bigint, inStockMinor: bigint, soldMinor: bigint, deductibleMinor: bigint }): EntryDraft {
  const dims = { thirdPartyId: facts.thirdPartyId }

  return {
    sourceType: 'SUPPLIER_CREDIT_NOTE',
    sourceId: facts.creditNoteId,
    accountingDate: facts.accountingDate,
    description: `Nota crédito de proveedor ${facts.docLabel}`.slice(0, 300),
    createdBy: facts.createdBy,
    lines: [
      debit('ACCOUNTS_PAYABLE', facts.totalMinor, { ...dims }),
      credit('INVENTORY', facts.inStockMinor, { ...dims, memo: 'Menor costo del inventario' }),
      credit('COST_OF_SALES', facts.soldMinor, { ...dims, memo: 'Menor costo de unidades ya vendidas' }),
      credit('TAX_RECEIVABLE_VAT', facts.deductibleMinor, { ...dims, memo: 'IVA descontable revertido' })
    ]
  }
}

/** Costo de la venta (F11): Dr 6135 / Cr 1435 por el costo congelado de las unidades vendidas. */
export function saleCostEntry (facts: { saleRef: string, accountingDate: string, createdBy: string, costMinor: bigint, saleId?: string | null }): EntryDraft | null {
  if (facts.costMinor <= 0n) return null

  return {
    sourceType: 'SALE_COST',
    sourceId: facts.saleRef,
    accountingDate: facts.accountingDate,
    description: `Costo de la venta ${facts.saleRef}`.slice(0, 300),
    createdBy: facts.createdBy,
    lines: [
      debit('COST_OF_SALES', facts.costMinor, { saleId: facts.saleId ?? null }),
      credit('INVENTORY', facts.costMinor, { saleId: facts.saleId ?? null })
    ]
  }
}

/** Origen del asiento de reintegro de costo: la línea devuelta (`docRef`) y su unidad de inventario. */
export const refundCostSourceId = (docRef: string, unitId: string): string => `refund-cost:${docRef}:${unitId}`.slice(0, 120)

/** Reintegro por devolución o cancelación (F11): Dr 1435 / Cr 6135 al costo congelado de la venta. */
export function refundCostEntry (facts: { sourceId: string, accountingDate: string, createdBy: string, costMinor: bigint, saleId?: string | null }): EntryDraft | null {
  if (facts.costMinor <= 0n) return null

  return {
    sourceType: 'REFUND_COST',
    sourceId: facts.sourceId,
    accountingDate: facts.accountingDate,
    description: 'Reintegro al inventario por devolución o cancelación',
    createdBy: facts.createdBy,
    lines: [
      debit('INVENTORY', facts.costMinor, { saleId: facts.saleId ?? null }),
      credit('COST_OF_SALES', facts.costMinor, { saleId: facts.saleId ?? null })
    ]
  }
}

/** Ajuste a la baja (conteo físico, merma, daño) al costo promedio (F7): Dr 519530 / Cr 1435. */
export function inventoryWriteOffEntry (facts: { adjustmentId: string, accountingDate: string, createdBy: string, costMinor: bigint, reason: string }): EntryDraft | null {
  if (facts.costMinor <= 0n) return null

  return {
    sourceType: 'INVENTORY_VALUATION',
    sourceId: `writeoff:${facts.adjustmentId}`,
    accountingDate: facts.accountingDate,
    description: `Ajuste de inventario: ${facts.reason}`.slice(0, 300),
    createdBy: facts.createdBy,
    lines: [debit('INVENTORY_LOSSES', facts.costMinor, { memo: 'Pérdida de inventario' }), credit('INVENTORY', facts.costMinor, { memo: 'Salida al costo promedio' })]
  }
}

/** Sobrante de conteo al costo promedio: Dr 1435 / Cr 429505 [VALIDAR CONTADOR]. */
export function inventorySurplusEntry (facts: { entryId: string, accountingDate: string, createdBy: string, costMinor: bigint, reason: string }): EntryDraft | null {
  if (facts.costMinor <= 0n) return null

  return {
    sourceType: 'INVENTORY_VALUATION',
    sourceId: `surplus:${facts.entryId}`,
    accountingDate: facts.accountingDate,
    description: `Sobrante de inventario: ${facts.reason}`.slice(0, 300),
    createdBy: facts.createdBy,
    lines: [debit('INVENTORY', facts.costMinor, { memo: 'Entrada al costo promedio' }), credit('INVENTORY_SURPLUS', facts.costMinor, { memo: 'Sobrante de conteo' })]
  }
}

/**
 * Producto preparado por el negocio: Dr 1435 / Cr 519540 [VALIDAR CONTADOR]. Sin proveedor ni deuda: los insumos
 * ya se registraron como gasto, así que su costo pasa al inventario hasta la venta (6135) y no se cuenta dos veces.
 */
export function inventoryProductionEntry (facts: { entryId: string, accountingDate: string, createdBy: string, costMinor: bigint, units: number, productName: string }): EntryDraft | null {
  if (facts.costMinor <= 0n) return null

  return {
    sourceType: 'INVENTORY_VALUATION',
    sourceId: `production:${facts.entryId}`,
    accountingDate: facts.accountingDate,
    description: `Preparación de ${facts.units} × ${facts.productName}`.slice(0, 300),
    createdBy: facts.createdBy,
    lines: [debit('INVENTORY', facts.costMinor, { memo: 'Producto preparado' }), credit('PRODUCTION_TRANSFER', facts.costMinor, { memo: 'Costo de insumos y preparación' })]
  }
}
