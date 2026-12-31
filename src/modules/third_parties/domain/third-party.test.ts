import {
 nitCheckDigit, profileAt, type ThirdPartyInput,validateTaxProfile, validateThirdParty
} from './third-party'

const base: ThirdPartyInput = { kind: 'JURIDICA', docType: 'NIT', docNumber: '800.197.268', name: 'Proveedor S.A.S.', isSupplier: true, isCustomer: false }

describe('third-party domain', () => {
  it('calcula el DV del NIT (DIAN 800197268-4) y acepta el DV correcto', () => {
    expect(nitCheckDigit('800197268')).toBe('4')
    expect(nitCheckDigit('900373115')).toBe('3')
    expect(validateThirdParty({ ...base, dv: '4' })).toMatchObject({ docNumber: '800197268', dv: '4' })
  })

  it('separa el dígito pegado igual que la importación, y solo si de verdad es su dígito', () => {
    expect(validateThirdParty({ ...base, docNumber: '8001972684' })).toMatchObject({ docNumber: '800197268', dv: '4' })
    // Al editar uno ya guardado así, su documento no cambia.
    expect(validateThirdParty({ ...base, docNumber: '8001972684' }, false).docNumber).toBe('8001972684')
    expect(validateThirdParty({ ...base, docNumber: '8001972685' }).docNumber).toBe('8001972685')
    expect(validateThirdParty({ ...base, kind: 'NATURAL', docType: 'CC', docNumber: '8001972684' }).docNumber).toBe('8001972684')
  })

  it('rechaza DV incorrecto, documento con letras para NIT y jurídica con cédula', () => {
    expect(() => validateThirdParty({ ...base, dv: '5' })).toThrow(expect.objectContaining({ code: 'THIRD_PARTY_DV_INVALID' }))
    expect(() => validateThirdParty({ ...base, docNumber: '80019A' })).toThrow(expect.objectContaining({ code: 'THIRD_PARTY_DOCUMENT_INVALID' }))
    expect(() => validateThirdParty({ ...base, docType: 'CC' })).toThrow(expect.objectContaining({ code: 'THIRD_PARTY_KIND_INVALID' }))
  })

  it('exige un rol, plazo válido y correo válido', () => {
    expect(() => validateThirdParty({ ...base, isSupplier: false })).toThrow(expect.objectContaining({ code: 'THIRD_PARTY_ROLE_REQUIRED' }))
    expect(() => validateThirdParty({ ...base, paymentTermDays: 400 })).toThrow(expect.objectContaining({ code: 'THIRD_PARTY_TERM_INVALID' }))
    expect(() => validateThirdParty({ ...base, email: 'x@' })).toThrow(expect.objectContaining({ code: 'THIRD_PARTY_EMAIL_INVALID' }))
    expect(validateThirdParty({ ...base, kind: 'NATURAL', docType: 'CE', docNumber: 'ab-123' })).toMatchObject({ docNumber: 'AB-123', dv: null, paymentTermDays: 0 })
  })

  it('perfil: SIMPLE excluye gran contribuyente; la versión vigente se elige por fecha', () => {
    const flags = { vatResponsible: true, incResponsible: false, largeTaxpayer: true, selfWithholder: false, simpleRegime: true, invoicingObligation: true }

    expect(() => validateTaxProfile({ ...flags, validFrom: '2026-01-01', reason: 'RUT' })).toThrow(expect.objectContaining({ code: 'THIRD_PARTY_PROFILE_CONFLICT' }))
    expect(() => validateTaxProfile({ ...flags, simpleRegime: false, validFrom: '2026-02-30', reason: 'RUT' })).toThrow(expect.objectContaining({ code: 'THIRD_PARTY_PROFILE_DATE_INVALID' }))
    const versions = [
      { id: 'a', validFrom: '2026-01-01', validTo: '2026-07-01' },
      { id: 'b', validFrom: '2026-07-01', validTo: null }
    ]

    expect(profileAt(versions, '2025-12-31')).toBeNull()
    expect(profileAt(versions, '2026-06-30')?.id).toBe('a')
    expect(profileAt(versions, '2026-07-01')?.id).toBe('b')
  })
})
