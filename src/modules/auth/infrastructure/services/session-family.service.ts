import { Op } from 'sequelize'

import { SequelizeRefreshTokenModel } from '../db/sequelize/models/sequelize-refresh-token.model'

export async function isSessionFamilyActive(userId: string, familyId: unknown): Promise<boolean> {
  if (typeof familyId !== 'string' || !familyId) return false
  const now = new Date()
  const row = await SequelizeRefreshTokenModel.schema('public').findOne({
    attributes: ['id'],
    where: {
      userId, familyId, revokedAt: null,
      expiresAt: { [Op.gt]: now }, absoluteExpiresAt: { [Op.gt]: now }
    }
  })

  return Boolean(row)
}
