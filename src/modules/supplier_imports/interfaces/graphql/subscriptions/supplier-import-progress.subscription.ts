import { GraphQLError, GraphQLID, GraphQLInt, GraphQLNonNull, GraphQLObjectType, GraphQLString } from 'graphql'
import type { PubSub } from 'graphql-subscriptions'

import { authorizeCashSubscriber } from '@modules/cash_management/infrastructure/validators/cash-access'
import { QUERY_POLICIES } from '@shared/infrastructure/authorization/operation-policies'
import { storeEventStream } from '@shared/infrastructure/realtime/store-event-stream'

import {
 progressOf, type SupplierImportProgressPayload, supplierImportTopic
} from '../../../infrastructure/processing/supplier-import-runner'
import { SequelizeSupplierImportRepository } from '../../../infrastructure/repositories/sequelize-supplier-import.repository'

interface Context { pubsub: PubSub, connectionParams?: Record<string, unknown> }
type Progress = Omit<SupplierImportProgressPayload, 'storeId'>

const progressType = new GraphQLObjectType({
  name: 'SupplierImportProgress',
  fields: {
    jobId: { type: new GraphQLNonNull(GraphQLID) },
    status: { type: new GraphQLNonNull(GraphQLString) },
    totalRows: { type: new GraphQLNonNull(GraphQLInt) },
    processedRows: { type: new GraphQLNonNull(GraphQLInt) },
    failedRows: { type: new GraphQLNonNull(GraphQLInt) }
  }
})
const view = ({ jobId, status, totalRows, processedRows, failedRows }: SupplierImportProgressPayload): Progress => ({ jobId, status, totalRows, processedRows, failedRows })

/**
 * Avance de UNA importación de proveedores del comercio del socket (`connectionParams.restaurant`): token, versión de
 * sesión, membresía y permiso al suscribirse y en cada evento. El primer evento es el estado actual.
 */
export const supplierImportProgress = {
  type: new GraphQLNonNull(progressType),
  args: { jobId: { type: new GraphQLNonNull(GraphQLID) } },
  subscribe: async (_root: unknown, args: { jobId: string }, ctx: Context): Promise<AsyncIterableIterator<{ supplierImportProgress: Progress }>> => {
    const storeId = typeof ctx.connectionParams?.restaurant === 'string' ? ctx.connectionParams.restaurant : ''
    const authorize = async (): Promise<void> => { await authorizeCashSubscriber(ctx.connectionParams, storeId, QUERY_POLICIES.supplierImportProgress) }

    await authorize()
    const job = await new SequelizeSupplierImportRepository(storeId).getJob(String(args.jobId))

    if (!job) throw new GraphQLError('La importación no existe', { extensions: { code: 'NOT_FOUND' } })
    const source = await storeEventStream<SupplierImportProgressPayload>(ctx.pubsub, supplierImportTopic(storeId),
      event => event?.storeId === storeId && event?.jobId === job.id, () => progressOf(storeId, job))
    const iterator: AsyncIterableIterator<{ supplierImportProgress: Progress }> = {
      [Symbol.asyncIterator] () { return iterator },
      async next () {
        try {
          const result = await source.next()

          if (result.done) return { done: true, value: undefined }
          await authorize()

          return { done: false, value: { supplierImportProgress: view(result.value) } }
        } catch (error) {
          await source.return?.()
          throw error
        }
      },
      async return () { await source.return?.()

 return { done: true, value: undefined } },
      async throw (error?: unknown) { await source.return?.(); throw error }
    }

    return iterator
  }
}
