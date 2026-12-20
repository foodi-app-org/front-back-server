import {
  bogotaDate,
  validateTaxProfile,
  validateThirdParty,
  validateThirdPartySearch,
  type TaxProfileFlags,
  type TaxProfileVersion,
  type ThirdParty,
  type ThirdPartyInput,
  type ThirdPartyPage,
  type ThirdPartyRepository,
  type ThirdPartySearch
} from '../domain/third-party'

const NO_RESPONSIBILITIES: TaxProfileFlags = {
  vatResponsible: false, incResponsible: false, largeTaxpayer: false, selfWithholder: false, simpleRegime: false, invoicingObligation: false
}

/** Casos de uso del maestro de terceros. El backend valida todo; el front solo previsualiza. */
export class ThirdPartiesService {
  constructor (private readonly repository: ThirdPartyRepository, private readonly today: () => string = () => bogotaDate()) {}

  async search (filter: ThirdPartySearch): Promise<ThirdPartyPage> {
    return await this.repository.search(validateThirdPartySearch(filter), this.today())
  }

  async get (id: string): Promise<ThirdParty | null> {
    return await this.repository.findById(id, this.today())
  }

  /** Alta con su perfil tributario inicial (por defecto: sin responsabilidades, vigente desde hoy). */
  async create (input: ThirdPartyInput, profile: Partial<TaxProfileFlags> & { validFrom?: string | null } | null, actorId: string): Promise<ThirdParty> {
    const data = validateThirdParty(input)
    const initial = validateTaxProfile({
      ...NO_RESPONSIBILITIES, ...(profile ?? {}), validFrom: profile?.validFrom ?? this.today(), reason: 'Registro del tercero'
    })
    return await this.repository.create(data, initial, actorId, this.today())
  }

  async update (id: string, input: ThirdPartyInput, actorId: string): Promise<ThirdParty> {
    return await this.repository.update(id, validateThirdParty(input), actorId, this.today())
  }

  async archive (id: string, actorId: string): Promise<ThirdParty> {
    return await this.repository.setStatus(id, 'ARCHIVED', actorId, this.today())
  }

  async restore (id: string, actorId: string): Promise<ThirdParty> {
    return await this.repository.setStatus(id, 'ACTIVE', actorId, this.today())
  }

  async scheduleProfile (id: string, input: TaxProfileFlags & { validFrom: string, reason: string }, actorId: string): Promise<TaxProfileVersion[]> {
    return await this.repository.scheduleProfile(id, validateTaxProfile(input), actorId)
  }

  async profiles (id: string): Promise<TaxProfileVersion[]> {
    return await this.repository.profiles(id)
  }
}
