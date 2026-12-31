import {
 DocumentType,StoreLegalInput, StoreLegalProfile
} from '../../domain/entities/store-legal-profile.entity'
import {
  EconomicActivityRepository,
  StoreLegalProfileRepository
} from '../../domain/repositories/merchant-legal.repository'
import {
  activityCodesOf,
  computeNitVerificationDigit,
  normalizeDocumentNumber,
  TERMS_VERSION,
  validateStoreLegalInput
} from '../../domain/rules/legal-profile.rules'

export type LegalValidationResult =
  | { valid: true, activities: Array<{ eaId: string, isPrimary: boolean }> }
  | { valid: false, errors: string[] }

/**
 * Valida y persiste el perfil legal (vinculación) de un comercio.
 */
export class SaveStoreLegalProfileUseCase {
  constructor(
    private readonly activityRepository: EconomicActivityRepository,
    private readonly profileRepository: StoreLegalProfileRepository
  ) { }

  /**
   * Valida reglas de dominio + que las actividades existan en el catálogo.
   * Llamar ANTES de crear el comercio para fallar rápido.
   */
  async validate(input: StoreLegalInput | null | undefined): Promise<LegalValidationResult> {
    const errors = validateStoreLegalInput(input)

    if (errors.length || !input) return { valid: false, errors }

    const codes = activityCodesOf(input)
    const found = await this.activityRepository.findActiveByCodes(codes)
    const byCode = new Map(found.map(a => [a.eaCode, a.eaId]))
    const missing = codes.filter(c => !byCode.has(c))

    if (missing.length) {
      return { valid: false, errors: [`Actividad económica no válida: ${missing.join(', ')}`] }
    }

    return {
      valid: true,
      activities: codes.map((code, i) => ({ eaId: String(byCode.get(code)), isPrimary: i === 0 }))
    }
  }

  async execute(
    idStore: string,
    input: StoreLegalInput,
    activities: Array<{ eaId: string, isPrimary: boolean }>
  ): Promise<StoreLegalProfile> {
    const now = new Date()
    const documentNumber = normalizeDocumentNumber(input.documentNumber)

    return this.profileRepository.save({
      idStore,
      personType: input.personType,
      documentType: input.documentType,
      documentNumber,
      // El DV se calcula en servidor; nunca se confía en el del cliente.
      verificationDigit: input.documentType === DocumentType.NIT ? computeNitVerificationDigit(documentNumber) : null,
      businessName: input.businessName.trim(),
      legalRepresentative: input.legalRepresentative?.trim() || null,
      legalRepresentativeDocument: normalizeDocumentNumber(input.legalRepresentativeDocument) || null,
      taxRegime: input.taxRegime,
      // C1/D-11: lo declarado en el alta; sin declarar queda null y se deriva al cobrar.
      vatResponsible: typeof input.vatResponsible === 'boolean' ? input.vatResponsible : null,
      incResponsible: typeof input.incResponsible === 'boolean' ? input.incResponsible : null,
      termsVersion: TERMS_VERSION,
      acceptedTermsAt: now,
      acceptedPrivacyAt: now,
      acceptedFundsOriginAt: now
    }, activities)
  }
}
