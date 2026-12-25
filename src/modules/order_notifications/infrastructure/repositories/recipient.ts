import { isDefaultClient } from '@modules/clients/domain/entities/clients.entity'
import { partitionRouter } from '@modules/partitioning/main/partition-catalog'
import { normalizeWhatsappPhone } from '@modules/pos_print_core/domain/services/whatsapp-receipt.service'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import type { SqlPort } from '@shared/infrastructure/persistence/partitioning'
import type { Transaction } from 'sequelize'

import type { Recipient } from '../../domain/order-notifications.ports'
import { SequelizeNotificationOptOutModel } from '../db/sequelize/models/sequelize-order-notification.models'

type ClientRow = { cliId: string, idStore: string, clientName: string | null, clientLastName: string | null, clientNumber: string | null, default: boolean | number | null }

/** Cliente de una venta y si se le puede escribir. El cliente genérico del comercio no cuenta como contacto. */
export async function recipientOf (sql: SqlPort, schema: string, sale: { saleNo: number, partitionKey: string }, transaction?: Transaction): Promise<Recipient> {
  const none: Recipient = { clientId: null, name: null, fullName: null, phone: null, tail: null, issue: 'NO_CLIENT' }
  // SQL: la venta vive en una tabla particionada, sin modelo Sequelize.
  const table = await partitionRouter.forKey(sql, 'sale', sale.partitionKey)
  const [row] = await sql.query<{ clientId: string | null }>(`SELECT "clientId" FROM ${table} WHERE "saleNo" = :saleNo`, { saleNo: sale.saleNo })

  if (!row?.clientId) return none
  const clientId = String(row.clientId)
  const client = await models.Client.schema(schema).findOne({
    where: { cliId: clientId }, attributes: ['cliId', 'idStore', 'clientName', 'clientLastName', 'clientNumber', 'default'], raw: true, transaction
  }) as unknown as ClientRow | null

  if (!client || isDefaultClient(client)) return none
  const fullName = [client.clientName, client.clientLastName].filter(Boolean).join(' ').trim() || null
  const base = { clientId, name: client.clientName?.trim() || fullName, fullName }

  if (!String(client.clientNumber ?? '').trim()) return { ...base, phone: null, tail: null, issue: 'NO_PHONE' }
  const phone = normalizeWhatsappPhone(client.clientNumber)

  if (!phone) return { ...base, phone: null, tail: null, issue: 'INVALID_PHONE' }
  const optedOut = await SequelizeNotificationOptOutModel.schema(schema).findOne({ where: { clientId, optedOut: true }, attributes: ['clientId'], raw: true, transaction })

  return optedOut
    ? { ...base, phone: null, tail: phone.slice(-4), issue: 'OPTED_OUT' }
    : { ...base, phone, tail: phone.slice(-4), issue: null }
}
