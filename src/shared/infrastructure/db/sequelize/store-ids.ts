import { models } from './orm/models'

/**
 * Ids of every store. Goes through the model so the table name resolves per
 * dialect ("public"."stores" in Postgres, "public.stores" in SQLite).
 */
export async function listStoreIds (): Promise<string[]> {
  const rows = await models.Store.schema('public').findAll({ attributes: ['idStore'], raw: true }) as unknown as Array<{ idStore?: string | null }>

  return rows.map(r => r.idStore).filter((id): id is string => Boolean(id)).map(String)
}
