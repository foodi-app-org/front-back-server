import { randomUUID } from 'node:crypto'

import { QueryTypes, type Transaction } from 'sequelize'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import { FiscalIntentModel, FiscalSettingsModel } from '../db/sequelize/models/sequelize-fiscal.models'

const installed = new Set<string>()

/**
 * Un comercio cuya migración fiscal falló debe poder vender y devolver. Se consulta el catálogo y no se captura el
 * error: en PostgreSQL una consulta fallida aborta la transacción de la venta. Solo se recuerda el resultado positivo.
 */
export async function isInstalled (schema: string, transaction?: Transaction): Promise<boolean> {
  if (installed.has(schema)) return true
  const db = connect()
  // SQL directo: el catálogo del motor no tiene modelo.
  const rows = db.getDialect() === 'postgres'
    ? await db.query('SELECT 1 AS "found" FROM information_schema.tables WHERE table_schema = :schema AND table_name = \'fiscal_intents\'', { type: QueryTypes.SELECT, replacements: { schema }, transaction })
    : await db.query('SELECT 1 AS "found" FROM sqlite_master WHERE type = \'table\' AND name = :name', { type: QueryTypes.SELECT, replacements: { name: `${schema}.fiscal_intents` }, transaction })

  if (rows.length) installed.add(schema)

  return rows.length > 0
}

/** Si el comercio expide hoy sus documentos con el módulo; false si nunca se instaló. */
export async function fiscalModuleEnabled (storeId: string): Promise<boolean> {
  const schema = getTenantName(storeId)

  if (!await isInstalled(schema)) return false
  const settings = await FiscalSettingsModel.schema(schema).findOne({ where: { id: 'store' }, attributes: ['enabled'], raw: true }) as unknown as { enabled: boolean | number } | null

  return Boolean(settings?.enabled)
}

/**
 * Registra la obligación fiscal en la MISMA transacción que la venta o la devolución: se confirman o se descartan
 * juntas. No numera, firma ni usa la red. Con el módulo apagado cuesta una lectura por clave primaria.
 */
export async function recordFiscalIntent (storeId: string, transaction: Transaction, source: { kind: 'SALE' | 'REFUND', id: string, reference: string }, now = Date.now()): Promise<boolean> {
  const schema = getTenantName(storeId)

  if (!await isInstalled(schema, transaction)) return false
  const settings = await FiscalSettingsModel.schema(schema).findOne({ where: { id: 'store' }, attributes: ['enabled', 'activatedAtMs', 'profile'], raw: true, transaction }) as unknown as { enabled: boolean | number, activatedAtMs: number | string | null, profile: string } | null

  // Apagado, la devolución de una venta ya facturada sigue debiendo nota: queda en espera. Sin haberlo activado nunca, nada.
  if (!settings || (!settings.enabled && (source.kind === 'SALE' || settings.activatedAtMs === null))) return false
  // La nota pertenece al ambiente de su venta, aunque el comercio haya vuelto a pruebas.
  const sale = source.kind === 'REFUND'
    ? await FiscalIntentModel.schema(schema).findOne({ where: { sourceKind: 'SALE', reference: source.reference }, attributes: ['environment'], raw: true, transaction }) as unknown as { environment: string } | null
    : null

  if (!settings.enabled && !sale) return false
  await FiscalIntentModel.schema(schema).bulkCreate([{
    id: randomUUID(), environment: sale?.environment ?? (JSON.parse(settings.profile) as { environment: string }).environment, sourceKind: source.kind, sourceId: source.id, reference: source.reference,
    status: 'PENDING', docType: null, reasons: null, attempts: 0, nextAttemptAtMs: now, createdAtMs: now, updatedAtMs: now
  }], { transaction, ignoreDuplicates: true })

  return true
}
