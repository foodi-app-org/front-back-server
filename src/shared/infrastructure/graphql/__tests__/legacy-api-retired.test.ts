import fs from 'node:fs'
import path from 'node:path'

import { makeExecutableSchema } from '@graphql-tools/schema'

import resolvers from '../resolvers'
import { typeDefs } from '../typeDefs'

/**
 * R3.05: el servidor legado (`src/app.js` + `src/api/lib` GraphQL) se retiró.
 * El schema servido por `server.ts` no debe exponer sus operaciones (que
 * devolvían 0 o error) ni sus tipos sin resolver (`bills`, `Iva`, `suppliers`).
 */
describe('Schema sin el legado src/api (R3.05)', () => {
  const schema = makeExecutableSchema({ typeDefs, resolvers })
  const queryFields = Object.keys(schema.getQueryType()?.getFields() ?? {})
  const mutationFields = Object.keys(schema.getMutationType()?.getFields() ?? {})

  it.each([
    'getAllSalesStoreTotal',
    'getAllSalesStoreStatistic'
  ])('no expone la query legada %s', field => {
    expect(queryFields).not.toContain(field)
  })

  it('no expone la mutation legada changePPStateOrder', () => {
    expect(mutationFields).not.toContain('changePPStateOrder')
  })

  it.each(['Bill', 'IBill', 'Supplier', 'ISupplier', 'IVA', 'IIVA'])(
    'no registra el tipo legado sin resolver %s',
    typeName => {
      expect(schema.getType(typeName)).toBeUndefined()
    }
  )

  it('getAllSalesStore queda servido por un único resolver (módulo status_order)', () => {
    expect(queryFields.filter(f => f === 'getAllSalesStore')).toHaveLength(1)
    expect(typeof (resolvers as { Query: Record<string, unknown> }).Query.getAllSalesStore).toBe('function')
  })

  it('"main" del paquete apunta al entry real que arranca "start"', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../../../../package.json'), 'utf8')
    ) as { main: string, scripts: { start: string } }

    expect(pkg.main).toBe('build/server.js')
    expect(pkg.scripts.start).toContain(pkg.main)
  })
})
