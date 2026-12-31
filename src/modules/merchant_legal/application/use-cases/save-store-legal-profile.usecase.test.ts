import {
 DocumentType, PersonType, type StoreLegalInput, type StoreLegalProfile, TaxRegime
} from '../../domain/entities/store-legal-profile.entity'
import type { EconomicActivityRepository, StoreLegalProfileRepository } from '../../domain/repositories/merchant-legal.repository'
import { SaveStoreLegalProfileUseCase } from './save-store-legal-profile.usecase'

/** Repositorio en memoria: guarda el perfil tal como lo entrega el caso de uso. */
class InMemoryProfiles implements Pick<StoreLegalProfileRepository, 'save'> {
  readonly saved = new Map<string, StoreLegalProfile>()

  async save (profile: Parameters<StoreLegalProfileRepository['save']>[0]): Promise<StoreLegalProfile> {
    const stored = { ...profile, slpId: `slp-${this.saved.size + 1}`, createdAt: new Date(), updatedAt: new Date() } as StoreLegalProfile

    this.saved.set(profile.idStore, stored)

    return stored
  }
}

const input = (extra: Partial<StoreLegalInput> = {}): StoreLegalInput => ({
  personType: PersonType.JURIDICA, documentType: DocumentType.NIT, documentNumber: '900123456', businessName: ' Comercio SAS ',
  taxRegime: TaxRegime.REGIMEN_SIMPLE, primaryActivity: '5611', acceptTerms: true, acceptPrivacy: true, acceptFundsOrigin: true, ...extra
})

describe('C1/D-11: responsabilidades declaradas en el alta', () => {
  const setup = () => {
    const profiles = new InMemoryProfiles()
    const useCase = new SaveStoreLegalProfileUseCase({} as EconomicActivityRepository, profiles as unknown as StoreLegalProfileRepository)
    const save = async (idStore: string, extra: Partial<StoreLegalInput>) => {
      const returned = await useCase.execute(idStore, input(extra), [{ eaId: 'ea-1', isPrimary: true }])

      expect(profiles.saved.get(idStore)).toBe(returned)

      return [returned.vatResponsible, returned.incResponsible]
    }

    return { save }
  }

  it('lo declarado se guarda con su valor, también cuando es false', async () => {
    const { save } = setup()

    expect(await save('s-1', { vatResponsible: true, incResponsible: true })).toEqual([true, true])
    expect(await save('s-2', { vatResponsible: false, incResponsible: false })).toEqual([false, false])
    expect(await save('s-3', { vatResponsible: true, incResponsible: false })).toEqual([true, false])
    expect(await save('s-4', { vatResponsible: false, incResponsible: true })).toEqual([false, true])
  })

  it('sin declarar (omitido o null) queda null, nunca false', async () => {
    const { save } = setup()

    expect(await save('s-5', {})).toEqual([null, null])
    expect(await save('s-6', { vatResponsible: null, incResponsible: null })).toEqual([null, null])
  })
})
