import {
 col, fn, UniqueConstraintError,where
} from 'sequelize'
import { v4 as uuidv4 } from 'uuid'

import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import type {
  AccountRecord,
  AccountRepository,
  IdentityLink,
  IdentityRepository
} from '../../domain/repositories/account.repository'
import { SequelizeUserIdentityModel } from '../db/sequelize/models/sequelize-auth-security.models'

const toAccount = (row: { id: string, name?: string | null, email: string, password?: string | null } | null): AccountRecord | null =>
  row ? { id: row.id, name: row.name ?? '', email: row.email, password: row.password ?? null } : null

export class SequelizeAccountRepository implements AccountRepository {
  private model () {
    return models.User.schema('public')
  }

  async findById (id: string): Promise<AccountRecord | null> {
    return toAccount(await this.model().findOne({ where: { id }, raw: true }) as never)
  }

  async findByEmail (email: string): Promise<AccountRecord | null> {
    const normalized = email.trim().toLowerCase()

    if (!normalized) return null

    return toAccount(await this.model().findOne({
      where: where(fn('lower', col('email')), normalized),
      raw: true
    }) as never)
  }

  async create ({ name, email, passwordHash }: { name: string, email: string, passwordHash: string }): Promise<AccountRecord> {
    const now = new Date()
    const id = uuidv4()

    await this.model().create({ id, name, email: email.trim().toLowerCase(), password: passwordHash, createdAt: now, updatedAt: now } as never)

    return { id, name, email: email.trim().toLowerCase(), password: passwordHash }
  }

  async updatePasswordHash (id: string, passwordHash: string): Promise<void> {
    await this.model().update({ password: passwordHash } as never, { where: { id } })
  }
}

export class SequelizeIdentityRepository implements IdentityRepository {
  private model () {
    return SequelizeUserIdentityModel.schema('public')
  }

  async findBySubject (provider: string, subject: string): Promise<IdentityLink | null> {
    const row = await this.model().findOne({ where: { provider, subject }, raw: true }) as IdentityLink | null

    return row ? { userId: row.userId, provider: row.provider, subject: row.subject } : null
  }

  async link (input: IdentityLink & { email: string | null }): Promise<IdentityLink> {
    try {
      await this.model().create(input as never)

      return { userId: input.userId, provider: input.provider, subject: input.subject }
    } catch (error) {
      if (error instanceof UniqueConstraintError) {
        const existing = await this.findBySubject(input.provider, input.subject)

        if (existing) return existing
      }
      throw error
    }
  }
}
