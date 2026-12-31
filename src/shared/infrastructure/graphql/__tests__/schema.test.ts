import { makeExecutableSchema } from '@graphql-tools/schema'

import resolvers from '../resolvers'
import { typeDefs } from '../typeDefs'

/** The server builds this exact schema at boot: a syntax error in any .gql must fail here, not in `npm run dev`. */
describe('GraphQL schema', () => {
  it('compila con todos los typeDefs y resolvers', () => {
    const schema = makeExecutableSchema({ typeDefs, resolvers: resolvers as never })
    const query = schema.getQueryType()!.getFields()

    expect(Object.keys(query)).toEqual(expect.arrayContaining(['getTodaySales', 'getSalesIndicators', 'getFinancialActivity']))
    const cashContext = schema.getType('CashManagementContext') as unknown as { getFields(): Record<string, unknown> }
    expect(cashContext.getFields()).toHaveProperty('canSpend')
    const storeOrders = schema.getType('StoreOrders') as unknown as { getFields(): Record<string, unknown> }

    expect(Object.keys(storeOrders.getFields())).toEqual(expect.arrayContaining(['settlement', 'cancellationSummary', 'refundSummary', 'saleAttendant']))
    const evidence = schema.getType('SalePaymentEvidence') as unknown as { getFields(): Record<string, { resolve?: unknown }> }

    for (const field of ['actorEmployeeId', 'actorEmployeeName', 'actorRole']) {
      expect(typeof evidence.getFields()[field]?.resolve).toBe('function')
    }
  })

  it('registra los resolvers de campo de impuestos en el mapa central (no solo en el módulo)', () => {
    const schema = makeExecutableSchema({ typeDefs, resolvers: resolvers as never })
    const resolverOf = (type: string, field: string) =>
      (schema.getType(type) as unknown as { getFields(): Record<string, { resolve?: unknown }> }).getFields()[field]?.resolve

    // Sin registro caen al resolver por defecto y devuelven null en vivo aunque el test unitario pase.
    for (const field of ['primaryActivityCode', 'primaryActivityName', 'regimeSource']) {
      expect(typeof resolverOf('StoreTaxProfile', field)).toBe('function')
    }
    expect(typeof resolverOf('ProductFood', 'taxPreview')).toBe('function')
    // R5.07: default BIEN/SERVICIO por actividad cuando el producto no lo guarda.
    expect(typeof resolverOf('ProductFood', 'itemType')).toBe('function')
    // R4.02/R4.04: la versión del perfil fiscal lee régimen/franquicia del snapshot JSON.
    for (const field of ['effectiveFrom', 'taxRegime', 'isFranchise', 'tradeName', 'previousTaxRegime']) {
      expect(typeof resolverOf('StoreTaxProfileVersion', field)).toBe('function')
    }
    expect(typeof schema.getMutationType()!.getFields().updateStoreLegalProfile?.resolve).toBe('function')
    expect(typeof schema.getMutationType()!.getFields().cancelScheduledTaxProfileVersion?.resolve).toBe('function')
    expect(typeof resolverOf('TableSessionItem', 'product')).toBe('function')
    // R7.10: mutaciones contables registradas en el mapa central.
    for (const field of ['updateAccountingMapping', 'reclassifyUnclassifiedCharges']) {
      expect(typeof schema.getMutationType()!.getFields()[field]?.resolve).toBe('function')
    }
  })

  it('R5.01/R5.04/R5.07: expone impuesto/actividad de categoría, itemType y taxReport.byActivity', () => {
    const schema = makeExecutableSchema({ typeDefs, resolvers: resolvers as never })
    const fieldsOf = (type: string) => Object.keys((schema.getType(type) as unknown as { getFields(): Record<string, unknown> }).getFields())

    expect(fieldsOf('catProducts')).toEqual(expect.arrayContaining(['taxCode', 'eaId']))
    expect(fieldsOf('catProductsWithProduct')).toEqual(expect.arrayContaining(['taxCode', 'eaId']))
    expect(fieldsOf('InputProductFood')).toContain('itemType')
    expect(fieldsOf('TaxReport')).toContain('byActivity')
    // R10.03: simulación del perfil fiscal registrada en el mapa central.
    expect(typeof schema.getQueryType()!.getFields().taxProfileImpact?.resolve).toBe('function')
    expect(fieldsOf('TaxProfileImpact')).toEqual(['total', 'changed', 'before', 'after'])
    expect(fieldsOf('TaxActivityRow')).toEqual(expect.arrayContaining(['concept', 'eaId', 'activityName', 'taxCode', 'salesBase', 'salesTax']))
    const edit = schema.getMutationType()!.getFields().editOneCategoryProduct

    expect(edit.args.map(arg => arg.name)).toEqual(expect.arrayContaining(['taxCode', 'eaId']))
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

  it('R7.01: expone stockReconciliation con resolver en el mapa central', () => {
    const schema = makeExecutableSchema({ typeDefs, resolvers: resolvers as never })

    expect(typeof schema.getQueryType()!.getFields().stockReconciliation?.resolve).toBe('function')
    const row = schema.getType('StockReconciliationRow') as unknown as { getFields(): Record<string, unknown> }

    expect(Object.keys(row.getFields())).toEqual(['pId', 'pName', 'manageStock', 'stock', 'kardex', 'difference'])
  })
})
