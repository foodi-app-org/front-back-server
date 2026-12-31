import {
  assertProfileDateReasonable,
  bogotaDate,
  type TaxProfileFlags,
  type TaxProfileVersion,
  type ThirdParty,
  type ThirdPartyInput,
  type ThirdPartyPage,
  type ThirdPartyRepository,
  type ThirdPartySearch,
  validateTaxProfile,
  validateThirdParty,
  validateThirdPartySearch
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

  /** Alta con su perfil tributario inicial (por defecto: sin responsabilidades, vigente desde hoy). `id` fijo: la importación masiva repite un alta sin duplicarla. */
  async create (input: ThirdPartyInput, profile: Partial<TaxProfileFlags> & { validFrom?: string | null } | null, actorId: string, id?: string): Promise<ThirdParty> {
    const data = validateThirdParty(input)
    const initial = validateTaxProfile({
      ...NO_RESPONSIBILITIES, ...(profile ?? {}), validFrom: profile?.validFrom ?? this.today(), reason: 'Registro del tercero'
    })

    assertProfileDateReasonable(initial.validFrom, this.today())

    return await this.repository.create(data, initial, actorId, this.today(), id)
  }

  /** El documento ya guardado se respeta tal cual: separar aquí su dígito cambiaría la identidad de un proveedor con facturas. */
  async update (id: string, input: ThirdPartyInput, actorId: string, expectedUpdatedAt?: string | null): Promise<ThirdParty> {
    return await this.repository.update(id, validateThirdParty(input, false), actorId, this.today(), expectedUpdatedAt)
  }

  /** Con deuda, anticipos, órdenes o mercancía sin factura exige confirmarlo (`confirmPending`). */
  async archive (id: string, actorId: string, confirmPending = false): Promise<ThirdParty> {
    return await this.repository.setStatus(id, 'ARCHIVED', actorId, this.today(), confirmPending)
  }

  async restore (id: string, actorId: string): Promise<ThirdParty> {
    return await this.repository.setStatus(id, 'ACTIVE', actorId, this.today())
  }

  /** Sin `correctsVersionId` programa una versión nueva; con él corrige la última, si ninguna factura la usó. */
  async scheduleProfile (id: string, input: TaxProfileFlags & { validFrom: string, reason: string }, actorId: string, correctsVersionId?: string | null): Promise<TaxProfileVersion[]> {
    const profile = validateTaxProfile(input)

    assertProfileDateReasonable(profile.validFrom, this.today())

    return correctsVersionId
      ? await this.repository.correctProfile(id, correctsVersionId, profile, actorId)
      : await this.repository.scheduleProfile(id, profile, actorId)
  }

  async profiles (id: string): Promise<TaxProfileVersion[]> {
    return await this.repository.profiles(id)
  }
}
