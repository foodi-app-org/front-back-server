import { DataTypes, Model } from 'sequelize'

import connect from '../../../../../../shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

/**
 * Public index of pending invitations by invited email.
 *
 * Invitations live in each tenant schema, so "which stores invited me" would
 * otherwise require scanning every tenant. This index only answers that
 * question (e.g. /merchant: join a store or create one). Acceptance always
 * re-validates the invitation and the employee in the tenant, so a stale row
 * can never grant access; it is simply skipped.
 */
export const PENDING_INVITATION_TABLE = 'pending_invitations'

export class SequelizePendingInvitationModel extends Model {
  declare id: string

  declare email: string

  declare idStore: string

  declare eId: string

  declare expiresAt: Date

  declare createdAt: Date

  declare updatedAt: Date
}

export const pendingInvitationColumns = {
  id: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, primaryKey: true },
  email: { type: DataTypes.STRING(255), allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  eId: { type: DataTypes.UUID, allowNull: false },
  expiresAt: { type: DataTypes.DATE, allowNull: false },
  createdAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  updatedAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }
}

SequelizePendingInvitationModel.init(pendingInvitationColumns, {
  sequelize,
  modelName: 'PendingInvitation',
  tableName: PENDING_INVITATION_TABLE,
  freezeTableName: true,
  timestamps: true,
  indexes: [
    { unique: true, fields: ['idStore', 'eId'] },
    { fields: ['email'] }
  ]
})
