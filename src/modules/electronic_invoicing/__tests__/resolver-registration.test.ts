import resolvers from '../../../shared/infrastructure/graphql/resolvers'
import { electronicInvoicingResolvers } from '../interfaces/graphql/electronic-invoicing.resolver'

// El registro central enumera los tipos a mano: uno omitido deja nulos sus campos obligatorios y borra el objeto entero.
it.each(Object.keys(electronicInvoicingResolvers).filter(type => !['Query', 'Mutation'].includes(type)))('registra el tipo %s', type => {
  expect((resolvers as unknown as Record<string, unknown>)[type]).toBe((electronicInvoicingResolvers as unknown as Record<string, unknown>)[type])
})
