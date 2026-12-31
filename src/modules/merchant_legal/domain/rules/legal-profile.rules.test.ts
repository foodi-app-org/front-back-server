/** @jest-environment node */
import { StoreLegalInput } from '../entities/store-legal-profile.entity'
import {
  activityCodesOf, computeNitVerificationDigit, fiscalResponsibilityErrors,
  LEGAL_ENTITY_INC_ERROR, LEGAL_ENTITY_VAT_ERROR, validateLegalProfileUpdate, validateStoreLegalInput,
  VAT_REGIME_MISMATCH_ERROR, vatResponsibilityMismatch
} from './legal-profile.rules'

describe('alta de comercio con responsabilidades declaradas', () => {
  it('acepta SIMPLE no responsable de IVA y persona natural no responsable de INC', () => {
    expect(validateStoreLegalInput(base({ taxRegime: 'REGIMEN_SIMPLE', vatResponsible: false, incResponsible: false }))).toEqual([])
    expect(validateStoreLegalInput(base({ taxRegime: 'REGIMEN_SIMPLE' }))).toEqual([])
  })

  it('rechaza la combinación incoherente con el régimen', () => {
    expect(validateStoreLegalInput(base({ taxRegime: 'RESPONSABLE_IVA', vatResponsible: false }))).toContain(VAT_REGIME_MISMATCH_ERROR)
    expect(validateStoreLegalInput(base({ taxRegime: 'NO_RESPONSABLE_IVA', vatResponsible: true }))).toContain(VAT_REGIME_MISMATCH_ERROR)
  })

  it('persona jurídica: no puede declararse no responsable de INC; sí no responsable de IVA dentro del SIMPLE', () => {
    const juridica = { personType: 'JURIDICA', documentType: 'NIT', documentNumber: '900123456', legalRepresentative: 'Ana Ruiz', legalRepresentativeDocument: '1020304050' } as const

    expect(validateStoreLegalInput(base({ ...juridica, taxRegime: 'RESPONSABLE_IVA', incResponsible: false }))).toEqual([LEGAL_ENTITY_INC_ERROR])
    expect(validateStoreLegalInput(base({ ...juridica, taxRegime: 'REGIMEN_SIMPLE', vatResponsible: false, incResponsible: true }))).toEqual([])
    // El mensaje de IVA no se duplica aunque dos reglas lo detecten.
    expect(validateStoreLegalInput(base({ ...juridica, taxRegime: 'NO_RESPONSABLE_IVA' })).filter(e => e === LEGAL_ENTITY_VAT_ERROR)).toHaveLength(1)
  })

  it('rechaza valores que no son booleanos', () => {
    expect(validateStoreLegalInput(base({ vatResponsible: 'si' as never }))).toContain('La responsabilidad de IVA no es válida')
  })
})

describe('C1: coherencia entre régimen y responsabilidad de IVA', () => {
  const now = new Date('2026-12-05T15:00:00Z')
  const input = (over: Record<string, unknown>) => ({ taxRegime: 'REGIMEN_SIMPLE', isFranchise: false, reason: 'Cambio', ...over }) as never

  it('RESPONSABLE_IVA no admite false; NO_RESPONSABLE_IVA no admite true; SIMPLE admite ambos; sin declarar siempre vale', () => {
    expect(vatResponsibilityMismatch('RESPONSABLE_IVA', false)).toBe(true)
    expect(vatResponsibilityMismatch('NO_RESPONSABLE_IVA', true)).toBe(true)
    expect(vatResponsibilityMismatch('REGIMEN_SIMPLE', false)).toBe(false)
    expect(vatResponsibilityMismatch('REGIMEN_SIMPLE', true)).toBe(false)
    expect(vatResponsibilityMismatch('RESPONSABLE_IVA', null)).toBe(false)
    expect(vatResponsibilityMismatch('NO_RESPONSABLE_IVA', undefined)).toBe(false)
  })

  it('validateLegalProfileUpdate rechaza la combinación incoherente y acepta la del SIMPLE', () => {
    expect(validateLegalProfileUpdate(input({ taxRegime: 'RESPONSABLE_IVA', vatResponsible: false }), now).errors).toContain(VAT_REGIME_MISMATCH_ERROR)
    expect(validateLegalProfileUpdate(input({ taxRegime: 'NO_RESPONSABLE_IVA', vatResponsible: true }), now).errors).toContain(VAT_REGIME_MISMATCH_ERROR)
    expect(validateLegalProfileUpdate(input({ vatResponsible: false }), now).errors).toEqual([])
    expect(validateLegalProfileUpdate(input({}), now).errors).toEqual([])
  })
})

describe('fiscalResponsibilityErrors (C2)', () => {
  it('persona jurídica: rechaza no responsable de IVA y no responsable de INC', () => {
    expect(fiscalResponsibilityErrors('JURIDICA', { taxRegime: 'NO_RESPONSABLE_IVA', incResponsible: false }))
      .toEqual([LEGAL_ENTITY_VAT_ERROR, LEGAL_ENTITY_INC_ERROR])
    expect(fiscalResponsibilityErrors('JURIDICA', { taxRegime: 'RESPONSABLE_IVA', incResponsible: false })).toEqual([LEGAL_ENTITY_INC_ERROR])
    expect(fiscalResponsibilityErrors('JURIDICA', { taxRegime: 'NO_RESPONSABLE_IVA', incResponsible: true })).toEqual([LEGAL_ENTITY_VAT_ERROR])
  })

  it('persona jurídica: acepta responsable, SIMPLE e INC sin declarar', () => {
    expect(fiscalResponsibilityErrors('JURIDICA', { taxRegime: 'RESPONSABLE_IVA', incResponsible: true })).toEqual([])
    expect(fiscalResponsibilityErrors('JURIDICA', { taxRegime: 'REGIMEN_SIMPLE', incResponsible: null })).toEqual([])
    expect(fiscalResponsibilityErrors('JURIDICA', { taxRegime: 'RESPONSABLE_IVA' })).toEqual([])
  })

  it('C1: persona jurídica solo deja de responder por IVA dentro del SIMPLE', () => {
    expect(fiscalResponsibilityErrors('JURIDICA', { taxRegime: 'REGIMEN_SIMPLE', vatResponsible: false })).toEqual([])
    expect(fiscalResponsibilityErrors('JURIDICA', { taxRegime: 'RESPONSABLE_IVA', vatResponsible: false })).toEqual([LEGAL_ENTITY_VAT_ERROR])
    expect(fiscalResponsibilityErrors('NATURAL', { taxRegime: 'REGIMEN_SIMPLE', vatResponsible: false })).toEqual([])
  })

  it('persona natural: puede declararse no responsable de IVA y de INC', () => {
    expect(fiscalResponsibilityErrors('NATURAL', { taxRegime: 'NO_RESPONSABLE_IVA', incResponsible: false })).toEqual([])
  })
})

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
