import { SequelizeUserSecurityRepository } from '../repositories/sequelize-user-security.repository'

const repository = new SequelizeUserSecurityRepository()

const TTL_MS = 3_000

const cache = new Map<string, { version: number, at: number }>()

/**
 * Current auth version of a user (tokens carry it as `av`). Short cache to
 * avoid a query per request; bumps in this process invalidate it at once.
 */
export const currentAuthVersion = async (userId: string): Promise<number> => {
  const hit = cache.get(userId)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.version

  const version = (await repository.get(userId)).authVersion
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
