import { childEnv } from './child-env'

describe('childEnv', () => {
  it('keeps the environment except the fiscal secrets', () => {
    expect(childEnv({ PATH: '/bin', POS_FISCAL_MASTER_KEY: 'k', pos_fiscal_grant: 'g' } as NodeJS.ProcessEnv)).toEqual({ PATH: '/bin' })
  })
})
