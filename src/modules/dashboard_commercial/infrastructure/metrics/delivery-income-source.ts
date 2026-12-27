import type {
 BucketAssigner, DeliveryIncomeSource, MetricRange
} from '../../domain/metrics/metric-sources'
import { hasLedgerTable, loadLedgerFlow } from './ledger-entry-flow'

/** Concepto contable del domicilio que es del comercio (el de terceros es un pasivo, no un ingreso). */
const OWN_DELIVERY = 'DELIVERY_REVENUE'

/**
 * Ingreso por domicilios del comercio, sin su impuesto: las cuentas que tiene o tuvo ese concepto, igual que las clasifica
 * el estado de resultados. Lo que se cobra para un tercero, lo que el cliente le paga directo y el domicilio gratis no
 * pasan por ellas. Una devolución o cancelación conserva el domicilio, así que tampoco lo resta.
 */
export function createDeliveryIncomeSource (storeId: string): DeliveryIncomeSource {
  return {
    async load (_range: MetricRange, buckets: BucketAssigner): Promise<Map<string, bigint>> {
      const history = await hasLedgerTable(storeId, 'accounting_mapping_changes', 'previousAccountId')
      const flow = await loadLedgerFlow(storeId, buckets, {
        where: table => `a."id" IN (SELECT "accountId" FROM ${table('accounting_mappings')} WHERE "idStore" = :store AND "concept" = :concept${history
          ? ` UNION SELECT "previousAccountId" FROM ${table('accounting_mapping_changes')} WHERE "idStore" = :store AND "concept" = :concept AND "previousAccountId" IS NOT NULL`
          : ''})`,
        params: { concept: OWN_DELIVERY }
      })

      // Un ingreso es crédito: se invierte el signo.
      return new Map([...flow].map(([key, minor]) => [key, -minor]))
    }
  }
}
