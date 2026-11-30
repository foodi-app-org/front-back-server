import { getTenantName } from '../../../../shared/utils/tenant.utils'
import { GetAllTableUseCase } from '../../application/use-cases/get-all-tables.usecase'
import { ManageTablesUseCase } from '../../application/use-cases/manage-tables.usecase'
import { SequelizeTableRepository } from '../repositories/sequelize.controller.repository'

export const TableServicesFactory = (tenant: string) => {
  const tableRepository = new SequelizeTableRepository(getTenantName(tenant))

  return {
    getAll: new GetAllTableUseCase(tableRepository),
    manage: new ManageTablesUseCase(tableRepository)
  }
}
