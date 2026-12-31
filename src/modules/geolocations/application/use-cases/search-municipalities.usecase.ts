import type { MunicipalityCatalogRepository } from '../../domain/repositories/municipality-catalog.repository'
import {
  buildMunicipalityIndex, divipolaOf, type IndexedMunicipality, type Municipality, searchMunicipalities
} from '../../domain/services/municipality-search'

/**
 * Busca municipios por nombre o resuelve uno por su código DIVIPOLA. El catálogo es estático (se siembra con la
 * base pública), así que se carga una vez por proceso; si la carga falla no se guarda y se reintenta en la
 * siguiente llamada.
 */
export class SearchMunicipalitiesUseCase {
  private index: Promise<IndexedMunicipality[]> | null = null

  constructor (private readonly catalog: MunicipalityCatalogRepository) {}

  private load (): Promise<IndexedMunicipality[]> {
    if (!this.index) {
      this.index = this.catalog.load()
        .then(({ cities, departments }) => buildMunicipalityIndex(cities, departments))
        .catch((error: unknown) => {
          this.index = null
          throw error
        })
    }

    return this.index
  }

  /** Catálogo completo, para reconocer muchos municipios sin una consulta por cada uno. */
  async all (): Promise<Municipality[]> { return await this.load() }

  async execute ({ search, code, limit }: { search?: string | null, code?: string | null, limit?: number | null }): Promise<Municipality[]> {
    const index = await this.load()

    if (code) {
      const wanted = divipolaOf(code)
      const found = wanted ? index.find(row => row.code === wanted) : undefined

      return found ? [{ code: found.code, name: found.name, department: found.department }] : []
    }

    return searchMunicipalities(index, search ?? '', limit ?? undefined)
  }
}
