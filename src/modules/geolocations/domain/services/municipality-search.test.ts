import { SearchMunicipalitiesUseCase } from '../../application/use-cases/search-municipalities.usecase'
import {
  buildMunicipalityIndex, divipolaOf, MUNICIPALITY_SEARCH_MAX_LIMIT, normalizePlace, searchMunicipalities
} from './municipality-search'

const departments = [
  { code: '05', name: 'Antioquia' },
  { code: '11', name: 'Bogota D.C.' },
  { code: '66', name: 'Risaralda' },
  { code: '25', name: 'Cundinamarca' }
]
const cities = [
  { cityCode: '66.001', name: 'Pereira' },
  { cityCode: '11.001', name: 'Bogotá, D.C.' },
  { cityCode: '05.001', name: 'Medellin' },
  { cityCode: '66.170', name: 'Dosquebradas' },
  { cityCode: '25.754', name: 'Soacha' },
  { cityCode: '66.001', name: 'Pereira (repetido)' },
  { cityCode: null, name: 'Sin código' },
  { cityCode: '1.1', name: 'Código corto' }
]
const index = buildMunicipalityIndex(cities, departments)

describe('municipality search', () => {
  it('convierte el código DANE con punto en DIVIPOLA de 5 dígitos', () => {
    expect(divipolaOf('66.001')).toBe('66001')
    expect(divipolaOf('66001')).toBe('66001')
    expect(divipolaOf('6.001')).toBeNull()
    expect(divipolaOf(null)).toBeNull()
  })

  it('normaliza tildes, mayúsculas y signos', () => {
    expect(normalizePlace('  Bogotá, D.C. ')).toBe('bogota d c')
  })

  it('descarta filas sin código válido o repetidas y agrega el departamento', () => {
    expect(index.map(row => row.code)).toEqual(['11001', '66170', '05001', '66001', '25754'])
    expect(index.find(row => row.code === '66001')).toMatchObject({ name: 'Pereira', department: 'Risaralda' })
  })

  it('encuentra por nombre sin tildes y prioriza los que empiezan por el texto', () => {
    expect(searchMunicipalities(index, 'pereira')).toEqual([{ code: '66001', name: 'Pereira', department: 'Risaralda' }])
    expect(searchMunicipalities(index, 'bogota').map(row => row.code)).toEqual(['11001'])
    expect(searchMunicipalities(index, 'BOGOTÁ').map(row => row.code)).toEqual(['11001'])
    // "risaralda" coincide por departamento; ninguno empieza por el texto.
    expect(searchMunicipalities(index, 'risaralda').map(row => row.name)).toEqual(['Dosquebradas', 'Pereira'])
    expect(searchMunicipalities(index, 'do').map(row => row.name)).toEqual(['Dosquebradas'])
  })

  it('exige todas las palabras y encuentra por código', () => {
    expect(searchMunicipalities(index, 'pereira antioquia')).toEqual([])
    expect(searchMunicipalities(index, '66').map(row => row.code)).toEqual(['66170', '66001'])
    expect(searchMunicipalities(index, '66.001').map(row => row.code)).toEqual(['66001'])
  })

  it('acota el límite y no busca con texto vacío', () => {
    expect(searchMunicipalities(index, '   ')).toEqual([])
    expect(searchMunicipalities(index, 'a', 2)).toHaveLength(2)
    const many = buildMunicipalityIndex(
      Array.from({ length: 80 }, (_, i) => ({ cityCode: `66.${String(i + 100).padStart(3, '0')}`, name: `Pueblo ${i}` })), departments)

    expect(searchMunicipalities(many, 'pueblo', 500)).toHaveLength(MUNICIPALITY_SEARCH_MAX_LIMIT)
  })
})

describe('SearchMunicipalitiesUseCase', () => {
  it('carga el catálogo una vez y resuelve por código', async () => {
    const load = jest.fn().mockResolvedValue({ cities, departments })
    const useCase = new SearchMunicipalitiesUseCase({ load })

    await expect(useCase.execute({ code: '66.001' })).resolves.toEqual([{ code: '66001', name: 'Pereira', department: 'Risaralda' }])
    await expect(useCase.execute({ code: '99999' })).resolves.toEqual([])
    await expect(useCase.execute({ search: 'soacha' })).resolves.toEqual([{ code: '25754', name: 'Soacha', department: 'Cundinamarca' }])
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('no guarda un fallo de carga: reintenta en la siguiente llamada', async () => {
    const load = jest.fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce({ cities, departments })
    const useCase = new SearchMunicipalitiesUseCase({ load })

    await expect(useCase.execute({ search: 'pereira' })).rejects.toThrow('db down')
    await expect(useCase.execute({ search: 'pereira' })).resolves.toHaveLength(1)
    expect(load).toHaveBeenCalledTimes(2)
  })
})

describe('catálogo sembrado (PLACES)', () => {
  // Misma fuente que la siembra de `cities` y `departments` (DML públicas).
  const { PLACES, DEPARTMENTS } = jest.requireActual('@shared/constants/places') as typeof import('@shared/constants/places')
  const seeded = buildMunicipalityIndex(
    PLACES.map(place => ({ cityCode: place.ctId, name: place.municipio })),
    DEPARTMENTS.map(department => ({ code: department.c_digo_dane_del_departamento, name: department.departamento })))

  it('resuelve Pereira y Bogotá a su código DIVIPOLA', () => {
    expect(searchMunicipalities(seeded, 'Pereira')[0]).toMatchObject({ code: '66001', department: 'Risaralda' })
    expect(searchMunicipalities(seeded, 'Bogotá')[0]).toMatchObject({ code: '11001' })
    expect(searchMunicipalities(seeded, 'medellín')[0]).toMatchObject({ code: '05001' })
  })

  it('todos los municipios sembrados tienen código de 5 dígitos y departamento', () => {
    expect(seeded.length).toBeGreaterThan(1000)
    expect(seeded.every(row => /^\d{5}$/.test(row.code) && row.department)).toBe(true)
  })
})
