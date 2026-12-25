import { DataTypes, Model } from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

export const NOTIFICATION_SETTINGS_TABLE = 'order_notification_settings'
export const NOTIFICATION_STAGES_TABLE = 'order_notification_stages'
export const NOTIFICATIONS_TABLE = 'order_notifications'
export const NOTIFICATION_OPTOUTS_TABLE = 'order_notification_optouts'

const text = (length: number, allowNull = false) => ({ type: DataTypes.STRING(length), allowNull })
const ms = (allowNull = false) => ({ type: DataTypes.BIGINT, allowNull })

/** Interruptor general del comercio (una fila). Sin fila: nunca se ha activado. */
export const settingsColumns = {
  idStore: { ...text(36), primaryKey: true },
  enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  updatedBy: text(36),
  updatedAtMs: ms()
}

/** Preferencia por etapa, por su id estable: renombrar o reordenar no la toca. */
export const stageColumns = {
  statusId: { ...text(36), primaryKey: true },
  enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  template: { type: DataTypes.TEXT, allowNull: true },
  updatedBy: text(36),
  updatedAtMs: ms()
}

/**
 * Intención de aviso y su resultado. `dedupeKey` es la identidad de la transición (AUTO: movimiento
 * del historial) o de la solicitud (MANUAL): el índice único impide un segundo aviso por ella.
 */
export const notificationColumns = {
  id: { ...text(36), primaryKey: true },
  dedupeKey: text(120),
  pCodeRef: text(100),
  fromStatusId: text(36, true),
  toStatusId: text(36),
  /** Nombre de la etapa al crear el aviso: el historial se lee aunque se renombre o elimine. */
  stageName: text(80),
  actorId: text(36),
  origin: text(8),
  status: text(12),
  reason: text(24, true),
  attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  recipientTail: text(4, true),
  /** Solo avisos manuales y solo hasta enviarse: el texto que la persona vio. */
  message: { type: DataTypes.TEXT, allowNull: true },
  createdAtMs: ms(),
  nextAttemptAtMs: ms(),
  updatedAtMs: ms(),
  processedAtMs: ms(true)
}

/** Última decisión de cada cliente sobre los avisos de sus pedidos: quién la registró y cuándo, también al revertirla. */
export const optOutColumns = {
  clientId: { ...text(36), primaryKey: true },
  optedOut: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  updatedBy: text(36),
  updatedAtMs: ms()
}

export class SequelizeNotificationSettingsModel extends Model {}
export class SequelizeNotificationStageModel extends Model {}
export class SequelizeOrderNotificationModel extends Model {}
export class SequelizeNotificationOptOutModel extends Model {}

const options = (tableName: string) => ({ sequelize, modelName: tableName, tableName, freezeTableName: true, timestamps: false })

SequelizeNotificationSettingsModel.init(settingsColumns, options(NOTIFICATION_SETTINGS_TABLE))
SequelizeNotificationStageModel.init(stageColumns, options(NOTIFICATION_STAGES_TABLE))
SequelizeOrderNotificationModel.init(notificationColumns, options(NOTIFICATIONS_TABLE))
SequelizeNotificationOptOutModel.init(optOutColumns, options(NOTIFICATION_OPTOUTS_TABLE))
