import {
  accountingIntegrityChecks, type AccountingIntegrityReport, EMPTY_INTEGRITY
} from '../../infrastructure/accounting-integrity'
import type { Query } from './rt02-reconciler'

/**
 * Conciliador complementario de la auditoría (fase 8). La lógica vive en producción
 * (`infrastructure/accounting-integrity.ts`, ejecutable fuera de Jest con `npm run accounting:diagnostics`);
 * aquí solo se adapta a la forma de las pruebas.
 */
export type AuditReport = AccountingIntegrityReport
export const EMPTY_AUDIT: AuditReport = EMPTY_INTEGRITY

export async function auditReconcile (q: Query, tenant: string, store: string): Promise<AuditReport> {
  const views = await (require('../../../status_order/infrastructure/persistence/sale-history.views') as typeof import('../../../status_order/infrastructure/persistence/sale-history.views')).saleViewsForTenant(tenant)

  return await accountingIntegrityChecks(q, (name: string) => `"${tenant}.${name}"`, views, store)
}
