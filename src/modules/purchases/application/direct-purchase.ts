import { type InventoryUnitType,purchaseFail } from '../domain/purchase-order'
import type { Destination, SupplierDocKind } from '../domain/supplier-invoice'

export interface DirectPurchaseInput {
  thirdPartyId: string
  docKind: SupplierDocKind
  docPrefix?: string | null
  docNumber: string
  cufe?: string | null
  issueDate: string
  dueDate?: string | null
  notes?: string | null
  lines: Array<{ unitType: InventoryUnitType, unitId: string, qty: number, unitPrice: string, taxCode?: string | null, taxAmount?: string | null, destination?: Destination | null }>
}
export interface DirectPurchasePorts<Scope, Result> {
  transaction: (work: (scope: Scope) => Promise<Result>) => Promise<Result>
  fingerprint: (input: DirectPurchaseInput) => string
  receive: (input: { thirdPartyId: string, idempotencyKey: string, notes: string, lines: Array<{ unitType: InventoryUnitType, unitId: string, qty: number, unitCost: string }> }, actorId: string, scope: Scope) => Promise<{ lines: Array<{ id: string }> }>
  invoice: (input: Omit<DirectPurchaseInput, 'lines'> & { idempotencyKey: string, lines: Array<Omit<DirectPurchaseInput['lines'][number], 'unitType' | 'unitId'> & { receiptLineId: string }> }, actorId: string, scope: Scope) => Promise<Result>
}

/** Orquesta los puertos de recepción y factura dentro de una única unidad de trabajo. */
export class DirectPurchase<Scope, Result> {
  constructor (private readonly ports: DirectPurchasePorts<Scope, Result>) {}

  async execute (input: DirectPurchaseInput, key: string, actorId: string): Promise<Result> {
    if (!key || key.trim().length < 8 || key.length > 90) purchaseFail('PURCHASE_IDEMPOTENCY_KEY_INVALID', 'La clave debe tener de 8 a 90 caracteres')
    if (!Array.isArray(input.lines) || input.lines.length === 0) purchaseFail('PURCHASE_INVOICE_EMPTY', 'Agrega al menos un producto')
    const fingerprint = this.ports.fingerprint(input)

    return await this.ports.transaction(async scope => {
      const receipt = await this.ports.receive({ thirdPartyId: input.thirdPartyId, idempotencyKey: `direct-r:${key}`, notes: `Compra directa ${fingerprint}`, lines: input.lines.map(line => ({ unitType: line.unitType, unitId: line.unitId, qty: line.qty, unitCost: line.unitPrice })) }, actorId, scope)

      return await this.ports.invoice({ ...input, idempotencyKey: `direct-i:${key}`, lines: input.lines.map((line, index) => ({ receiptLineId: receipt.lines[index].id, qty: line.qty, unitPrice: line.unitPrice, taxCode: line.taxCode, taxAmount: line.taxAmount, destination: line.destination })) }, actorId, scope)
    })
  }
}
