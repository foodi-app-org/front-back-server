import { Op, Transaction } from 'sequelize'

import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import connect from '../../../../shared/infrastructure/db/sequelize/sequelize.connect'
import {
  recoverableWith,
  type RecoveryChallengeRecord,
  type RecoveryChallengeRepository
} from '../../domain/repositories/password-recovery.repository'
import { SequelizePasswordRecoveryChallengeModel } from '../db/sequelize/models/sequelize-password-recovery.model'
import { readRecoveryCandidates } from '../services/password-recovery-directory'
import { SequelizePasswordResetRepository } from './sequelize-password-reset.repository'

/** Rows expired for longer than this are deleted when a new one is created. */
const PURGE_AFTER_MS = 24 * 60 * 60 * 1000

export class SequelizePasswordRecoveryRepository implements RecoveryChallengeRepository {
  private readonly resets = new SequelizePasswordResetRepository()

  private model () {
    return SequelizePasswordRecoveryChallengeModel.schema('public')
  }

  async create (input: {
    challengeHash: string
    userId: string
    idStore: string
    phone: string
    codeHash: string
    expiresAt: Date
    requestIp: string | null
  }): Promise<void> {
    const now = new Date()

    // Housekeeping: challenges are useless a few minutes after expiring.
    // Best effort: a failed purge must never block sending a code.
    await this.model().destroy({ where: { expiresAt: { [Op.lt]: new Date(now.getTime() - PURGE_AFTER_MS) } } }).catch(() => undefined)
    // One open challenge per account: a new code invalidates the previous one.
    await this.model().update(
      { consumedAt: now },
      { where: { userId: input.userId, consumedAt: null } }
    )
    await this.model().create({ ...input, attempts: 0 } as never)
  }

  async findByHash (challengeHash: string): Promise<RecoveryChallengeRecord | null> {
    const row = await this.model().findOne({ where: { challengeHash }, raw: true }) as RecoveryChallengeRecord | null

    return row
  }

  async reserveAttempt (id: string, max: number): Promise<number | null> {
    // Compare-and-set on `attempts`: every success moves the counter by one,
    // so concurrent callers get distinct values and at most `max` succeed.
    // A lost race retries with the new value (bounded: each loss is someone
    // else's success).
    for (let round = 0; round <= max; round++) {
      const row = await this.model().findOne({ attributes: ['attempts'], where: { id, consumedAt: null }, raw: true }) as { attempts: number } | null
      const current = Number(row?.attempts ?? max)

      if (!row || current >= max) return null
      const [count] = await this.model().update(
        { attempts: current + 1 },
        { where: { id, consumedAt: null, attempts: current } }
      )

      if (count === 1) return current + 1
    }

    return null
  }

  async lock (id: string, now: Date): Promise<void> {
    await this.model().update({ consumedAt: now }, { where: { id, consumedAt: null } })
  }

  async consume (id: string, now: Date, transaction?: Transaction): Promise<boolean> {
    const [count] = await this.model().update(
      { consumedAt: now },
      { where: { id, consumedAt: null, expiresAt: { [Op.gt]: now } }, transaction }
    )

    return count === 1
  }

  async redeem ({ challenge, now, reset }: Parameters<RecoveryChallengeRepository['redeem']>[0]): Promise<boolean> {
    const { id, userId, idStore, phone } = challenge

    // SQLite: IMMEDIATE takes the write lock before the first read, so nothing changes until the commit.
    // Postgres: the directory locks the employee row it relies on.
    return await connect().transaction({ type: Transaction.TYPES.IMMEDIATE }, async transaction => {
      const account = await models.User.schema('public').findOne({
        attributes: ['email'], where: { id: userId }, raw: true, transaction
      }) as unknown as { email: string } | null

      if (!account || !(await this.consume(id, now, transaction))) return false

      const candidates = await readRecoveryCandidates({ userId, email: account.email.trim().toLowerCase(), idStore }, transaction)

      if (recoverableWith(candidates, phone).length === 0) return false

      await this.resets.issue({ userId, ...reset }, transaction)

      return true
    })
  }
}
