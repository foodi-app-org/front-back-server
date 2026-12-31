import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { PendingSalesService } from '@modules/pending_sales/application/pending-sales.service'
import { SequelizeTableSessionRepository } from '@modules/tables/infrastructure/repositories/sequelize-table-session.repository'
import type { Transaction } from 'sequelize'

interface Command { tableSessionId?: string | null, pendingSaleId?: string | null, expectedTableSessionVersion?: number | null, expectedPendingSaleVersion?: number | null }

/**
 * Bloquea la mesa o el pedido que se va a cobrar y dice si sigue como se ensayó. Quien los cambia toma el mismo bloqueo antes de
 * mirar si hay un QR abierto: o ve el cobro y se detiene, o su cambio llega primero y el cobro no se abre.
 */
export async function accountUnchanged (storeId: string, raw: string, transaction: Transaction): Promise<boolean> {
  const { tableSessionId, pendingSaleId, expectedTableSessionVersion, expectedPendingSaleVersion } = JSON.parse(raw) as Command
  const same = (found: { version: number } | null, expected?: number | null): boolean => found !== null && (expected == null || found.version === Number(expected))

  if (tableSessionId?.trim() && !same(await new SequelizeTableSessionRepository(storeId).bind(transaction).lockSession(tableSessionId.trim()), expectedTableSessionVersion)) return false

  return !pendingSaleId?.trim() || same(await PendingSalesService.lock(new SequelizeCashRepository(storeId).bind(transaction), pendingSaleId.trim()), expectedPendingSaleVersion)
}
