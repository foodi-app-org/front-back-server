import { StoreLegalProfileView } from '../../domain/entities/store-legal-profile.entity'
import { LegalProfileError } from '../../domain/errors/legal-profile.error'
import { StoreLegalProfileRepository } from '../../domain/repositories/merchant-legal.repository'

/** Versiones recientes que se muestran en el historial del perfil fiscal. */
export const FISCAL_VERSION_HISTORY_LIMIT = 30

/**
 * Perfil fiscal de la tienda para su propietario: estado vigente y versiones recientes con su estado
 * (vigente, programada, pasada o reemplazada). null si la tienda aún no tiene perfil legal.
 */
export class GetStoreLegalProfileUseCase {
  constructor(
    private readonly profileRepository: Pick<StoreLegalProfileRepository, 'findFiscalView'>,
    private readonly clock: () => Date = () => new Date()
  ) { }

  async execute(idStore: string): Promise<StoreLegalProfileView | null> {
    if (!idStore) throw new LegalProfileError('Comercio no identificado')

    return this.profileRepository.findFiscalView(idStore, this.clock(), FISCAL_VERSION_HISTORY_LIMIT)
  }
}
