import { scopePostgresDescription } from './postgres-schema-introspection'
it('limita comentarios y enums al esquema de cada columna', () => {
  const sql = 'WHERE c.ordinal_position=pgd.objsubid AND c.table_name=st.relname) WHERE t.typname=c.udt_name)'
  const scoped = scopePostgresDescription(sql)

  expect(scoped).toContain('c.table_schema=st.schemaname')
  expect(scoped).toContain('nspname=c.udt_schema')
  expect(scopePostgresDescription(scoped)).toBe(scoped)
})
