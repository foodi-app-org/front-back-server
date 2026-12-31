/**
 * Búsqueda de municipios de Colombia por nombre para formularios (proveedores, terceros). El catálogo público
 * guarda el código DANE con punto ("66.001"); hacia afuera se expone el código DIVIPOLA de 5 dígitos ("66001"),
 * que es el formato que validan los terceros (`THIRD_PARTY_MUNICIPALITY_INVALID`).
 */
export interface MunicipalityCatalogRow {
  /** Código DANE del municipio tal como está en `cities.code_ctId` (p. ej. "66.001"). */
  cityCode: string | null
  name: string
}

export interface DepartmentCatalogRow {
  /** Código DANE del departamento (`departments.code_dId`, p. ej. "66"). */
  code: string | null
  name: string
}

export interface Municipality {
  code: string
  name: string
  department: string
}

export const MUNICIPALITY_SEARCH_DEFAULT_LIMIT = 12
export const MUNICIPALITY_SEARCH_MAX_LIMIT = 30

/** "66.001" → "66001". Devuelve null si no son exactamente 5 dígitos. */
export function divipolaOf (cityCode: string | null | undefined): string | null {
  const digits = String(cityCode ?? '').replace(/\D/g, '')

  return /^\d{5}$/.test(digits) ? digits : null
}

/** Minúsculas, sin tildes ni signos: "Bogotá, D.C." → "bogota d c". */
export function normalizePlace (text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ]+/g, ' ')
    .trim()
}

export interface IndexedMunicipality extends Municipality {
  key: string
}

/** Une municipios y departamentos por el prefijo DANE; descarta filas sin código DIVIPOLA válido o repetidas. */
export function buildMunicipalityIndex (cities: MunicipalityCatalogRow[], departments: DepartmentCatalogRow[]): IndexedMunicipality[] {
  const departmentByCode = new Map(departments.map(row => [String(row.code ?? '').padStart(2, '0'), row.name]))
  const seen = new Set<string>()
  const index: IndexedMunicipality[] = []

  for (const city of cities) {
    const code = divipolaOf(city.cityCode)

    if (!code || seen.has(code)) continue
    seen.add(code)
    const department = departmentByCode.get(code.slice(0, 2)) ?? ''

    index.push({ code, name: city.name, department, key: normalizePlace(`${city.name} ${department}`) })
  }

  return index.sort((a, b) => a.name.localeCompare(b.name, 'es'))
}

/**
 * Coincidencias por nombre (sin tildes ni mayúsculas, todas las palabras) o por código. Primero los nombres que
 * empiezan por el texto, luego el resto, en orden alfabético estable.
 */
export function searchMunicipalities (index: IndexedMunicipality[], search: string, limit = MUNICIPALITY_SEARCH_DEFAULT_LIMIT): Municipality[] {
  const size = Math.min(Math.max(Math.trunc(limit) || MUNICIPALITY_SEARCH_DEFAULT_LIMIT, 1), MUNICIPALITY_SEARCH_MAX_LIMIT)
  const query = normalizePlace(search)

  if (!query) return []
  const digits = search.replace(/\D/g, '')
  const words = query.split(' ')
  const starts: Municipality[] = []
  const contains: Municipality[] = []

  for (const row of index) {
    const byCode = digits.length >= 2 && digits === query.replace(/\s/g, '') && row.code.startsWith(digits)

    if (!byCode && !words.every(word => row.key.includes(word))) continue
    const item = { code: row.code, name: row.name, department: row.department }

    if (byCode || row.key.startsWith(query)) starts.push(item)
    else contains.push(item)
    if (starts.length >= size) break
  }

  return [...starts, ...contains].slice(0, size)
}
