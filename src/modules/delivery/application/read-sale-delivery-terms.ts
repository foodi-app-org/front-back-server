import { type DeliveryFinancialTerms,deliveryTermsFromMinor } from 'exact-cart-totals'

import { DeliveryError } from '../domain/services/delivery-error'
import { DeliveryServicesTenantFactory } from '../main/factories/delivery-services.factory'

export interface SaleDeliveryTermsResult {
  deliveryTerms: DeliveryFinancialTerms | null
  deliverySnapshotIssue?: string
}

/**
 * Persisted delivery terms of a sale. A missing snapshot is not proof of a pickup or merchant revenue,
 * and an invalid or foreign one is reported as an issue instead of being trusted.
 */
export async function readSaleDeliveryTerms (idStore: string, saleReference: string, saleId: unknown): Promise<SaleDeliveryTermsResult> {
  try {
    const snapshot = await DeliveryServicesTenantFactory(idStore).getSaleDelivery.execute(saleReference)

    if (!snapshot) return { deliveryTerms: null }
    if (snapshot.saleId !== saleId || snapshot.idStore !== idStore || snapshot.saleReference !== saleReference) {
      return { deliveryTerms: null, deliverySnapshotIssue: 'DELIVERY_SNAPSHOT_REFERENCE_MISMATCH' }
    }
    try {
      return { deliveryTerms: deliveryTermsFromMinor(snapshot) }
    } catch {
      return { deliveryTerms: null, deliverySnapshotIssue: 'DELIVERY_SNAPSHOT_INVALID' }
    }
  } catch (error) {
    if (!(error instanceof DeliveryError) || error.code !== 'INVALID_DELIVERY') throw error

    return { deliveryTerms: null, deliverySnapshotIssue: 'DELIVERY_SNAPSHOT_INVALID' }
  }
}
