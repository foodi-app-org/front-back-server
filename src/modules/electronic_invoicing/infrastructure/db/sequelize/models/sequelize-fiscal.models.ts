import {
 DataTypes, Model, type ModelAttributes
} from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()
const text = (length: number, allowNull = false) => ({ type: DataTypes.STRING(length), allowNull })
const long = (allowNull = true) => ({ type: DataTypes.TEXT, allowNull })
const big = (allowNull = false) => ({ type: DataTypes.BIGINT, allowNull })
const count = () => ({ type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 })
const flag = (defaultValue = false) => ({ type: DataTypes.BOOLEAN, allowNull: false, defaultValue })
/** Fábrica: Sequelize modifica cada definición; compartir el objeto entre modelos hace que `id` desaparezca del WHERE. */
const key = () => ({ ...text(36), primaryKey: true })

/** Configuración fiscal del comercio (una fila, id = 'store'). Sin secretos. */
export const fiscalSettingsColumns: ModelAttributes = { id: key(), enabled: flag(), activatedAtMs: big(true), profile: long(false), updatedBy: text(36), updatedAtMs: big() }
/** Certificado, PIN y claves técnicas: solo el sobre AES-256-GCM; la clave maestra vive fuera de la base. */
export const fiscalSecretColumns: ModelAttributes = { name: { ...text(80), primaryKey: true }, sealed: long(false), hint: text(200, true), updatedBy: text(36), updatedAtMs: big() }
/** Rangos de numeración. Las notas usan un rango interno sin resolución (`resolution` vacío). */
export const fiscalRangeColumns: ModelAttributes = {
  id: key(), docType: text(24), environment: text(12), resolution: text(20), prefix: text(4), fromNumber: big(), toNumber: big(), nextNumber: big(),
  validFrom: text(10), validTo: text(10), active: flag(true), createdBy: text(36), createdAtMs: big(), updatedAtMs: big()
}
/** Outbox fiscal: nace en la misma transacción que la venta o la devolución. */
export const fiscalIntentColumns: ModelAttributes = {
  id: key(), environment: text(12), sourceKind: text(16), sourceId: text(36), reference: text(100), status: text(12), docType: text(24, true), reasons: long(), attempts: count(),
  nextAttemptAtMs: big(), createdAtMs: big(), updatedAtMs: big()
}
export const fiscalDocumentColumns: ModelAttributes = {
  id: key(), intentId: text(36), revision: { ...count(), defaultValue: 1 }, sourceKind: text(16), sourceId: text(36), saleId: text(36, true), reference: text(100),
  docType: text(24), environment: text(12), rangeId: text(36), fullNumber: text(40), code: text(96), status: text(12), contingency: flag(),
  /** Documento canónico y datos de expedición, congelados al numerar. */
  snapshot: long(false), snapshotHash: text(64), issuance: long(false), fileName: text(40), xml: long(false), xmlHash: text(64),
  /** La otra versión firmada (01 o 04) de una factura que pasó por contingencia: se conserva como evidencia. */
  previousXml: long(), contingencySent: flag(), versionUnconfirmed: flag(), applicationResponse: long(), statusCode: text(40, true), duplicate: text(12, true), messages: long(), trackId: text(120, true),
  attempts: count(), serviceFailures: count(), nextAttemptAtMs: big(true), leaseUntilMs: big(true),
  originalId: text(36, true), payableMinor: big(), taxesMinor: big(), issuedAtMs: big(), acceptedAtMs: big(true), updatedAtMs: big()
}
/** Bitácora de intentos: solo se agrega. */
export const fiscalTransmissionColumns: ModelAttributes = {
  id: key(), documentId: text(36), operation: text(12), outcome: text(20), statusCode: text(40, true), messages: long(), xmlHash: text(64), startedAtMs: big(), endedAtMs: big()
}
/** Identidad fiscal del cliente: `clients` no guarda tipo de documento ni responsabilidades. */
export const fiscalCustomerColumns: ModelAttributes = { clientId: key(), party: long(false), updatedBy: text(36), updatedAtMs: big() }
/** Entregas al adquiriente. `source` AUTO es única por documento: dos pasadas no envían dos correos. `nextAttemptAtMs`: fallo sin envío que se repetirá solo; `startedAtMs`: último intento. */
export const fiscalDeliveryColumns: ModelAttributes = {
  id: key(), documentId: text(36), source: text(8), recipient: text(200), status: text(12), message: text(300, true), attempts: count(), nextAttemptAtMs: big(true), createdBy: text(36), createdAtMs: big(), startedAtMs: big(), endedAtMs: big(true)
}
export const fiscalCounterColumns: ModelAttributes = { name: { ...text(60), primaryKey: true }, value: big() }

export class FiscalSettingsModel extends Model {}
export class FiscalSecretModel extends Model {}
export class FiscalRangeModel extends Model {}
export class FiscalIntentModel extends Model {}
export class FiscalDocumentModel extends Model {}
export class FiscalTransmissionModel extends Model {}
export class FiscalCustomerModel extends Model {}
export class FiscalCounterModel extends Model {}
export class FiscalDeliveryModel extends Model {}

export const FISCAL_TABLES = [
  ['fiscal_settings', FiscalSettingsModel, fiscalSettingsColumns], ['fiscal_secrets', FiscalSecretModel, fiscalSecretColumns],
  ['fiscal_ranges', FiscalRangeModel, fiscalRangeColumns], ['fiscal_intents', FiscalIntentModel, fiscalIntentColumns],
  ['fiscal_documents', FiscalDocumentModel, fiscalDocumentColumns], ['fiscal_transmissions', FiscalTransmissionModel, fiscalTransmissionColumns],
  ['fiscal_customers', FiscalCustomerModel, fiscalCustomerColumns], ['fiscal_counters', FiscalCounterModel, fiscalCounterColumns],
  ['fiscal_deliveries', FiscalDeliveryModel, fiscalDeliveryColumns]
] as const

for (const [tableName, model, columns] of FISCAL_TABLES) model.init({ ...columns }, { sequelize, modelName: tableName, tableName, freezeTableName: true, timestamps: false })
