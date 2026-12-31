import {
  ConfigurationIdentity
} from '../../domain/entities/app-configuration.entity'
import {
  ConfigurationEventSource
} from '../../domain/entities/configuration-event.entity'
import {
  ConfigurationRepository
} from '../../domain/repositories/app-configuration.repository'
import {
 assertStoreSettingsAfter, noPrimaryCiiu, PrimaryCiiuLookup, StoreCountryLookup, unknownStoreCountry
} from './store-settings-consistency'

export class ResetConfigurationUseCase {
  constructor(
    private readonly repository: ConfigurationRepository,
    private readonly primaryCiiu: PrimaryCiiuLookup = noPrimaryCiiu,
    private readonly storeCountry: StoreCountryLookup = unknownStoreCountry
  ) {}

  async execute(
    identity: ConfigurationIdentity,
    actorId?: string,
    source?: ConfigurationEventSource
  ) {
    // H7: restablecer taxDefaultCode/taxActivity no puede dejar taxEnabled sin categoría resoluble.
    await assertStoreSettingsAfter(this.repository, [{ ...identity, value: undefined }], this.primaryCiiu, this.storeCountry)

    return this.repository.reset(
      identity,
      actorId,
      source
    )
  }
}
