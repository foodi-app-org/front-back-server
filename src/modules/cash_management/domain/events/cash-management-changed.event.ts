import type { DomainEvent } from '@shared/domain/EventBus'
export const CASH_MANAGEMENT_EVENT = 'cash.management.changed'
/** SALES: recognized sales, refunds or cancellations changed (indicators, order settlement, activity). */
/** ACCOUNTING: se contabilizó un asiento (libro diario); lo emite el ledger para toda operación financiera. */
export type CashTopic = 'SESSION' | 'CATALOG' | 'PAYMENTS' | 'REPORTS' | 'SALES' | 'ACCOUNTING'
export type CashSignal = { eventId:string; storeId:string; topics:CashTopic[]; kind:'READY'|'CHANGE'|'HEARTBEAT' }
export interface CashManagementChangedEvent extends DomainEvent<CashSignal> {
 readonly name: typeof CASH_MANAGEMENT_EVENT
 readonly payload: CashSignal
}
