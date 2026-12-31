import {
  Op, Sequelize, type Transaction
} from 'sequelize'

import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import connect from '../../../../shared/infrastructure/db/sequelize/sequelize.connect'
import type { PasswordResetRepository } from '../../domain/repositories/password-reset.repository'
import {
  SequelizePasswordResetModel,
  SequelizeUserSecurityModel
} from '../db/sequelize/models/sequelize-auth-security.models'
import { SequelizeRefreshTokenModel } from '../db/sequelize/models/sequelize-refresh-token.model'

export class SequelizePasswordResetRepository implements PasswordResetRepository {
  private resets () {
    return SequelizePasswordResetModel.schema('public')
  }

  async issue ({ userId, tokenHash, expiresAt, requestIp, provesEmail = true }: { userId: string, tokenHash: string, expiresAt: Date, requestIp: string | null, provesEmail?: boolean }, outer?: Transaction): Promise<void> {
    const write = async (transaction: Transaction): Promise<void> => {
      await this.resets().update(
        { usedAt: new Date() },
        { where: { userId, usedAt: null }, transaction }
      )
      await this.resets().create({ userId, tokenHash, expiresAt, requestIp, provesEmail } as never, { transaction })
    }

    await (outer ? write(outer) : connect().transaction(write))
  }

  async isUsable (tokenHash: string, now: Date): Promise<boolean> {
    const row = await this.resets().findOne({
      attributes: ['id'],
      where: { tokenHash, usedAt: null, expiresAt: { [Op.gt]: now } }
    })

    return Boolean(row)
  }

  async consumeAndReset ({ tokenHash, passwordHash, now }: { tokenHash: string, passwordHash: string, now: Date }) {
    return await connect().transaction(async transaction => {
      const row = await this.resets().findOne({
        where: { tokenHash, usedAt: null, expiresAt: { [Op.gt]: now } },
        transaction
      })

      if (!row) return null

      // Conditional update: a concurrent request consuming the same token
      // affects 0 rows and gets null (single use under races).
      const [consumed] = await this.resets().update(
        { usedAt: now },
        { where: { id: row.id, usedAt: null }, transaction }
      )

      if (consumed !== 1) return null

      const userId = row.userId

      await models.User.schema('public').update({ password: passwordHash } as never, { where: { id: userId }, transaction })

      const security = SequelizeUserSecurityModel.schema('public')
      const [previous] = await security.findOrCreate({ where: { userId }, defaults: { userId, authVersion: 0 }, transaction })
      const hadPassword = Boolean(previous.get('passwordSetAt'))

      await security.update(
        {
          passwordSetAt: now,
          // Only a token that reached the person by e-mail proves the e-mail.
          ...(row.provesEmail ? { emailVerifiedAt: now } : {}),
          authVersion: Sequelize.literal('"authVersion" + 1') as unknown as number
        },
        { where: { userId }, transaction }
      )

      // Every other pending link of the user dies with this reset.
      await this.resets().update({ usedAt: now }, { where: { userId, usedAt: null }, transaction })

      await SequelizeRefreshTokenModel.schema('public').update(
        { revokedAt: now, revokedReason: 'password_change' },
        { where: { userId, revokedAt: null }, transaction }
      )

      const updated = await security.findOne({ where: { userId }, transaction, raw: true }) as { authVersion: number } | null

      return { userId, authVersion: Number(updated?.authVersion ?? 0), hadPassword }
    })
  }
}
