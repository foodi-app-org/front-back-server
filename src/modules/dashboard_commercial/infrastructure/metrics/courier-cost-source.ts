import { toStoredUtcFormat } from '@shared/utils/period-range.utils'
import { QueryTypes } from 'sequelize'

import { SALE_DELIVERY_MODEL } from '@modules/delivery/infrastructure/db/sequelize/models/sequelize-sale-delivery.model'
import type { CancellationOperationPhase } from '@modules/sales_cancellations/domain/cancellation-operation'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'

import type { BucketAssigner, CourierCostSource, MetricRange } from '../../domain/metrics/metric-sources'
import { type CourierAcc, emptyCourier } from '../../domain/metrics/metric-types'
import { hasLedgerTable } from './ledger-entry-flow'

/** Todos menos el domicilio cancelado. Se listan para usar el índice (comercio, estado, fecha). */
const COSTED_STATUSES = ['NOT_REQUIRED', 'PENDING', 'DISPATCHED', 'DELIVERED']
/** El comercio le paga a alguien de afuera: sin costo indicado falta un dato. A un empleado propio puede no pagarle por viaje. */
const EXTERNAL_MODES = ['MERCHANT_EXTERNAL', 'MERCHANT_SUBSIDIZED_EXTERNAL']
const CANCELLATIONS = 'sale_cancellation_operations'
/** Fases en las que la venta ya quedó cancelada. */
const CANCELLED_PHASES: readonly CancellationOperationPhase[] = ['RECORDED_CASH', 'OPERATOR_CONFIRMED', 'PROVIDER_VERIFIED', 'ORDER_REJECTED']

/**
 * Lo que el comercio dijo, al vender, que le cuesta el mensajero. Es informativo: no tiene asiento, el pago se registra
 * como gasto. Por eso no se resta de la utilidad bruta, que debe coincidir con el estado de resultados.
 * Cancelar la venta no cambia el estado del domicilio: si era gratis y no consta que saliera, no se cuenta. Si se cobró,
 * el domicilio se conserva como ingreso y su costo también.
 */
export function createCourierCostSource (storeId: string): CourierCostSource {
  return {
    async load (range: MetricRange, buckets: BucketAssigner): Promise<Map<string, CourierAcc>> {
      const out = new Map<string, CourierAcc>()

      if (!await hasLedgerTable(storeId, SALE_DELIVERY_MODEL, 'merchantCostMinor')) return out
      const { table } = sequelizeSqlPort(storeId)
      const neverLeft = await hasLedgerTable(storeId, CANCELLATIONS, 'phase')
        ? `AND NOT (d."deliveryStatus" = 'PENDING' AND d."merchantRevenueMinor" = 0 AND EXISTS (SELECT 1 FROM ${table(CANCELLATIONS)} c WHERE c."idStore" = d."idStore" AND c."saleId" = d."saleId" AND c."phase" IN (:cancelled)))`
        : ''
      const rows = await connect().query<{ createdAt: string | Date, cost: string | number | null, missing: string | number }>(
        `SELECT MIN(d."createdAt") AS "createdAt", CAST(SUM(COALESCE(d."merchantCostMinor", 0)) AS TEXT) AS "cost",
                SUM(CASE WHEN d."merchantCostMinor" IS NULL THEN 1 ELSE 0 END) AS "missing"
           FROM ${table(SALE_DELIVERY_MODEL)} d
          WHERE d."idStore" = :store AND d."deliveryStatus" IN (:statuses) AND d."createdAt" >= :startAt AND d."createdAt" < :endAt
            AND (d."merchantCostMinor" > 0 OR (d."merchantCostMinor" IS NULL AND d."mode" IN (:external))) ${neverLeft}
          GROUP BY SUBSTR(CAST(d."createdAt" AS TEXT), 1, 13)`,
        { type: QueryTypes.SELECT, replacements: { store: storeId, statuses: COSTED_STATUSES, external: EXTERNAL_MODES, cancelled: CANCELLED_PHASES, startAt: toStoredUtcFormat(range.startAt), endAt: toStoredUtcFormat(range.endAt) } })

      for (const row of rows) {
        const key = buckets.keyOfInstant(new Date(row.createdAt))

        if (key === null) continue
        const acc = out.get(key) ?? emptyCourier()

        out.set(key, { cost: acc.cost + BigInt(String(row.cost ?? '0').split('.')[0]), missing: acc.missing + Number(row.missing) })
      }

      return out
    }
  }
}
