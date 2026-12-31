import { Op } from 'sequelize'

import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import { getTenantName } from '../../../../shared/utils/tenant.utils'
import { ClientsStateEnum } from '../../../clients/infrastructure/db/sequelize/models/sequelize-table.model'
import {
 type ClientDirectoryPort, type ClientRecipientRow, type NewClientFromWhatsapp, phoneKey
} from '../../domain/client-directory.port'

/** Client directory on the tenant's `clients` table (same model the clients module uses). */
export const sequelizeClientDirectory: ClientDirectoryPort = {
  existingPhoneKeys: async (idStore) => {
    const rows = await models.Client.schema(getTenantName(idStore)).findAll({
      where: { idStore, clState: { [Op.ne]: ClientsStateEnum.DELETED } },
      attributes: ['clientNumber']
    })
    const keys = new Set<string>()

    for (const row of rows) {
      const key = phoneKey(row.get('clientNumber') as string | null)

      if (key) keys.add(key)
    }

    return keys
  },
  createMany: async (idStore, clients: NewClientFromWhatsapp[]) => {
    if (clients.length === 0) return 0
    const model = models.Client.schema(getTenantName(idStore))
    const now = new Date()
    const created = await model.sequelize!.transaction(async transaction => await model.bulkCreate(
      clients.map(client => ({
        idStore,
        idUser: null,
        clState: ClientsStateEnum.ACTIVE,
        clientNumber: client.clientNumber,
        clientName: client.clientName,
        createdAt: now,
        updatedAt: now
      })) as never,
      { transaction }
    ))

    return created.length
  },
  clientsWithPhone: async (idStore) => {
    const rows = await models.Client.schema(getTenantName(idStore)).findAll({
      where: {
        idStore,
        clState: { [Op.ne]: ClientsStateEnum.DELETED },
        [Op.and]: [{ clientNumber: { [Op.ne]: null } }, { clientNumber: { [Op.ne]: '' } }]
      } as never,
      attributes: ['cliId', 'clientName', 'clientLastName', 'clientNumber']
    })

    return rows.map((row): ClientRecipientRow => {
      const name = [row.get('clientName'), row.get('clientLastName')].filter(part => typeof part === 'string' && part.trim()).join(' ').trim()

      return { id: String(row.get('cliId')), name, clientNumber: String(row.get('clientNumber')) }
    })
  }
}
