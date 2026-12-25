import { assertValidConfigurationValue } from './configuration-schema'
import { ConfigurationScope } from './entities/app-configuration.entity'

const check = (value: unknown) => () =>
  assertValidConfigurationValue({ scope: ConfigurationScope.USER, componentName: 'UserPreferences', key: 'toastPosition', value })

describe('posición de los avisos', () => {
  it.each([
    'top-left', 'top-center', 'top-right',
    'center-left', 'center', 'center-right',
    'bottom-left', 'bottom-center', 'bottom-right'
  ])('admite %s', (position) => { expect(check(position)).not.toThrow() })

  it('rechaza una posición desconocida', () => { expect(check('middle')).toThrow() })
})
