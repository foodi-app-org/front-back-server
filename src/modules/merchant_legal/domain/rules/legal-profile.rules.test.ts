/** @jest-environment node */
import { StoreLegalInput } from '../entities/store-legal-profile.entity'
import { activityCodesOf, computeNitVerificationDigit, validateStoreLegalInput } from './legal-profile.rules'

const base = (over: Partial<StoreLegalInput> = {}): StoreLegalInput => ({
  personType: 'NATURAL',
  documentType: 'CC',
  documentNumber: '1.020.304.050',
  businessName: 'Pedro Pérez',
  taxRegime: 'NO_RESPONSABLE_IVA',
  primaryActivity: '5611',
  secondaryActivities: ['4711'],
  acceptTerms: true,
  acceptPrivacy: true,
  acceptFundsOrigin: true,
  ...over
})

describe('validateStoreLegalInput', () => {
  it('acepta una persona natural válida', () => {
    expect(validateStoreLegalInput(base())).toEqual([])
  })

  it('exige NIT y representante legal para persona jurídica', () => {
    const errors = validateStoreLegalInput(base({ personType: 'JURIDICA', documentType: 'CC' }))
    expect(errors).toContain('Una persona jurídica debe registrarse con NIT')
    expect(errors).toContain('El representante legal es obligatorio para persona jurídica')
  })

  it('ONB-14: rechaza persona jurídica no responsable de IVA; la natural sí puede serlo', () => {
    const juridica = {
      personType: 'JURIDICA',
      documentType: 'NIT',
      documentNumber: '900123456',
      businessName: 'Comidas SAS',
      legalRepresentative: 'Ana Gómez',
      legalRepresentativeDocument: '52123456',
      taxRegime: 'NO_RESPONSABLE_IVA'
    } as const
    expect(validateStoreLegalInput(base(juridica))).toEqual(['Una persona jurídica no puede ser no responsable de IVA'])
    expect(validateStoreLegalInput(base({ taxRegime: 'NO_RESPONSABLE_IVA' }))).toEqual([])
  })

  it('acepta persona jurídica completa', () => {
    expect(validateStoreLegalInput(base({
      personType: 'JURIDICA',
      documentType: 'NIT',
      documentNumber: '900123456',
      businessName: 'Comidas SAS',
      legalRepresentative: 'Ana Gómez',
      legalRepresentativeDocument: '52123456',
      taxRegime: 'RESPONSABLE_IVA'
    }))).toEqual([])
  })

  it('limita a 3 secundarias sin repetidas ni igual a la principal', () => {
    expect(validateStoreLegalInput(base({ secondaryActivities: ['4711', '4719', '4721', '4729'] })))
      .toContain('Máximo 3 actividades secundarias')
    expect(validateStoreLegalInput(base({ secondaryActivities: ['5611'] })))
      .toContain('Las actividades económicas no pueden repetirse')
  })

  it('exige actividad principal y aceptaciones legales', () => {
    const errors = validateStoreLegalInput(base({ primaryActivity: '', acceptTerms: false, acceptPrivacy: false, acceptFundsOrigin: false }))
    expect(errors).toEqual(expect.arrayContaining([
      'Debes seleccionar la actividad económica principal',
      'Debes aceptar los términos y condiciones',
      'Debes autorizar el tratamiento de datos personales',
      'Debes declarar el origen lícito de los fondos'
    ]))
  })

  it('rechaza input ausente', () => {
    expect(validateStoreLegalInput(null)).toHaveLength(1)
  })
})

describe('helpers', () => {
  it('calcula el DV del NIT (DIAN)', () => {
    expect(computeNitVerificationDigit('900123456')).toBe('8')
    expect(computeNitVerificationDigit('800197268')).toBe('4')
  })

  it('pone la principal primero', () => {
    expect(activityCodesOf(base())).toEqual(['5611', '4711'])
  })
})
