import { SequelizeUserModel } from '../../../user/infrastructure/db/sequelize/models/sequelize-user.model'
import { SequelizeUserSecurityRepository } from '../repositories/sequelize-user-security.repository'

const repository = new SequelizeUserSecurityRepository()
const TTL_MS = 3_000
/** Auth version of a user that does not exist: no token can carry it (valid ones are >= 0, malformed -1). */
const MISSING_USER = -2
const cache = new Map<string, { version: number, at: number }>()

/**
 * Current auth version of a user (tokens carry it as `av`). Short cache to
 * avoid a query per request; bumps in this process invalidate it at once.
 */
export const currentAuthVersion = async (userId: string): Promise<number> => {
  const hit = cache.get(userId)

  if (hit && Date.now() - hit.at < TTL_MS) return hit.version

  let version = (await repository.get(userId)).authVersion

  // Version 0 is also what a missing security row yields: confirm the user exists, otherwise a valid
  // signature for a user that is gone (database reset or restore with the same signing key) would
  // authenticate and every store request would fail with «No perteneces a este comercio».
  if (version === 0 && !(await SequelizeUserModel.schema('public').findByPk(userId, { attributes: ['id'] }))) {
    version = MISSING_USER
  }
  cache.set(userId, { version, at: Date.now() })
  if (cache.size > 10_000) cache.clear()

  return version
}

export const forgetAuthVersion = (userId: string): void => {
  cache.delete(userId)
}

/** Tokens issued before versioning have no `av`: they belong to version 0. */
export const tokenAuthVersion = (claims: { av?: unknown }): number => {
  const value = Number(claims?.av ?? 0)

  return Number.isInteger(value) && value >= 0 ? value : -1
}
