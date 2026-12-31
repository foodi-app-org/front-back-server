import { MigrationFolder } from '@shared/infrastructure/db/sequelize/migrations/umzug.config'

import { GetEconomicActivitiesUseCase } from '../../application/use-cases/get-economic-activities.usecase'
import { GetStoreLegalProfileUseCase } from '../../application/use-cases/get-store-legal-profile.usecase'
import { SaveStoreLegalProfileUseCase } from '../../application/use-cases/save-store-legal-profile.usecase'
import { UpdateStoreLegalProfileUseCase } from '../../application/use-cases/update-store-legal-profile.usecase'
import {
  SequelizeEconomicActivityRepository,
  SequelizeStoreLegalProfileRepository
} from '../repositories/sequelize-merchant-legal.repository'

const activityRepository = new SequelizeEconomicActivityRepository(MigrationFolder.Public)
const profileRepository = new SequelizeStoreLegalProfileRepository(MigrationFolder.Public)

export const MerchantLegalServices = {
  getEconomicActivities: new GetEconomicActivitiesUseCase(activityRepository),
  saveStoreLegalProfile: new SaveStoreLegalProfileUseCase(activityRepository, profileRepository),
  getStoreLegalProfile: new GetStoreLegalProfileUseCase(profileRepository),
  updateStoreLegalProfile: new UpdateStoreLegalProfileUseCase(profileRepository)
}
