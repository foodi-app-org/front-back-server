import { Op } from 'sequelize'

import type {
  RecoveryChallengeRecord,
  RecoveryChallengeRepository
} from '../../domain/repositories/password-recovery.repository'
import { SequelizePasswordRecoveryChallengeModel } from '../db/sequelize/models/sequelize-password-recovery.model'

/** Rows expired for longer than this are deleted when a new one is created. */
const PURGE_AFTER_MS = 24 * 60 * 60 * 1000

export class SequelizePasswordRecoveryRepository implements RecoveryChallengeRepository {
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

  async consume (id: string, now: Date): Promise<boolean> {
    const [count] = await this.model().update(
      { consumedAt: now },
      { where: { id, consumedAt: null, expiresAt: { [Op.gt]: now } } }
    )
    return count === 1
  }
}
