import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'

type Row = Record<string, unknown> | null

const findByPk = async (model: { schema: (s: string) => { findByPk: (id: string, o?: object) => Promise<unknown> } }, id?: string | null): Promise<Row> => {
  const key = String(id ?? '').trim()

  if (!key) return null
  const row = await model.schema(MigrationFolder.Public).findByPk(key, { raw: true })

  return (row as Row) ?? null
}
/**
 * Departments are referenced by their DANE code (`code_dId`, e.g. "05") from
 * stores and cities, not by their primary key: look the code up first.
 */
const findDepartment = async (id?: string | null): Promise<Row> => {
  const key = String(id ?? '').trim()

  if (!key) return null
  const model = models.Departments as unknown as { schema: (s: string) => { findOne: (o: object) => Promise<unknown> } }
  const byCode = await model.schema(MigrationFolder.Public).findOne({ where: { code_dId: key }, raw: true })

  return (byCode as Row) ?? findByPk(models.Departments as never, key)
}

/**
 * Single-row lookups of the geographic catalog (public schema), used to
 * resolve the `city`, `department` and `pais` fields of a store from the ids
 * it stores (ctId, dId, cId).
 */
export const LocationLookup = {
  city: (ctId?: string | null) => findByPk(models.Cities as never, ctId),
  department: (dId?: string | null) => findDepartment(dId),
  country: (cId?: string | null) => findByPk(models.Countries as never, cId)
}
