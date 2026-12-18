import type { DepartmentCatalogRow, MunicipalityCatalogRow } from '../services/municipality-search'

/** Lectura del catálogo geográfico público (municipios y departamentos activos). */
export interface MunicipalityCatalogRepository {
  load(): Promise<{ cities: MunicipalityCatalogRow[], departments: DepartmentCatalogRow[] }>
}
