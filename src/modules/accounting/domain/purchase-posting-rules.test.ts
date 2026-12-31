import { normalizeDraft } from './journal'
import {
 inventoryOpeningEntry, purchaseReceiptEntry, supplierInvoiceEntry
} from './purchase-posting-rules'

describe('reglas de asiento de compras', () => {
  it('recepción: Dr 1435 / Cr 220510 por el costo, con el tercero en ambas líneas; costo 0 no postea', () => {
    const draft = purchaseReceiptEntry({ receiptId: 'r1', number: 1, accountingDate: '2026-12-09', createdBy: 'u', thirdPartyId: 'tp', supplierName: 'X', costMinor: 6_000_000n })!
    const normalized = normalizeDraft(draft)

    expect(normalized.lines.map(line => [line.concept, line.debitMinor, line.creditMinor, line.thirdPartyId])).toEqual([
      ['INVENTORY', 6_000_000n, 0n, 'tp'],
      ['GOODS_RECEIVED_NOT_INVOICED', 0n, 6_000_000n, 'tp']
    ])
    expect(purchaseReceiptEntry({ receiptId: 'r2', number: 2, accountingDate: '2026-12-09', createdBy: 'u', thirdPartyId: 'tp', supplierName: 'X', costMinor: 0n })).toBeNull()
  })

  it('apertura: Dr 1435 / Cr 360510', () => {
    const draft = inventoryOpeningEntry({ openingId: 'o1', accountingDate: '2026-12-09', createdBy: 'u', valueMinor: 500n, units: 5 })!

    expect(draft.sourceType).toBe('INVENTORY_VALUATION')
    expect(draft.lines.map(line => line.concept)).toEqual(['INVENTORY', 'INVENTORY_OPENING'])
  })

  it('factura (K): provisional 10.000, facturado 12.000 + IVA 2.280, 40 % vendido → 1435 +800, 6135 +1.200, 240810 2.280, 2205 14.280', () => {
    const draft = normalizeDraft(supplierInvoiceEntry({
      invoiceId: 'i1', docLabel: 'FE-1', accountingDate: '2026-12-09', createdBy: 'u', thirdPartyId: 'tp', supplierName: 'X',
      provisionalMinor: 1_000_000n, deltaInStockMinor: 120_000n, deltaSoldMinor: 80_000n, deductibleMinor: 228_000n, totalMinor: 1_428_000n
    }))

    expect(draft.lines.map(line => [line.concept, line.debitMinor, line.creditMinor])).toEqual([
      ['GOODS_RECEIVED_NOT_INVOICED', 1_000_000n, 0n],
      ['INVENTORY', 120_000n, 0n],
      ['COST_OF_SALES', 80_000n, 0n],
      ['TAX_RECEIVABLE_VAT', 228_000n, 0n],
      ['ACCOUNTS_PAYABLE', 0n, 1_428_000n]
    ])
    const lower = normalizeDraft(supplierInvoiceEntry({
      invoiceId: 'i2', docLabel: 'FE-2', accountingDate: '2026-12-09', createdBy: 'u', thirdPartyId: 'tp', supplierName: 'X',
      provisionalMinor: 1_000n, deltaInStockMinor: -100n, deltaSoldMinor: 0n, deductibleMinor: 0n, totalMinor: 900n
    }))

    expect(lower.lines.map(line => [line.concept, line.debitMinor, line.creditMinor])).toEqual([
      ['GOODS_RECEIVED_NOT_INVOICED', 1_000n, 0n], ['INVENTORY', 0n, 100n], ['ACCOUNTS_PAYABLE', 0n, 900n]
    ])
  })
})
