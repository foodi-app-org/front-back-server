import { GraphQLResolveInfo } from 'graphql'

import { GeolocationServices } from '../../../infrastructure/services'

export const geolocationsResolvers = {
  Query: {
    countries: async (_: GraphQLResolveInfo) => {
      const data = await GeolocationServices.getAllCountries.execute()

      return data?.data ?? null
    },
    getAllDepartments: async (_: GraphQLResolveInfo, args: { cId: string }) => {
      const { cId } = args
      const data = await GeolocationServices.getAllDepartmentsByCountryId.execute(cId)

      return data?.data ?? null
    },
    getAllCities: async (_: GraphQLResolveInfo, args: { dId: string }) => {
      const { dId } = args
      const data = await GeolocationServices.getAllCitiesByDepartmentId.execute(dId)

      return data?.data ?? null
    },
    searchMunicipalities: async (_: unknown, args: { search?: string | null, code?: string | null, limit?: number | null }) =>
      GeolocationServices.searchMunicipalities.execute(args),
    road: async () => {
      const data = await GeolocationServices.getAllTypeRoads.execute()

      return data?.data ?? []
    }
  },
  Mutation: {
  }
}
