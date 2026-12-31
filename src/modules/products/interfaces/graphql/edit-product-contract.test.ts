/** @jest-environment node */
import {
 buildASTSchema, GraphQLObjectType, parse, validate
} from 'graphql'

import { typeDefs } from '../../../../shared/infrastructure/graphql/typeDefs'

/** Lo que las pantallas piden de cada respuesta debe existir en el esquema: un campo de más rechaza TODA la operación. */
describe('Contrato de productos, complementos y recetas', () => {
  const schema = buildASTSchema(typeDefs as never, { assumeValidSDL: true })

  it.each([
    'mutation ($input: InputProductFood) { editProductFoods(input: $input) { success message code errors { path message type } } }',
    'mutation ($id: ID, $state: Int, $confirm: Boolean) { deleteExtraProduct(id: $id, state: $state, confirmOpenAccounts: $confirm) { success message errors { type message } } }',
    'mutation ($id: ID!, $lines: [RecipeLineInput!]!, $v: Int) { saveProductRecipe(productId: $id, lines: $lines, expectedVersion: $v) { success message code recipe { version } } }',
    'mutation ($id: ID!, $v: Int) { removeProductRecipe(productId: $id, expectedVersion: $v) { success message code } }',
    'query { getManagedUnitsInStock { data { id stock reservedStock blockedStock availableStock shortageStock product { pId blockedStock } } } }',
    'query ($id: ID!) { inventoryCommitmentLocator(unitType: "PRODUCT", unitId: $id) { onHand reserved held available } }'
  ])('%s', source => {
    expect(validate(schema, parse(source)).map(error => error.message)).toEqual([])
  })

  it('los argumentos nuevos son opcionales: un cliente anterior sigue funcionando', () => {
    const fields = (schema.getType('Mutation') as GraphQLObjectType).getFields()
    const optional = (name: string, arg: string) => String(fields[name].args.find(item => item.name === arg)?.type)

    expect([optional('saveProductRecipe', 'expectedVersion'), optional('removeProductRecipe', 'expectedVersion'), optional('deleteExtraProduct', 'confirmOpenAccounts')]).toEqual(['Int', 'Int', 'Boolean'])
  })
})
