import { createHash } from 'node:crypto'

/**
 * Índices por fecha contable de las tablas de compras que alimentan las métricas del dashboard.
 * Los usa la DDL original (purchases-schema.ts) y `ensurePurchaseDateIndexes` (comercios ya creados).
 * El nombre repite el prefijo `pur_<hash del esquema>` de los demás índices del módulo.
 */
export const PURCHASE_DATE_INDEXES = [
  { table: 'supplier_invoices', suffix: 'si_acct' },
  { table: 'supplier_credit_notes', suffix: 'scn_acct' },
  { table: 'goods_receipts', suffix: 'gr_acct' },
  { table: 'supplier_payments', suffix: 'sp_acct' }
] as const

export const purchaseDateIndexName = (schema: string, suffix: string): string =>
  `pur_${createHash('sha256').update(schema).digest('hex').slice(0, 12)}_${suffix}`
