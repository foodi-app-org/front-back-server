import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { getTenantName } from '@shared/utils/tenant.utils'
import { Op } from 'sequelize'

/** Catalog row of a tab line's product (ProductFood parent) plus its category name. */
export type SessionProductRow = Record<string, unknown> & {
  pId: string
  carProId?: string | null
  categoryName: string | null
  /** Pre-resolved TagsProduct (ProductFood.getOneTags uses it instead of one query per line). */
  getOneTags?: Record<string, unknown> | null
}

interface Pending {
  pId: string
  resolve: (row: SessionProductRow | null) => void
  reject: (error: unknown) => void
}

export interface SessionProductLoader {
  load: (pId: string) => Promise<SessionProductRow | null>
}

/** Reads the products (and their category names and tags) of a batch of ids in three queries. */
export const fetchSessionProducts = async (storeId: string, pIds: readonly string[]): Promise<Map<string, SessionProductRow>> => {
  const tenant = getTenantName(storeId)
  const ids = [...new Set(pIds)]

  if (ids.length === 0) return new Map()
  // Inactive products are returned too: an old line still shows what was sold.
  const rows = await models.Product.schema(tenant).findAll({ where: { pId: { [Op.in]: ids } }, raw: true }) as unknown as Array<Record<string, unknown>>
  const idsOf = (key: string) => [...new Set(rows.map(row => row[key]).filter((id): id is string => typeof id === 'string' && id !== ''))]
  const categoryIds = idsOf('carProId')
  const tagIds = idsOf('tgId')
  const [categories, tags]: [Array<{ carProId: string, pName: string }>, Array<Record<string, unknown>>] = await Promise.all([
    categoryIds.length === 0
      ? []
      : models.CategoryProduct.schema(tenant).findAll({ where: { carProId: { [Op.in]: categoryIds } }, attributes: ['carProId', 'pName'], raw: true }) as unknown as Promise<Array<{ carProId: string, pName: string }>>,
    // Same filter as the tags getOne (tgId + idStore), batched.
    tagIds.length === 0
      ? []
      : models.TagProduct.schema(tenant).findAll({ where: { tgId: { [Op.in]: tagIds }, idStore: storeId }, raw: true }) as unknown as Promise<Array<Record<string, unknown>>>
  ])
  const categoryName = new Map(categories.map(category => [String(category.carProId), String(category.pName)]))
  const tagById = new Map(tags.map(tag => [String(tag.tgId), tag]))

  return new Map(rows.map(row => {
    const carProId = typeof row.carProId === 'string' ? row.carProId : null
    const tgId = typeof row.tgId === 'string' ? row.tgId : null

    return [String(row.pId), {
      ...row,
      pId: String(row.pId),
      carProId,
      categoryName: carProId ? categoryName.get(carProId) ?? null : null,
      getOneTags: tgId ? tagById.get(tgId) ?? null : null
    }]
  }))
}

const loaders = new WeakMap<object, SessionProductLoader>()

/**
 * Per-request loader: every `TableSessionItem.product` resolved in the same tick is read in ONE
 * batch (no N+1 on a tab with many lines), and a product repeated in several lines is read once.
 * @param context GraphQL context of the request (the cache lives as long as it).
 * @param storeId Store of the authenticated session.
 */
export const sessionProductLoader = (
  context: object,
  storeId: string,
  fetch: typeof fetchSessionProducts = fetchSessionProducts
): SessionProductLoader => {
  const cached = loaders.get(context)

  if (cached) return cached

  const results = new Map<string, Promise<SessionProductRow | null>>()
  let queue: Pending[] = []
  const flush = async (): Promise<void> => {
    const batch = queue

    queue = []
    try {
      const rows = await fetch(storeId, batch.map(entry => entry.pId))

      for (const entry of batch) entry.resolve(rows.get(entry.pId) ?? null)
    } catch (error) {
      // A failed batch must not stay cached: the next request retries.
      for (const entry of batch) { results.delete(entry.pId); entry.reject(error) }
    }
  }
  const loader: SessionProductLoader = {
    load: (pId: string) => {
      const existing = results.get(pId)

      if (existing) return existing
      const promise = new Promise<SessionProductRow | null>((resolve, reject) => {
        queue.push({ pId, resolve, reject })
        if (queue.length === 1) setTimeout(() => { void flush() }, 0)
      })

      results.set(pId, promise)

      return promise
    }
  }

  loaders.set(context, loader)

  return loader
}
