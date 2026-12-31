import type { Sequelize } from 'sequelize'

/** Sequelize 6.37: sus subconsultas de describeTable omiten el esquema de comentarios y enums. */
export const scopePostgresDescription = (sql: string): string => sql
  .replace('c.table_name=st.relname)', 'c.table_name=st.relname AND c.table_schema=st.schemaname)')
  .replace('WHERE t.typname=c.udt_name)', 'WHERE t.typname=c.udt_name AND t.typnamespace=(SELECT oid FROM pg_catalog.pg_namespace WHERE nspname=c.udt_schema))')

/** Adaptador local: corrige la introspección sin modificar node_modules ni los datos de los tenants. */
export const installPostgresSchemaIntrospection = (db: Sequelize): void => {
  if (db.getDialect() !== 'postgres') return
  const generator = db.getQueryInterface().queryGenerator as unknown as { describeTableQuery: (...args: unknown[]) => string }
  const describe = generator.describeTableQuery.bind(generator)

  generator.describeTableQuery = (...args) => scopePostgresDescription(describe(...args))
}
