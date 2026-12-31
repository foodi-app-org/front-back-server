import { buildMunicipalityIndex } from '@modules/geolocations/domain/services/municipality-search'
import { DEPARTMENTS, PLACES as CATALOG } from '@shared/constants/places'

import { placeOptions } from '../application/import-files'
import {
 evaluateRow, type EvaluationContext, findMunicipalities, indexPlaces, parseDocument, sanitizeRaw
} from '../domain/evaluate-row'
import type {
 CatalogParty, RawRow, RowDecisions
} from '../domain/supplier-import'

const PLACES = indexPlaces([
  // Así está sembrada Bogotá, con sus localidades al lado.
  { code: '11001', name: 'Santa Fe De Bogota, D. C.', department: 'Bogota D.C.' }, { code: '11002', name: 'Santa Fe De Bogota D.C.-Usaquen', department: 'Bogota D.C.' }, { code: '50110', name: 'Barranca De Upia', department: 'Meta' }, { code: '05001', name: 'Medellín', department: 'Antioquia' }, { code: '08001', name: 'Barranquilla', department: 'Atlántico' },
  { code: '05059', name: 'Armenia', department: 'Antioquia' }, { code: '63001', name: 'Armenia', department: 'Quindío' }, { code: '13001', name: 'Cartagena de Indias', department: 'Bolívar' }, { code: '18150', name: 'Cartagena del Chairá', department: 'Caquetá' }
])
const NO_FLAGS = { vatResponsible: false, incResponsible: false, largeTaxpayer: false, selfWithholder: false, simpleRegime: false, invoicingObligation: false }
const party = (values: Partial<CatalogParty> = {}): CatalogParty => ({
  id: 'p1', kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Andina S.A.S.', tradeName: 'Andina', email: 'viejo@andina.com', phone: '3001112233', address: null, municipalityCode: null,
  contactName: null, paymentTermDays: 30, notes: 'Paga los viernes', isSupplier: true, isCustomer: false, status: 'ACTIVE', updatedAt: '2026-12-01T00:00:00.000Z', flags: { ...NO_FLAGS, vatResponsible: true }, ...values
})
const run = (raw: Partial<RawRow>, options: { decisions?: RowDecisions, parties?: CatalogParty[], duplicates?: Array<[string, number[]]>, ownId?: string } = {}) => {
  const parties = options.parties ?? []
  const context: EvaluationContext = {
    today: '2026-12-26', places: PLACES, duplicates: new Map(options.duplicates ?? []), parties: new Map(parties.map(item => [`${item.docType}:${item.docNumber}`, item])), sameNumber: new Map(parties.map(item => [item.docNumber, item])), placeCache: new Map()
  }

  return evaluateRow({ rowNumber: 2, raw: sanitizeRaw(raw), decisions: options.decisions ?? {}, ownId: options.ownId ?? 'own' }, context)
}
const NEW = { docType: 'NIT', docNumber: '900.373.115-3', name: 'Nueva SAS', vatResponsible: 'Sí' }
const codes = (row: ReturnType<typeof run>) => row.issues.map(({ code }) => code)

describe('documento', () => {
  it.each([
    [{ docType: 'NIT', docNumber: '900.373.115-3' }, 'NIT', '900373115', '3'],
    [{ docType: null, docNumber: '900373115-3' }, 'NIT', '900373115', '3'],
    [{ docType: 'nit', docNumber: '9003731153' }, 'NIT', '900373115', '3'],
    [{ docType: null, docNumber: '900373115' }, 'NIT', '900373115', null],
    [{ docType: 'Cédula de ciudadanía', docNumber: '1.045.678.901' }, 'CC', '1045678901', null],
    [{ docType: 'C.C.', docNumber: '72345678' }, 'CC', '72345678', null],
    [{ docType: null, docNumber: '72.345.678' }, 'CC', '72345678', null],
    [{ docType: 'NIT', docNumber: '0900373115' }, 'NIT', '900373115', null],
    [{ docType: 'NIT', docNumber: 'NIT 900373115-3' }, 'NIT', '900373115', '3'],
    [{ docType: 'CC', docNumber: '52123456.0' }, 'CC', '52123456', null],
    [{ docType: 'NIT', docNumber: '10203040508' }, 'NIT', '1020304050', '8'],
    [{ docType: 'Pasaporte', docNumber: 'CC79123456' }, 'PAS', 'CC79123456', null],
    [{ docType: 'NIT', docNumber: '900373115.0', dv: '3.0' }, 'NIT', '900373115', '3'],
    [{ docType: 'Pasaporte', docNumber: 'ab12e34' }, 'PAS', 'AB12E34', null]
  ])('%o', (raw, docType, docNumber, dv) => {
    const parsed = parseDocument({ dv: null, ...raw })

    expect(parsed).toMatchObject({ docType, docNumber, dv })
    expect(parsed.issues.filter(({ level }) => level === 'ERROR')).toEqual([])
  })

  it.each([
    [{ docType: 'NIT', docNumber: '9003731159' }, 'DOC_NUMBER_INVALID'],
    [{ docType: 'NIT', docNumber: '9,00373E+08' }, 'DOC_NUMBER_SCIENTIFIC'],
    [{ docType: null, docNumber: 'AB1234' }, 'DOC_TYPE_REQUIRED'],
    [{ docType: 'NIT', docNumber: '10203040509' }, 'DOC_NUMBER_INVALID'],
    [{ docType: 'CC', docNumber: '10203040508' }, 'DOC_NUMBER_INVALID'],
    [{ docType: 'Carné', docNumber: '72345678' }, 'DOC_TYPE_INVALID'],
    [{ docType: 'NIT', docNumber: null }, 'DOC_NUMBER_REQUIRED']
  ])('%o → %s', (raw, code) => { expect(parseDocument({ dv: null, ...raw }).issues.map(issue => issue.code)).toContain(code) })

  it('un dígito de verificación equivocado bloquea la fila', () => {
    expect(run({ ...NEW, docNumber: '900373115-4' })).toMatchObject({ state: 'BLOCKED', issues: [expect.objectContaining({ field: 'dv', message: expect.stringContaining('es 3') })] })
  })
})

describe('municipio', () => {
  const found = (text: string, department: string | null = null) => findMunicipalities(PLACES, text, department).options.map(({ code }) => code)

  it('reconoce nombre, nombre corto, departamento, código y código sin su cero', () => {
    expect(found('medellin')).toEqual(['05001'])
    for (const text of ['Bogotá', 'Bogotá D.C.', 'BOGOTA DC', 'Santa Fe de Bogotá', 'Bogotá, Cundinamarca']) expect(findMunicipalities(PLACES, text, 'Cundinamarca')).toMatchObject({ sure: true, options: [{ code: '11001' }] })
    // Un departamento mal escrito no descarta el municipio; un parecido por palabras se pregunta.
    expect(findMunicipalities(PLACES, 'Medellín', 'ANT.')).toMatchObject({ sure: true, options: [{ code: '05001' }] })
    expect(findMunicipalities(PLACES, 'Cartagena', 'Bolívar')).toMatchObject({ sure: true, options: [{ code: '13001' }] })
    expect(findMunicipalities(PLACES, 'Barranca', null)).toMatchObject({ sure: false, options: [{ code: '50110' }] })
    const homonyms = indexPlaces([{ code: '54245', name: 'El Carmen', department: 'Norte De Santander' }, { code: '68235', name: 'El Carmen De Chucuri', department: 'Santander' }, { code: '25430', name: 'Madrid', department: 'Cundinamarca' }])

    expect(findMunicipalities(homonyms, 'El Carmen', 'Santander').options).toEqual([expect.objectContaining({ code: '68235' })])
    expect(findMunicipalities(homonyms, 'Madrid', 'España')).toMatchObject({ sure: false, options: [{ code: '25430' }] })
    expect(findMunicipalities(homonyms, '68235.0', null)).toMatchObject({ sure: true, options: [{ code: '68235' }] })
    expect(findMunicipalities(PLACES, 'san '.repeat(150), null)).toEqual({ options: [], sure: false })
    expect(found('Barranquilla, Atlántico')).toEqual(['08001'])
    expect(found('Armenia')).toEqual(['05059', '63001'])
    expect(found('Armenia', 'Quindío')).toEqual(['63001'])
    expect(found('Cartagena')).toEqual(['13001', '18150'])
    expect(found('5001')).toEqual(['05001'])
    expect(found('Macondo')).toEqual([])
  })
  it('cada municipio de la lista de la plantilla se reconoce sin dudas con el catálogo real', () => {
    const catalog = indexPlaces(buildMunicipalityIndex(
      CATALOG.map(row => ({ cityCode: String(row.ctId), name: row.municipio })), DEPARTMENTS.map(row => ({ code: String(row.c_digo_dane_del_departamento), name: row.departamento }))
    ))
    const options = placeOptions(catalog)
    const resolved = options.map(([name, department]) => [findMunicipalities(catalog, name, department), findMunicipalities(catalog, name, null)])

    expect(options.length).toBeGreaterThan(1000)
    expect(new Set(options.map(([name]) => name)).size).toBe(options.length)
    expect(options.filter((_, index) => resolved[index].some(({ sure }) => !sure))).toEqual([])
    expect(new Set(resolved.map(([{ options: [place] }]) => place.code)).size).toBe(options.length)
    for (const [text, code] of [['Barranquilla', '08001'], ['Cali', '76001'], ['Santa Marta', '47001']]) expect(findMunicipalities(catalog, text, null)).toMatchObject({ sure: true, options: [{ code }] })
  })
  it('con duda espera la decisión y la respeta', () => {
    expect(run({ ...NEW, municipality: 'Armenia' })).toMatchObject({ state: 'NEEDS_DECISION', municipalityPending: 'Armenia', municipalityOptions: [{ code: '05059' }, { code: '63001' }] })
    expect(run({ ...NEW, municipality: 'Armenia' }, { decisions: { municipalityCode: '63001' } })).toMatchObject({ state: 'READY', values: { municipalityCode: '63001' }, municipalityLabel: 'Armenia, Quindío' })
  })
})

describe('proveedor nuevo', () => {
  it('interpreta persona, plazo y responsabilidades', () => {
    expect(run({ ...NEW, paymentTermDays: '30 días', simpleRegime: 'x', invoicingObligation: 'NO' })).toMatchObject({
      kind: 'NEW', state: 'READY', action: 'CREATE', issues: [], values: { kind: 'JURIDICA', docNumber: '900373115', paymentTermDays: 30 }, flags: { ...NO_FLAGS, vatResponsible: true, simpleRegime: true }
    })
    expect(run({ ...NEW, paymentTermDays: 'Contado' }).values.paymentTermDays).toBe(0)
    expect(run({ ...NEW, paymentTermDays: 'Crédito 30 días' }).values.paymentTermDays).toBe(30)
    for (const paymentTermDays of ['-5', '1.000', '400']) expect(run({ ...NEW, paymentTermDays }).state).toBe('BLOCKED')
    // Rellenos de otros sistemas son celdas vacías.
    expect(run({ ...NEW, email: 'N/A', phone: '-', address: 'No aplica' })).toMatchObject({ state: 'READY', values: { email: null, phone: null, address: null } })
    expect(codes(run({ ...NEW, phone: '3001234567 - 3012223344' }))).toEqual(['PHONE_MULTIPLE'])
    expect(run({ docType: 'CC', docNumber: '72345678', name: 'Pedro' })).toMatchObject({ state: 'READY', values: { kind: 'NATURAL' }, vatPending: false })
  })
  it('sin IVA indicado avisa pero no bloquea', () => {
    expect(run({ ...NEW, vatResponsible: null })).toMatchObject({ state: 'READY', vatPending: true, issues: [expect.objectContaining({ code: 'VAT_UNKNOWN', level: 'WARNING' })] })
  })
  it('informa TODOS los errores de la fila, una vez por campo', () => {
    const row = run({ ...NEW, name: null, email: 'mal', phone: '300 / 301', paymentTermDays: '30 a 60', vatResponsible: 'tal vez' })

    expect(row.state).toBe('BLOCKED')
    expect(row.issues.map(({ field }) => field).sort()).toEqual(['email', 'name', 'paymentTermDays', 'phone', 'vatResponsible'])
  })
  it('SIMPLE y gran contribuyente se contradicen', () => {
    expect(codes(run({ ...NEW, simpleRegime: 'Sí', largeTaxpayer: 'Sí' }))).toEqual(['THIRD_PARTY_PROFILE_CONFLICT'])
  })
  it('mismo número con otro tipo de documento avisa', () => {
    expect(run({ docType: 'CC', docNumber: '800197268', name: 'X y' }, { parties: [party()] })).toMatchObject({ kind: 'NEW', state: 'READY', issues: [expect.objectContaining({ code: 'SAME_NUMBER' })] })
  })
  it('el proveedor que creó la propia fila antes de una caída no cuenta como existente', () => {
    expect(run({ ...NEW, docNumber: '800197268' }, { parties: [party({ id: 'own' })] })).toMatchObject({ kind: 'NEW', action: 'CREATE', state: 'READY' })
  })
})

describe('proveedor que ya existe', () => {
  const EXISTING = { docType: 'NIT', docNumber: '800197268-4', phone: '3009998877', email: null, vatResponsible: 'No' }

  it('se omite por defecto; al actualizar solo cambian las celdas con dato y el perfil tributario se conserva', () => {
    expect(run(EXISTING, { parties: [party()] })).toMatchObject({ kind: 'EXISTING', state: 'SKIPPED', action: 'SKIP' })
    const updated = run(EXISTING, { parties: [party()], decisions: { action: 'UPDATE' } })

    expect(updated).toMatchObject({ state: 'READY', action: 'UPDATE', changes: [{ field: 'phone', from: '3001112233', to: '3009998877' }] })
    expect(codes(updated)).toEqual(['TAX_PROFILE_KEPT'])
  })
  it('sin diferencias no hay nada que guardar; con un dato inválido se bloquea', () => {
    expect(run({ ...EXISTING, phone: null, vatResponsible: null }, { parties: [party()], decisions: { action: 'UPDATE' } })).toMatchObject({ state: 'SKIPPED', changes: [] })
    expect(run({ ...EXISTING, phone: 'abc' }, { parties: [party()], decisions: { action: 'UPDATE' } })).toMatchObject({ state: 'BLOCKED' })
  })
  it('archivado y cliente preguntan', () => {
    expect(run(EXISTING, { parties: [party({ status: 'ARCHIVED' })] })).toMatchObject({ kind: 'ARCHIVED', state: 'NEEDS_DECISION' })
    expect(run(EXISTING, { parties: [party({ isSupplier: false, isCustomer: true })] })).toMatchObject({ kind: 'CUSTOMER_ONLY', state: 'NEEDS_DECISION' })
    expect(run({ docType: 'NIT', docNumber: '800197268' }, { parties: [party({ status: 'ARCHIVED' })], decisions: { action: 'UPDATE' } })).toMatchObject({ state: 'READY', action: 'UPDATE' })
  })
  it('archivado después de confirmar no se restaura al reintentar; archivado desde antes, sí', () => {
    const parties = [party({ status: 'ARCHIVED' })]

    expect(run(EXISTING, { parties, decisions: { action: 'UPDATE', confirmedKind: 'EXISTING' } })).toMatchObject({ state: 'BLOCKED' })
    expect(run(EXISTING, { parties, decisions: { action: 'UPDATE', confirmedKind: 'ARCHIVED' } })).toMatchObject({ state: 'READY' })
  })
  it('un alta confirmada nunca se convierte en actualización', () => {
    expect(run({ ...NEW, docNumber: '800197268' }, { parties: [party()], decisions: { action: 'CREATE' } })).toMatchObject({ state: 'BLOCKED', action: 'CREATE', issues: [expect.objectContaining({ code: 'ALREADY_EXISTS' })] })
  })
})

it('repetido en el archivo: se elige una fila', () => {
  expect(run(NEW, { duplicates: [['NIT:900373115', [2, 7]]] })).toMatchObject({ kind: 'DUPLICATE_IN_FILE', state: 'NEEDS_DECISION' })
  expect(run(NEW, { duplicates: [['NIT:900373115', [2]]] })).toMatchObject({ kind: 'NEW', state: 'READY' })
  expect(run(NEW, { duplicates: [['NIT:900373115', [7]]], decisions: { action: 'SKIP' } })).toMatchObject({ state: 'SKIPPED' })
})
