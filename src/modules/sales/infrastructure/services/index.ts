import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { getTenantName, removeTenantPrefix } from '../../../../shared/utils/tenant.utils'
import { GetSalesAmountTodayUseCase } from '../../application/use-cases/get-sales-amount-day.usecase'
import { GetSalesCountUseCase } from '../../application/use-cases/get-sales-count.usecase'
import { GetSalesIndicatorsUseCase } from '../../application/use-cases/get-sales-indicators.usecase'
import { SequelizeSalesRepository } from '../repositories/sequelize.controller.repository'
import { SequelizeSalesFactsRepository } from '../repositories/sequelize-sales-facts.repository'

const salesRepository = new SequelizeSalesRepository(MigrationFolder.Public)

export const SalesTypesServicesPublic = {
    getSalesCount: new GetSalesCountUseCase(salesRepository)
}

export const SalesServicesFactory = (tenant: string) => {
  const salesRepository = new SequelizeSalesRepository(getTenantName(tenant))
  const facts = new SequelizeSalesFactsRepository(removeTenantPrefix(getTenantName(tenant)))

  return {
    getSalesCount: new GetSalesCountUseCase(salesRepository),
    getSalesAmountToday: new GetSalesAmountTodayUseCase(salesRepository),
    getSalesIndicators: new GetSalesIndicatorsUseCase(facts),
    facts
  }
}
