import { makeExecutableSchema } from '@graphql-tools/schema'

import resolvers from '../resolvers'
import { typeDefs } from '../typeDefs'

/** The server builds this exact schema at boot: a syntax error in any .gql must fail here, not in `npm run dev`. */
describe('GraphQL schema', () => {
  it('compila con todos los typeDefs y resolvers', () => {
    const schema = makeExecutableSchema({ typeDefs, resolvers: resolvers as never })
    const query = schema.getQueryType()!.getFields()
    expect(Object.keys(query)).toEqual(expect.arrayContaining(['getTodaySales', 'getSalesIndicators', 'getFinancialActivity']))
    const storeOrders = schema.getType('StoreOrders') as unknown as { getFields(): Record<string, unknown> }
    expect(Object.keys(storeOrders.getFields())).toEqual(expect.arrayContaining(['settlement', 'cancellationSummary', 'refundSummary']))
  })

  it('expone la mesa de la venta (fase 1 de mesas)', () => {
    const schema = makeExecutableSchema({ typeDefs, resolvers: resolvers as never })
    const fields = (schema.getType('StoreOrders') as unknown as { getFields(): Record<string, unknown> }).getFields()
    expect(Object.keys(fields)).toEqual(expect.arrayContaining(['tableId', 'tableSessionId', 'table']))
    const list = schema.getQueryType()!.getFields().getAllSalesStore
    expect(list.args.map(arg => arg.name)).toContain('tableId')
    const register = schema.getMutationType()!.getFields().registerSalesStore
    expect(register.args.map(arg => arg.name)).toEqual(expect.arrayContaining(['tableId', 'tableSessionId', 'expectedTableSessionVersion']))
  })
})
