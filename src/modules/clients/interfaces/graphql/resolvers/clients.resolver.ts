import { validateClientProfile } from '@modules/clients/application/use-cases/client-profile.input'
import type { ClientResult } from '@modules/clients/application/use-cases/client-result'
import { Clients, ClientStatusCounts } from '@modules/clients/domain'
import { ClientServicesTenantFactory } from '@modules/clients/main/factories/roles-services.factory'
import { LogDanger } from '@shared/utils/logger.utils'
import { GraphQLResolveInfo } from 'graphql'

import { GraphQLContext } from '../../../../../shared/types/context'

/** Registra el detalle en el servidor y responde sin exponer SQL ni trazas al cliente. */
const internalFailure = (operation: string, error: unknown): Error => {
  LogDanger(`clients.${operation}: ${error instanceof Error ? error.message : String(error)}`)

  return new Error('No fue posible procesar la solicitud de clientes')
}

/** Forma pública (contrato GraphQL existente: ClientAddress, createAt, updateAt). */
export interface ClientView {
  cliId: string
  idStore: string | null
  idUser: string | null
  clState: number
  clientNumber: string | null
  ClientAddress: string | null
  ccClient: string | null
  gender: number
  clientLastName: string | null
  clientName: string | null
  default: boolean | null
  createAt: Date
  updateAt: Date
}

/** Traduce la entidad persistida al contrato GraphQL. */
export const toClientView = (client: Clients): ClientView => {
  const row = client as unknown as {
    cliId: string
    idStore: string | null
    idUser: string | null
    clState: number
    clientNumber: string | null
    clientAddress: string | null
    ccClient: string | null
    gender: number
    clientLastName: string | null
    clientName: string | null
    default: boolean | null
    createdAt: Date
    updatedAt: Date
  }

  return {
    cliId: row.cliId,
    idStore: row.idStore,
    idUser: row.idUser,
    clState: row.clState,
    clientNumber: row.clientNumber,
    ClientAddress: row.clientAddress,
    ccClient: row.ccClient,
    gender: row.gender,
    clientLastName: row.clientLastName,
    clientName: row.clientName,
    default: row.default,
    createAt: row.createdAt,
    updateAt: row.updatedAt
  }
}

interface ClientInputArgs {
  cliId?: string
  clientName?: string | null
  clientLastName?: string | null
  ClientAddress?: string | null
  clientNumber?: string | null
  ccClient?: string | null
  gender?: number | null
  updateAt?: Date | string | null
  /** Solo alta: clave (UUID) para que un reintento no registre dos veces al cliente. */
  createKey?: string | null
}

const toMutationResponse = (result: ClientResult<Clients | undefined>) => {
  if (!result.success) {
    return { success: false, message: result.message, code: result.code, data: null }
  }

  return {
    success: true,
    message: result.message,
    code: null,
    data: result.data ? toClientView(result.data) : null
  }
}
const sessionStore = (context: GraphQLContext): string => String(context.restaurant)

export const clientResolvers = {
  Query: {
    getOneClients: async (_: unknown, args: { cliId?: string }, context: GraphQLContext) => {
      if (!args.cliId) return null
      const services = ClientServicesTenantFactory(sessionStore(context))
      const result = await services.getOne.execute(args.cliId).catch(error => { throw internalFailure('getOneClients', error) })

      return result.success ? toClientView(result.data) : null
    },

    getAllClients: async (
      _: GraphQLResolveInfo,
      args: {
        search?: string | null
        status?: string | null
        sort?: string | null
        withCounts?: boolean | null
        fromDate?: Date | string | null
        toDate?: Date | string | null
        page?: number | null
        max?: number | null
      },
      context: GraphQLContext
    ) => {
      // El idStore siempre sale de la sesión: el cliente no puede consultar otra tienda.
      const services = ClientServicesTenantFactory(sessionStore(context))
      const result = await services.list.execute({
        idStore: sessionStore(context),
        status: args.status,
        search: args.search,
        sort: args.sort,
        fromDate: args.fromDate,
        toDate: args.toDate,
        page: args.page,
        pageSize: args.max,
        withCounts: args.withCounts ?? false
      }).catch(error => { throw internalFailure('getAllClients', error) })

      if (!result.success) {
        return { success: false, message: result.message, errors: null, data: [], pagination: null, counts: null }
      }

      const { items, totalRecords, totalPages, currentPage, counts } = result.data

      return {
        success: true,
        message: 'Clients fetched successfully',
        errors: null,
        data: items.map(toClientView),
        pagination: { totalRecords, totalPages, currentPage },
        counts: counts as ClientStatusCounts | null
      }
    }
  },

  Mutation: {
    createClients: async (_: unknown, args: { input: ClientInputArgs }, context: GraphQLContext) => {
      const input = args.input ?? {}
      const validation = validateClientProfile({
        clientName: input.clientName,
        clientLastName: input.clientLastName,
        clientAddress: input.ClientAddress,
        clientNumber: input.clientNumber,
        ccClient: input.ccClient,
        gender: input.gender
      })

      if (!validation.valid) {
        return { success: false, message: validation.errors[0], code: 'VALIDATION', data: null }
      }

      const services = ClientServicesTenantFactory(sessionStore(context))

      try {
        const created = await services.create.execute({
          idStore: sessionStore(context),
          idUser: null,
          clState: 1,
          gender: validation.value.gender,
          clientAddress: validation.value.clientAddress,
          clientNumber: validation.value.clientNumber,
          clientName: validation.value.clientName,
          clientLastName: validation.value.clientLastName,
          ccClient: validation.value.ccClient
        } as unknown as Clients, input.createKey)

        if (!created.success) return { success: false, message: created.message, code: created.code, data: null }

        return {
          success: true,
          message: created.message,
          errors: null,
          data: created.data ? toClientView(created.data) : null
        }
      } catch (error) {
        LogDanger(`clients.createClients: ${error instanceof Error ? error.message : String(error)}`)

        return { success: false, message: 'No fue posible registrar el cliente', code: 'UNEXPECTED', data: null }
      }
    },

    editOneClient: async (_: unknown, args: { input: ClientInputArgs }, context: GraphQLContext) => {
      const input = args.input ?? {}

      if (!input.cliId) {
        return { success: false, message: 'Cliente no encontrado', code: 'NOT_FOUND', data: null }
      }
      const services = ClientServicesTenantFactory(sessionStore(context))
      const result = await services.update.execute(sessionStore(context), String(input.cliId), {
        clientName: input.clientName,
        clientLastName: input.clientLastName,
        clientAddress: input.ClientAddress,
        clientNumber: input.clientNumber,
        ccClient: input.ccClient,
        gender: input.gender,
        expectedUpdatedAt: input.updateAt
      }).catch(error => { throw internalFailure('editOneClient', error) })

      return toMutationResponse(result as ClientResult<Clients | undefined>)
    },

    setClientStatus: async (_: unknown, args: { cliId: string, clState: number }, context: GraphQLContext) => {
      const services = ClientServicesTenantFactory(sessionStore(context))
      const result = await services.setStatus.execute(sessionStore(context), String(args.cliId), args.clState)
        .catch(error => { throw internalFailure('setClientStatus', error) })

      return toMutationResponse(result as ClientResult<undefined>)
    },

    /**
     * Compatibilidad: `clState` debe ser -1 (eliminar). Para desactivar/reactivar usar setClientStatus.
     */
    deleteClient: async (_: unknown, args: { cliId?: string, clState: number }, context: GraphQLContext) => {
      if (!args.cliId) {
        return { success: false, message: 'Cliente no encontrado', code: 'NOT_FOUND', data: null }
      }
      if (args.clState !== -1) {
        return { success: false, message: 'Estado de eliminación no válido', code: 'INVALID_STATUS', data: null }
      }
      const services = ClientServicesTenantFactory(sessionStore(context))
      const result = await services.remove.execute(sessionStore(context), String(args.cliId))
        .catch(error => { throw internalFailure('deleteClient', error) })

      return toMutationResponse(result as ClientResult<undefined>)
    }
  }
}
