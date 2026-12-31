import { GraphQLError } from 'graphql'

import type { GraphQLContext } from '../../../../shared/types/context'
import { deviceOriginOf } from '../../../device_pairing/interfaces/http/device-origin'
import { devicePairing } from '../../../device_pairing/main/device-pairing.factory'
import {
 BACKUP_ERROR_MESSAGES, BackupError, type BackupErrorCode
} from '../../domain/data-backup'
import { dataBackups, localBackupsFolder } from '../../main/data-backups.factory'

const message = (code: BackupErrorCode | null | undefined): string | null => code ? BACKUP_ERROR_MESSAGES[code] : null
const extensionCode = (code: BackupErrorCode): string => {
  if (code === 'NOT_MAIN_COMPUTER') return 'FORBIDDEN'

  return code === 'IN_PROGRESS' ? 'CONFLICT' : 'BAD_USER_INPUT'
}
/** Backup errors keep their customer-facing text; anything else is logged and hidden (it may carry paths). */
const run = async <T>(label: string, work: () => Promise<T> | T): Promise<T> => {
  try {
    return await work()
  } catch (error) {
    if (error instanceof BackupError) throw new GraphQLError(error.message, { extensions: { code: extensionCode(error.code), reason: error.code } })
    console.error(`${label}:`, error)
    throw new GraphQLError('No fue posible completar la operación con las copias de seguridad.', { extensions: { code: 'INTERNAL_SERVER_ERROR' } })
  }
}
const isMainComputer = (context: GraphQLContext): boolean => deviceOriginOf(context.req).isServer
/** Owners of other stores in this installation see it too: the email only stands in for a missing name on the main computer. */
const nameOf = async (userId: string, local: boolean): Promise<string | null> => {
  try {
    const account = await devicePairing().accountOf(userId)

    return account?.name || (local ? account?.email : null) || null
  } catch (error) {
    console.error('dataBackupStatus account:', error)

    return null
  }
}
const statusOf = async (context: GraphQLContext) => {
  const local = isMainComputer(context)
  const overview = dataBackups()?.overview()

  if (!overview) return { supported: false, isMainComputer: local, running: false, alert: 'NONE', copies: 0 }
  const { state, latest } = overview
  const { external } = state

  return {
    supported: true,
    isMainComputer: local,
    running: overview.running,
    alert: overview.alert,
    lastVerifiedAt: latest ? new Date(latest.createdAt) : null,
    lastVerifiedBytes: latest?.bytes ?? null,
    lastAttemptAt: state.lastAttempt ? new Date(state.lastAttempt.at) : null,
    lastError: message(state.lastAttempt?.error),
    copies: overview.copies,
    freeBytes: overview.freeBytes,
    localFolder: local ? localBackupsFolder() : null,
    external: external && {
      path: local ? external.path : null,
      sameDisk: external.sameDisk,
      configuredAt: new Date(external.configuredAt),
      configuredBy: await nameOf(external.configuredBy, local),
      lastVerifiedAt: external.lastVerified ? new Date(external.lastVerified.createdAt) : null,
      lastAttemptAt: external.lastAttempt ? new Date(external.lastAttempt.at) : null,
      lastError: message(external.lastAttempt?.error)
    }
  }
}
/** The folder is where this computer writes files: never from another device, not even the owner's (policy: owner). */
const onMainComputer = (context: GraphQLContext): NonNullable<ReturnType<typeof dataBackups>> => {
  if (!isMainComputer(context)) throw new BackupError('NOT_MAIN_COMPUTER')
  const service = dataBackups()

  if (!service) throw new BackupError('UNSUPPORTED')

  return service
}
const actorOf = (context: GraphQLContext): string => String(context.User?.id ?? '')

export const dataBackupsResolvers = {
  Query: {
    dataBackupStatus: async (_: unknown, __: unknown, context: GraphQLContext) => await run('dataBackupStatus', async () => await statusOf(context))
  },
  Mutation: {
    startDataBackup: async (_: unknown, __: unknown, context: GraphQLContext) => await run('startDataBackup', async () => {
      onMainComputer(context).copyNow()

      return await statusOf(context)
    }),
    setDataBackupFolder: async (_: unknown, args: { path: string }, context: GraphQLContext) => await run('setDataBackupFolder', async () => {
      await onMainComputer(context).setFolder(String(args.path), actorOf(context))

      return await statusOf(context)
    }),
    removeDataBackupFolder: async (_: unknown, __: unknown, context: GraphQLContext) => await run('removeDataBackupFolder', async () => {
      onMainComputer(context).clearFolder(actorOf(context))

      return await statusOf(context)
    })
  }
}
