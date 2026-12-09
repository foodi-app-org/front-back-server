/** @jest-environment node */
import { buildASTSchema, GraphQLObjectType } from 'graphql'

import { typeDefs } from '../../../shared/infrastructure/graphql/typeDefs'

/**
 * El comprobante (PDF y ticket) se construye con `financials.settlement`, `deliveryVerified` y `deliveryIssues`.
 * El mapper los devuelve, pero GraphQL solo entrega lo declarado en el schema: sin estos campos el comprobante
 * siempre fallaba con "No hay distribución financiera registrada".
 */
describe('SaleFinancials expone el reparto financiero del comprobante', () => {
  const schema = buildASTSchema(typeDefs as never, { assumeValidSDL: true })
  const fields = (name: string): string[] => Object.keys((schema.getType(name) as GraphQLObjectType).getFields())

  it('SaleFinancials declara settlement, deliveryVerified y deliveryIssues', () => {
    expect(fields('SaleFinancials')).toEqual(expect.arrayContaining(['settlement', 'deliveryVerified', 'deliveryIssues']))
  })

  it('SaleFinancialSettlement declara todos los campos que calcula exact-cart-totals', () => {
    expect(fields('SaleFinancialSettlement').sort()).toEqual([
      'classification', 'checkoutTotal', 'currency', 'customerFee', 'customerTotal', 'deliveryRevenue', 'externalCharge',
      'merchandiseNet', 'merchantCost', 'merchantRevenue', 'mode', 'policyVersion', 'posCharge', 'thirdPartyPayable', 'tip'
    ].sort())
  })
})
