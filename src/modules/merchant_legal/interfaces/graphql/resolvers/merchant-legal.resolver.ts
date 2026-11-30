import { MerchantLegalServices } from '../../../infrastructure/services'

interface EconomicActivitiesArgs {
  search?: string | null
}

export const merchantLegalResolvers = {
  Query: {
    economicActivities: (_: unknown, { search }: EconomicActivitiesArgs) =>
      MerchantLegalServices.getEconomicActivities.execute(search)
  }
}
