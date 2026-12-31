import { Sequelize } from 'sequelize'

import {
  DEFAULT_SECURITY_STATE,
  type UserSecurityRepository,
  type UserSecurityState
} from '../../domain/repositories/user-security.repository'
import { SequelizeUserSecurityModel } from '../db/sequelize/models/sequelize-auth-security.models'

export class SequelizeUserSecurityRepository implements UserSecurityRepository {
  private model () {
    return SequelizeUserSecurityModel.schema('public')
  }

  /** Creates the row on first write (legacy users have none). */
  private async ensure (userId: string): Promise<void> {
    await this.model().findOrCreate({ where: { userId }, defaults: { userId, authVersion: 0 } })
  }

  async get (userId: string): Promise<UserSecurityState> {
    const row = await this.model().findOne({ where: { userId }, raw: true }) as UserSecurityState | null

    if (!row) return { ...DEFAULT_SECURITY_STATE }

    return {
      authVersion: Number(row.authVersion) || 0,
      passwordSetAt: row.passwordSetAt ? new Date(row.passwordSetAt) : null,
      emailVerifiedAt: row.emailVerifiedAt ? new Date(row.emailVerifiedAt) : null
    }
  }

  async bumpAuthVersion (userId: string): Promise<number> {
    await this.ensure(userId)
    // Single UPDATE: concurrent bumps never lose an increment.
    await this.model().update(
      { authVersion: Sequelize.literal('"authVersion" + 1') as unknown as number },
      { where: { userId } }
    )

    return (await this.get(userId)).authVersion
  }

  async markPasswordSet (userId: string, at: Date): Promise<void> {
    await this.ensure(userId)
    await this.model().update({ passwordSetAt: at }, { where: { userId } })
  }

  async markEmailVerified (userId: string, at: Date): Promise<void> {
    await this.ensure(userId)
    await this.model().update({ emailVerifiedAt: at }, { where: { userId, emailVerifiedAt: null } })
  }

  async clearPassword (userId: string): Promise<void> {
    await this.ensure(userId)
    await this.model().update({ passwordSetAt: null }, { where: { userId } })
  }
}
