import { GetAllICountriesUseCase } from '@modules/geolocations/application/use-cases/get-all-countries.usecase'
import { GetAllTypeRoadsUseCase } from '@modules/geolocations/application/use-cases/get-all-type-roads.usecase'
import { GetAllCitiesByDepartmentUseCase } from '@modules/geolocations/application/use-cases/get-cities-by-department.usecase'
import { GetAllDepartmentsByCountryUseCase } from '@modules/geolocations/application/use-cases/get-departments-by-country.usecase'
import { SearchMunicipalitiesUseCase } from '@modules/geolocations/application/use-cases/search-municipalities.usecase'
import { CitiesRepository } from '@modules/geolocations/domain/repositories/cities.repository'
import type { CountriesRepository } from '@modules/geolocations/domain/repositories/countries.repository'
import { DepartmentsRepository } from '@modules/geolocations/domain/repositories/department.repository'
import { MigrationFolder } from '@shared/infrastructure/db/sequelize/migrations/umzug.config'

import { SequelizeCitiesRepository } from '../repositories/sequelize.cities.controller.repository'
import { SequelizeCountriesRepository } from '../repositories/sequelize.counties.controller.repository'
import { SequelizeDepartmentsRepository } from '../repositories/sequelize.departments.controller.repository'
import { SequelizeTypeRoadRepository } from '../repositories/sequelize.type-road.repository'
import { SequelizeMunicipalityCatalogRepository } from '../repositories/sequelize-municipality-catalog.repository'

const countriesRepository: CountriesRepository = new SequelizeCountriesRepository(MigrationFolder.Public)
const departmentsRepository: DepartmentsRepository = new SequelizeDepartmentsRepository(MigrationFolder.Public)
const citiesRepository: CitiesRepository = new SequelizeCitiesRepository(MigrationFolder.Public)
const typeRoadRepository = new SequelizeTypeRoadRepository(MigrationFolder.Public)

export const GeolocationServices = {
    getAllCountries: new GetAllICountriesUseCase(countriesRepository),
    getAllDepartmentsByCountryId: new GetAllDepartmentsByCountryUseCase(departmentsRepository),
    getAllCitiesByDepartmentId:  new GetAllCitiesByDepartmentUseCase(citiesRepository),
    getAllTypeRoads: new GetAllTypeRoadsUseCase(typeRoadRepository),
    searchMunicipalities: new SearchMunicipalitiesUseCase(new SequelizeMunicipalityCatalogRepository())
}
