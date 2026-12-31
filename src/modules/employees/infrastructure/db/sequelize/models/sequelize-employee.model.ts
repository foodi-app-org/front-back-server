import { DataTypes, Model } from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

/**
 * Table name is shared with the legacy `employees` table. The DDL migration
 * creates it on new tenants and only adds the missing columns on existing ones.
 */
export const EMPLOYEE_TABLE = 'employees'

export const EMPLOYEE_INVITATION_TABLE = 'employee_invitations'

export enum EmployeeStatus {
  INVITED = 'INVITED',
  ACTIVE = 'ACTIVE',
  SUSPENDED = 'SUSPENDED',
  REVOKED = 'REVOKED'
}

export class SequelizeEmployeeModel extends Model {
  declare eId: string

  declare idStore: string

  declare idUser: string | null

  declare idRole: string | null

  declare name: string | null

  declare eEmail: string | null

  declare ePhone: string | null

  declare eState: number

  declare status: string

  declare invitedBy: string | null

  declare acceptedAt: Date | null

  declare lastAccessAt: Date | null

  declare createdAt: Date

  declare updatedAt: Date
}

export const employeeColumns = {
  eId: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  idUser: { type: DataTypes.STRING(36), allowNull: true },
  idRole: { type: DataTypes.UUID, allowNull: true },
  name: { type: DataTypes.STRING(120), allowNull: true },
  eEmail: { type: DataTypes.STRING, allowNull: true },
  ePhone: { type: DataTypes.STRING(20), allowNull: true },
  eState: { type: DataTypes.SMALLINT, allowNull: false, defaultValue: 1 },
  status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: EmployeeStatus.INVITED },
  invitedBy: { type: DataTypes.STRING(36), allowNull: true },
  acceptedAt: { type: DataTypes.DATE, allowNull: true },
  lastAccessAt: { type: DataTypes.DATE, allowNull: true },
  createdAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}

SequelizeEmployeeModel.init(employeeColumns, {
  sequelize,
  modelName: 'EmployeeMember',
  tableName: EMPLOYEE_TABLE,
  freezeTableName: true,
  timestamps: true
})

export enum InvitationStatus {
  PENDING = 'PENDING',
  SENT = 'SENT',
  FAILED = 'FAILED',
  ACCEPTED = 'ACCEPTED',
  REVOKED = 'REVOKED',
  EXPIRED = 'EXPIRED'
}

export enum InvitationChannel {
  EMAIL = 'EMAIL',
  WHATSAPP = 'WHATSAPP'
}

export enum InvitationSenderType {
  USER = 'USER',
  STORE = 'STORE',
  SYSTEM = 'SYSTEM'
}

export class SequelizeEmployeeInvitationModel extends Model {
  declare idInvitation: string

  declare eId: string

  declare idStore: string

  declare tokenHash: string

  declare channel: InvitationChannel

  declare senderType: InvitationSenderType

  declare senderUserId: string | null

  declare senderSessionId: string | null

  declare recipient: string

  declare status: InvitationStatus

  declare error: string | null

  declare expiresAt: Date

  declare sentAt: Date | null

  declare acceptedAt: Date | null

  declare createdBy: string

  declare createdAt: Date

  declare updatedAt: Date
}

export const invitationColumns = {
  idInvitation: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  eId: { type: DataTypes.UUID, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
  channel: { type: DataTypes.STRING(16), allowNull: false },
  senderType: { type: DataTypes.STRING(16), allowNull: false },
  senderUserId: { type: DataTypes.STRING(36), allowNull: true },
  senderSessionId: { type: DataTypes.UUID, allowNull: true },
  recipient: { type: DataTypes.STRING, allowNull: false },
  status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: InvitationStatus.PENDING },
  error: { type: DataTypes.STRING(255), allowNull: true },
  expiresAt: { type: DataTypes.DATE, allowNull: false },
  sentAt: { type: DataTypes.DATE, allowNull: true },
  acceptedAt: { type: DataTypes.DATE, allowNull: true },
  createdBy: { type: DataTypes.STRING(36), allowNull: false },
  createdAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}

SequelizeEmployeeInvitationModel.init(invitationColumns, {
  sequelize,
  modelName: 'EmployeeInvitation',
  tableName: EMPLOYEE_INVITATION_TABLE,
  freezeTableName: true,
  timestamps: true
})
