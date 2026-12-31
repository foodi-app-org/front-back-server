import {
 DataTypes, Model, type ModelAttributes
} from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()
const text = (length: number, allowNull = false) => ({ type: DataTypes.STRING(length), allowNull })
const long = (allowNull = true) => ({ type: DataTypes.TEXT, allowNull })
const big = (allowNull = false) => ({ type: DataTypes.BIGINT, allowNull })
const count = (defaultValue = 0) => ({ type: DataTypes.INTEGER, allowNull: false, defaultValue })
/** Fábrica: Sequelize modifica cada definición; compartir el objeto entre modelos borra `id` del WHERE. */
const key = () => ({ ...text(36), primaryKey: true })

/** Cada cambio de credenciales es una versión nueva: un intento abierto conserva la cuenta con la que nació. */
export const walletAccountColumns: ModelAttributes = {
  id: key(), provider: text(16), environment: text(12), version: count(1), status: text(12), payId: text(36), merchantCode: text(40), clientHint: text(12),
  sealed: long(false), verifiedAtMs: big(true), createdBy: text(100), createdAtMs: big(), retiredAtMs: big(true)
}
/** QR fijo del comercio: cada cambio es una versión nueva. */
export const walletManualAccountColumns: ModelAttributes = {
  id: key(), provider: text(16), version: count(1), status: text(12), payId: text(36), qrValue: long(false), qrName: text(100, true), holderName: text(100), businessName: text(100, true), phone: text(20, true),
  businessKey: text(100, true), verifiedBy: text(100, true), verifiedAtMs: big(true), createdBy: text(100), createdAtMs: big(), retiredAtMs: big(true)
}
const flag = (defaultValue: boolean) => ({ type: DataTypes.BOOLEAN, allowNull: false, defaultValue })

/** Una fila por comercio (`id` = 'STORE'); sin fila rigen los valores de `DEFAULT_SETTINGS`. */
export const walletSettingsColumns: ModelAttributes = {
  id: key(), allowPartial: flag(true), requireReference: flag(true), showOnDisplay: flag(true), voice: flag(true), confirmBy: text(12), holdMinutes: count(60), advancePosting: flag(false), updatedBy: text(100), updatedAtMs: big()
}
/** La orden de venta congelada: con ella se registra la venta aunque la caja se haya cerrado. */
export const walletCheckoutColumns: ModelAttributes = {
  id: key(), saleReference: text(100), accountKey: text(110, true), mode: text(10), payId: text(36), status: text(12), commandHash: text(64), command: long(false), operator: long(false), openedBy: text(100), operatorId: text(100), sessionId: text(36),
  saleTotalMinor: big(), walletTotalMinor: big(), saleId: text(36, true), problem: text(300, true), settleFailures: count(), nextSettleAtMs: big(true), createdAtMs: big(), updatedAtMs: big()
}
export const walletAttemptColumns: ModelAttributes = {
  id: key(), checkoutId: text(36), accountId: text(36), provider: text(16), environment: text(12), amountMinor: big(), currency: text(3), status: text(20), reference: text(20),
  qrValue: long(), transactionId: text(100, true), failures: count(), failingSinceMs: big(true), lastCode: text(60, true), nextCheckAtMs: big(true), sealedPhone: long(), reversalSentAtMs: big(true),
  createdAtMs: big(), updatedAtMs: big()
}
/** Dinero confirmado por el proveedor. `merchantCode` y no la versión de la cuenta: rotar claves no permite repetir un pago. */
export const walletReceiptColumns: ModelAttributes = {
  id: key(), checkoutId: text(36), attemptId: text(36), provider: text(16), environment: text(12), merchantCode: text(40), externalId: text(100), amountMinor: big(), status: text(12),
  saleId: text(36, true), salePaymentId: text(36, true), confirmedAtMs: big(), confirmedBy: text(100, true), sessionId: text(36, true), updatedAtMs: big()
}
/** Bitácora: solo se agrega; una incidencia se cierra con quién y por qué. */
export const walletEventColumns: ModelAttributes = {
  id: key(), checkoutId: text(36, true), attemptId: text(36, true), kind: text(40), detail: text(300, true), actorId: text(100), incident: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  resolvedAtMs: big(true), resolvedBy: text(100, true), resolution: text(300, true), atMs: big()
}

export class WalletAccountModel extends Model {}
export class WalletCheckoutModel extends Model {}
export class WalletAttemptModel extends Model {}
export class WalletReceiptModel extends Model {}
export class WalletEventModel extends Model {}
export class WalletManualAccountModel extends Model {}
export class WalletSettingsModel extends Model {}

export const WALLET_TABLES = [
  ['wallet_accounts', WalletAccountModel, walletAccountColumns], ['wallet_manual_accounts', WalletManualAccountModel, walletManualAccountColumns], ['wallet_settings', WalletSettingsModel, walletSettingsColumns], ['wallet_checkouts', WalletCheckoutModel, walletCheckoutColumns],
  ['wallet_attempts', WalletAttemptModel, walletAttemptColumns], ['wallet_receipts', WalletReceiptModel, walletReceiptColumns], ['wallet_events', WalletEventModel, walletEventColumns]
] as const

for (const [tableName, model, columns] of WALLET_TABLES) model.init({ ...columns }, { sequelize, modelName: tableName, tableName, freezeTableName: true, timestamps: false })
