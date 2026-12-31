import { GraphQLError, GraphQLID, GraphQLInt, GraphQLNonNull, GraphQLObjectType, GraphQLString } from 'graphql'
import { authorizeCashSubscriber } from '@modules/cash_management/infrastructure/validators/cash-access'
import { QUERY_POLICIES } from '@shared/infrastructure/authorization/operation-policies'
import { storeEventStream } from '@shared/infrastructure/realtime/store-event-stream'
import type { PubSub } from 'graphql-subscriptions'

import {
 type ProductImportProgressPayload, productImportTopic, progressOf
} from '../../../infrastructure/processing/product-import-runner'
import { SequelizeProductImportRepository } from '../../../infrastructure/repositories/sequelize-product-import.repository'

interface Context { pubsub: PubSub; connectionParams?: Record<string, unknown> }
type Progress = Omit<ProductImportProgressPayload, 'storeId'>

const progressType = new GraphQLObjectType({
  name: 'ProductImportProgress',
  fields: {
    jobId: { type: new GraphQLNonNull(GraphQLID) },
    status: { type: new GraphQLNonNull(GraphQLString) },
    totalRows: { type: new GraphQLNonNull(GraphQLInt) },
    processedRows: { type: new GraphQLNonNull(GraphQLInt) },
    failedRows: { type: new GraphQLNonNull(GraphQLInt) }
  }
})
const view = ({ jobId, status, totalRows, processedRows, failedRows }: ProductImportProgressPayload): Progress => ({ jobId, status, totalRows, processedRows, failedRows })

/**
 * Progreso de UN trabajo de importación del comercio del socket (`connectionParams.restaurant`): token, versión de
 * sesión, membresía y permiso de lectura de productos, al suscribirse y en cada evento. Un trabajo de otro comercio
 * no existe. El primer evento es el estado actual; `productImport(id)` sirve de respaldo.
 */
export const productImportProgress = {
  type: new GraphQLNonNull(progressType),
  args: { jobId: { type: new GraphQLNonNull(GraphQLID) } },
  subscribe: async (_root: unknown, args: { jobId: string }, ctx: Context): Promise<AsyncIterableIterator<{ productImportProgress: Progress }>> => {
    const storeId = typeof ctx.connectionParams?.restaurant === 'string' ? ctx.connectionParams.restaurant : ''
    const policy = QUERY_POLICIES.productImportProgress

    await authorizeCashSubscriber(ctx.connectionParams, storeId, policy)
    const jobs = new SequelizeProductImportRepository(storeId)
    const job = await jobs.getJob(String(args.jobId))

    if (!job) throw new GraphQLError('La importación no existe', { extensions: { code: 'NOT_FOUND' } })
    const source = await storeEventStream<ProductImportProgressPayload>(ctx.pubsub, productImportTopic(storeId),
      event => event?.storeId === storeId && event?.jobId === job.id,
      () => progressOf(storeId, job))
    const iterator: AsyncIterableIterator<{ productImportProgress: Progress }> = {
      [Symbol.asyncIterator] () { return iterator },
      async next () {
        try {
          const result = await source.next()

          if (result.done) return { done: true, value: undefined }
          await authorizeCashSubscriber(ctx.connectionParams, storeId, policy)

          return { done: false, value: { productImportProgress: view(result.value) } }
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
