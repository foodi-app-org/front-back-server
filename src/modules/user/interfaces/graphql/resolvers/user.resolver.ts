import { GraphQLResolveInfo } from 'graphql'

import { GraphQLContext } from '../../../../../shared/types/context'
import { RolesServicesTenantFactory } from '../../../../roles/main/factories/roles-services.factory'
import { UserServices, UserServicesTenantFactory } from '../../../main/factories/user-services.factory'
import { CreateUserInput } from '../inputs'

export const userResolvers = {
  Type: {
    User: {
      role: async (
        parent: { idRole?: string },
        _args: unknown,
        context: GraphQLContext,
        _info: GraphQLResolveInfo
      ) => {
        try {
          const services = RolesServicesTenantFactory(context.restaurant ?? '')
          // The effective role comes from the membership in the active store,
          // not from the legacy users.idRole column.
          const idRole = context.access?.role?.idRole ?? (context.access ? null : parent?.idRole)

          if (!idRole) return null
          const role = await services.findById(idRole)

          return role
        } catch (error) {
          console.error('Error resolving user role:', error)

          return null
        }
      }
    }
  },
  Query: {
    // Only the signed-in user: looking up other accounts by id or email exposed their data.
    getUser: async (_: GraphQLResolveInfo, _args: unknown, context: GraphQLContext) => {
      if (!context.User?.id) return null

      return await UserServicesTenantFactory(context.restaurant ?? '').findById.execute(context.User.id)
    }
  },
  Mutation: {
    createUser: async (_: GraphQLResolveInfo, args: { input: CreateUserInput }) => {
      const {
        name,
        email,
        password
      } = args.input

      return await UserServices.create.execute(name, email, password)
    }
  }
}
