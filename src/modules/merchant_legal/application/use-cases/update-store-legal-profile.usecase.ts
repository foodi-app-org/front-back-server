import {
 StoreFiscalChangeResult, StoreLegalProfileUpdateInput, StoreTaxProfileVersion
} from '../../domain/entities/store-legal-profile.entity'
import { LegalProfileError } from '../../domain/errors/legal-profile.error'
import { StoreLegalProfileRepository } from '../../domain/repositories/merchant-legal.repository'
import { validateLegalProfileUpdate } from '../../domain/rules/legal-profile.rules'

/**
 * R4.02 (ONB-15/PRF-13): cambio del perfil fiscal después del onboarding, con versión (R4.04).
 * Las ventas emitidas no cambian: el impuesto de cada línea vive en su snapshot
 * (`product_models_sold`), y `loadTaxProfile` resuelve la versión vigente en la fecha de la venta.
 */
export class UpdateStoreLegalProfileUseCase {
  constructor(
    private readonly profileRepository: Pick<StoreLegalProfileRepository, 'applyFiscalChange' | 'cancelScheduledVersion'>,
    private readonly clock: () => Date = () => new Date()
  ) { }

  async execute(idStore: string, actorId: string, input: StoreLegalProfileUpdateInput): Promise<StoreFiscalChangeResult> {
    if (!idStore) throw new LegalProfileError('Comercio no identificado')
    if (!actorId) throw new LegalProfileError('No fue posible identificar al usuario autenticado')
    const now = this.clock()
    const { errors, effectiveFrom } = validateLegalProfileUpdate(input, now)

    if (errors.length) throw new LegalProfileError(errors.join('. '))

    return this.profileRepository.applyFiscalChange(idStore, {
      taxRegime: input.taxRegime,
      isFranchise: input.isFranchise,
      incResponsible: typeof input.incResponsible === 'boolean' ? input.incResponsible : null,
      vatResponsible: typeof input.vatResponsible === 'boolean' ? input.vatResponsible : null,
      exemptProducer: typeof input.exemptProducer === 'boolean' ? input.exemptProducer : null,
      tradeName: input.tradeName?.trim() || null
    }, { effectiveFrom, actorId, reason: input.reason.trim() }, now, input.expectedVersionId)
  }

  /** H5: el propietario anula un cambio programado que aún no rige. */
  async cancelScheduled(idStore: string, stpvId: string): Promise<StoreTaxProfileVersion> {
    if (!idStore) throw new LegalProfileError('Comercio no identificado')
    if (!stpvId) throw new LegalProfileError('Cambio programado no identificado')

    return this.profileRepository.cancelScheduledVersion(idStore, stpvId, this.clock())
  }
}
