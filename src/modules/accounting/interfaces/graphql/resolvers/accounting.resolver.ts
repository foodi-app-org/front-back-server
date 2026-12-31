import type { GraphQLContext } from '@shared/types/context'

import type { TransactionPort } from '../../../../cash_management/domain/repositories/cash.repository'
import { decimalMinor } from '../../../../cash_management/domain/services/cash-money'
import { SequelizeCashRepository } from '../../../../cash_management/infrastructure/repositories/sequelize-cash.repository'
import { authorizedCash } from '../../../../cash_management/infrastructure/validators/cash-access'
import { resolveCash } from '../../../../cash_management/interfaces/graphql/resolvers/cash.resolver'
import { reclassifyUnclassifiedCharges, updateAccountingMapping } from '../../../application/accounting-mappings'
import {
 generalLedger, getEntry, listAccounts, listEntries, moneyAlertsAt, trialBalance
} from '../../../application/accounting-queries'

/**
 * Read-only accounting API. Requires the cash 'audit' permission; the tenant
 * always comes from the authenticated session, never from arguments.
 */
function readLedger<T> (context: GraphQLContext, operation: string, fn: (tx: TransactionPort, store: string) => Promise<T>): Promise<T> {
  return resolveCash(async () => {
    const actor = authorizedCash(context, 'audit')
    const repository = new SequelizeCashRepository(actor.storeId)

    // Reads run in a write-capable transaction only because the first read may create the schema.
    return repository.transaction(tx => fn(tx, actor.storeId))
  }, operation)
}

/** R7.10: cambios de mapeo y ajustes exigen propietario o finance.update (permiso de caja 'manage'). */
function writeLedger<T> (context: GraphQLContext, operation: string, fn: (tx: TransactionPort, store: string, actorId: string) => Promise<T>): Promise<T> {
  return resolveCash(async () => {
    const actor = authorizedCash(context, 'manage')
    const repository = new SequelizeCashRepository(actor.storeId)

    return repository.transaction(tx => fn(tx, actor.storeId, actor.id))
  }, operation)
}

type Range = { from?: string | null, to?: string | null }

export const accountingResolvers = {
  Query: {
    accountingAccounts: (_: unknown, _args: unknown, context: GraphQLContext) =>
      readLedger(context, 'accountingAccounts', (tx, store) => listAccounts(tx, store)),
    journalEntries: (_: unknown, args: Range & { before?: number | null, limit?: number | null, sourceId?: string | null, saleReference?: string | null }, context: GraphQLContext) =>
      readLedger(context, 'journalEntries', (tx, store) => listEntries(tx, store, args)),
    journalEntry: (_: unknown, args: { id: string }, context: GraphQLContext) =>
      readLedger(context, 'journalEntry', (tx, store) => getEntry(tx, store, args.id)),
    trialBalance: (_: unknown, args: Range, context: GraphQLContext) =>
      readLedger(context, 'trialBalance', (tx, store) => trialBalance(tx, store, args)),
    generalLedger: (_: unknown, args: Range & { accountId: string, limit?: number | null }, context: GraphQLContext) =>
      readLedger(context, 'generalLedger', (tx, store) => generalLedger(tx, store, args)),
    moneyAlerts: (_: unknown, args: { to?: string | null, accountId?: string | null }, context: GraphQLContext) =>
      readLedger(context, 'moneyAlerts', (tx, store) => moneyAlertsAt(tx, store, args))
  },
  Mutation: {
    updateAccountingMapping: (_: unknown, args: { input: { concept: string, accountId: string, reason: string, expectedAccountId?: string | null } }, context: GraphQLContext) =>
      writeLedger(context, 'updateAccountingMapping', (tx, store, actorId) => updateAccountingMapping(tx, store, actorId, args.input)),
    reclassifyUnclassifiedCharges: (_: unknown, args: { input: { target: string, amount: string, reason: string, idempotencyKey: string } }, context: GraphQLContext) =>
      writeLedger(context, 'reclassifyUnclassifiedCharges', (tx, store, actorId) => reclassifyUnclassifiedCharges(tx, store, actorId, {
        target: args.input.target, amountMinor: decimalMinor(args.input.amount), reason: args.input.reason, idempotencyKey: args.input.idempotencyKey
      }))
  }
}
