import { QueryInterface, QueryTypes } from 'sequelize'

import { LogWarning } from '../../../../../../../shared/utils/logger.utils'
import { PRODUCT_SUB_OPTIONAL_EXTRA } from '../../models/sequelize-product-sub-optional-extra.model'
import { PRODUCT_SUB_OPTIONAL_EXTRA_SOLD_MODEL } from '../../models/sequelize-product-sub-optional-extra-sold.model'

/**
 * Repara los comercios creados con la FK inválida `exCodeOptionExtra -> public.products_optional_extras(code)`
 * (la inyectaba una asociación de Sequelize sin `constraints: false`; `code` no es único y el padre está en
 * otro schema, así que SQLite fallaba con "foreign key mismatch" en cada escritura).
 *
 * Solo SQLite: ahí el tenant son tablas `<tenant>.<tabla>` y la FK quedó escrita en el DDL. En Postgres esa FK
 * nunca pudo crearse. SQLite no permite quitar una FK con ALTER, así que la tabla se reconstruye copiando los
 * datos. Idempotente: si la tabla ya no tiene la FK no hace nada.
 */
const INVALID_FK = /\s+REFERENCES\s+`public\.products_optional_extras`\s*\(\s*`code`\s*\)(\s+ON\s+(?:DELETE|UPDATE)\s+(?:CASCADE|SET NULL|SET DEFAULT|NO ACTION|RESTRICT))*/i
const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`
const repairTable = async (queryInterface: QueryInterface, name: string): Promise<void> => {
  const sequelize = queryInterface.sequelize
  const [table] = await sequelize.query<{ sql: string | null }>(
    'SELECT sql FROM sqlite_master WHERE type = \'table\' AND name = :name',
    { replacements: { name }, type: QueryTypes.SELECT }
  )
  const sql = table?.sql

  if (!sql || !INVALID_FK.test(sql)) return

  const indexes = await sequelize.query<{ sql: string }>(
    'SELECT sql FROM sqlite_master WHERE type = \'index\' AND tbl_name = :name AND sql IS NOT NULL',
    { replacements: { name }, type: QueryTypes.SELECT }
  )
  const temp = `${name}__repair`
  const rebuilt = sql.replace(INVALID_FK, '').replace(`\`${name}\``, `\`${temp}\``)

  // `PRAGMA foreign_keys` no llega a la conexión de la transacción de Sequelize: se difieren las FK DENTRO de la
  // misma transacción (se revisan al commit). Si hay filas huérfanas de la FK válida el commit falla y todo se
  // revierte: la reparación es best-effort (tabla intacta, aviso en el log) para no bloquear el arranque del tenant.
  try {
    await sequelize.transaction(async transaction => {
      await sequelize.query('PRAGMA defer_foreign_keys = ON', { transaction })
      await sequelize.query(`DROP TABLE IF EXISTS ${quote(temp)}`, { transaction })
      await sequelize.query(rebuilt, { transaction })
      await sequelize.query(`INSERT INTO ${quote(temp)} SELECT * FROM ${quote(name)}`, { transaction })
      const [before] = await sequelize.query<{ n: number }>(`SELECT count(*) AS n FROM ${quote(name)}`, { type: QueryTypes.SELECT, transaction })
      const [after] = await sequelize.query<{ n: number }>(`SELECT count(*) AS n FROM ${quote(temp)}`, { type: QueryTypes.SELECT, transaction })

      if (Number(before?.n) !== Number(after?.n)) throw new Error(`Repair of ${name} copied ${after?.n} of ${before?.n} rows`)
      await sequelize.query(`DROP TABLE ${quote(name)}`, { transaction })
      await sequelize.query(`ALTER TABLE ${quote(temp)} RENAME TO ${quote(name)}`, { transaction })
      for (const index of indexes) await sequelize.query(index.sql, { transaction })
    })
  } catch (error) {
    LogWarning(`[repair-sub-optional-code-fk] ${name} no se reparó (queda sin cambios): ${error instanceof Error ? error.message : String(error)}`)
  }
}

export const up = async (
  queryInterface: QueryInterface,
  schemaName: string
): Promise<void> => {
  if (queryInterface.sequelize.getDialect() !== 'sqlite') return
  for (const table of [PRODUCT_SUB_OPTIONAL_EXTRA, PRODUCT_SUB_OPTIONAL_EXTRA_SOLD_MODEL]) {
    await repairTable(queryInterface, `${schemaName}.${table}`)
  }
}

/** No se restaura la FK inválida. */
export const down = async (): Promise<void> => {}
