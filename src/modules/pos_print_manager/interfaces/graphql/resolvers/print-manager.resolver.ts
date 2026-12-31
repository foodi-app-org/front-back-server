import { GraphQLError } from 'graphql'

import {
 PrinterOverview, PrinterSettingsInput, PrinterSettingsService
} from '../../../application/settings'
import { PrintError } from '../../../domain/types'
import { activePrintManager } from '../../../main/runtime'

/**
 * Printer administration for the admin app. Permissions live in operation-policies.ts
 * (settings:read / settings:update). The print manager runs in this same backend process,
 * so no HTTP/token is involved and the browser never talks to the local port for config.
 */
const unavailable: PrinterOverview = {
  available: false, roles: [], devices: [], driverErrors: [], message: 'El servidor de impresión no está activo en este equipo.'
}
const service = (): PrinterSettingsService | undefined => {
  const active = activePrintManager()

  return active?.store ? new PrinterSettingsService(active.manager, active.store, active.port) : undefined
}
const required = (): PrinterSettingsService => {
  const s = service()

  if (!s) throw new GraphQLError('El servidor de impresión no está activo en este equipo.', { extensions: { code: 'PRINT_MANAGER_UNAVAILABLE' } })

  return s
}
/** PrintError → GraphQLError with the same code; messages are already free of OS details. */
const graphql = async <T>(run: () => Promise<T>): Promise<T> => {
  try { return await run() } catch (e) {
    if (e instanceof PrintError) throw new GraphQLError(e.message, { extensions: { code: e.code } })
    throw e
  }
}

export const printManagerResolvers = {
  Query: {
    printerOverview: async (): Promise<PrinterOverview> => {
      const s = service()

      return s ? graphql(() => s.overview()) : unavailable
    }
  },
  Mutation: {
    savePrinterSettings: (_: unknown, { input }: { input: PrinterSettingsInput }) => graphql(() => required().save(input)),
    resetPrinterSettings: (_: unknown, { name }: { name: string }) => graphql(() => required().reset(name)),
    setDefaultPrinter: (_: unknown, { name }: { name?: string | null }) => graphql(() => required().setDefault(name ?? null)),
    assignPrinterRole: (_: unknown, { role, name }: { role: string; name?: string | null }) => graphql(() => required().assignRole(role, name ?? null)),
    printTestTicket: (_: unknown, { name }: { name: string }) => graphql(() => required().testPrint(name)),
    clearPrinterQueue: (_: unknown, { name }: { name: string }) => graphql(() => required().clearQueue(name)),
    removePrinter: (_: unknown, { name }: { name: string }) => graphql(() => required().removePrinter(name)),
    setPrinterHidden: (_: unknown, { name, hidden }: { name: string; hidden: boolean }) => graphql(() => required().setHidden(name, hidden)),
    refreshPrinters: () => graphql(() => required().refresh())
  }
}
