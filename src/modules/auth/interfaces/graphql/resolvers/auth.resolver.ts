import { GraphQLError } from 'graphql'

import { authRateLimiter } from '../../../../../shared/infrastructure/security/rate-limiter'
import type { GraphQLContext } from '../../../../../shared/types/context'
import { GraphQLResolveInfo } from 'graphql'

import { AuthCollaborators, AuthServices } from '../../../infrastructure/services/index'
import { AuthUserInput, CreateUserInput } from '../inputs'

const clientKey = (context?: GraphQLContext): string => String(context?.req?.ip ?? 'unknown')

const limitOrThrow = async (name: string, key: string, limit: number, windowMinutes = 15): Promise<void> => {
  if (!key) return
  const result = await authRateLimiter.consume(`${name}:${key}`, limit, windowMinutes * 60_000)
  if (!result.allowed) {
    throw new GraphQLError('Demasiados intentos. Espera unos minutos e inténtalo de nuevo.', {
      extensions: { code: 'RATE_LIMITED', retryAfterSeconds: result.retryAfterSeconds }
    })
  }
}

export const authResolvers = {
  Query: {
  },
  Mutation: {
    loginUser: async (_: GraphQLResolveInfo, args: AuthUserInput, context?: GraphQLContext) => {
      const { 
        uEmail: email,
        uPassword: password
      }= args
      // Same brute-force limits as POST /api/auth/password.
      await limitOrThrow('login:ip', clientKey(context), 20)
      await limitOrThrow('login:email', String(email ?? '').trim().toLowerCase(), 8)
      return await AuthServices.loginUser.execute(String(email ?? '').trim().toLowerCase(), password)
    },
    registerUser: async (_: GraphQLResolveInfo, args: CreateUserInput, context?: GraphQLContext) => {
      const { 
        name,
        email,
        password
      } = args
      await limitOrThrow('register:ip', clientKey(context), 10, 60)
      const result = await AuthServices.createUser.execute(name, String(email ?? '').trim().toLowerCase(), password)
      if (result.user?.id) {
        await AuthCollaborators.userSecurityRepository.markPasswordSet(String(result.user.id), new Date())
      }
      return result
    }
  }
}
