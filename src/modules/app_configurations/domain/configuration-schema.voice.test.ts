import { ConfigurationScope } from './entities/app-configuration.entity'
import { assertValidConfigurationValue } from './configuration-schema'

const check = (scope: ConfigurationScope, componentName: string, key: string, value: unknown) => () =>
  assertValidConfigurationValue({ scope, componentName, key, value })

describe('anuncios por voz de la caja', () => {
  it('StoreSettings.checkoutVoice: interruptor del comercio, solo booleano', () => {
    expect(check(ConfigurationScope.STORE, 'StoreSettings', 'checkoutVoice', true)).not.toThrow()
    expect(check(ConfigurationScope.STORE, 'StoreSettings', 'checkoutVoice', false)).not.toThrow()
    expect(check(ConfigurationScope.STORE, 'StoreSettings', 'checkoutVoice', 'true')).toThrow()
  })

  it('UserPreferences.voiceAnnouncements: preferencia personal, solo booleano', () => {
    expect(check(ConfigurationScope.USER, 'UserPreferences', 'voiceAnnouncements', false)).not.toThrow()
    expect(check(ConfigurationScope.USER, 'UserPreferences', 'voiceAnnouncements', 1)).toThrow()
  })
})
