import { ResetConfigurationUseCase } from '../application/use-cases/reset-configuration.usecase'
import { UpsertConfigurationUseCase } from '../application/use-cases/upsert-configuration.usecase'
import { UpsertConfigurationsUseCase } from '../application/use-cases/upsert-configurations.usecase'
import { assertValidConfigurationValue } from './configuration-schema'
import { ConfigurationScope } from './entities/app-configuration.entity'
import type { ConfigurationRepository } from './repositories/app-configuration.repository'

const check = (key: string, value: unknown) => () =>
  assertValidConfigurationValue({ scope: ConfigurationScope.STORE, componentName: 'StoreSettings', key, value })

describe('StoreSettings: llaves de impuestos', () => {
  it('acepta valores válidos', () => {
    expect(check('taxEnabled', true)).not.toThrow()
    expect(check('taxActivity', 'RESTAURANT_INC')).not.toThrow()
    expect(check('taxDefaultCode', 'IVA_19')).not.toThrow()
    expect(check('deliveryTaxable', false)).not.toThrow()
    expect(check('pricesIncludeTax', true)).not.toThrow()
  })

  it('rechaza tipos y opciones inválidas', () => {
    expect(check('taxEnabled', 'true')).toThrow()
    expect(check('taxActivity', 'BAR')).toThrow()
    expect(check('taxDefaultCode', 'IVA_16')).toThrow()
    expect(check('deliveryTaxable', 1)).toThrow()
  })
})

describe('H7: StoreSettings con taxEnabled requiere categoría resoluble (estado resultante)', () => {
  const repo = (stored: Record<string, unknown>) => {
    const r = {
      findAll: jest.fn(async () => Object.entries(stored).map(([key, value]) => ({ key, value }))),
      upsert: jest.fn(async (input: unknown) => input),
      upsertMany: jest.fn(async (inputs: unknown) => inputs),
      reset: jest.fn(async () => true)
    }

    return { r, repository: r as unknown as ConfigurationRepository }
  }
  const input = (key: string, value: unknown) => ({ scope: ConfigurationScope.STORE, ownerId: 'store-1', componentName: 'StoreSettings', key, value })

  it('R4.08: activar exige tienda en Colombia; otro país siempre se rechaza; sin país solo al activar', async () => {
    const co = async () => 'CO'
    const ec = async () => 'Ecuador'
    const none = async () => null
    const withActivity = { taxActivity: 'RETAIL_IVA' }

    await expect(new UpsertConfigurationUseCase(repo(withActivity).repository, undefined, co).execute(input('taxEnabled', true))).resolves.toBeDefined()
    const { r, repository } = repo(withActivity)

    await expect(new UpsertConfigurationUseCase(repository, undefined, ec).execute(input('taxEnabled', true))).rejects.toThrow('Colombia')
    expect(r.upsert).not.toHaveBeenCalled()
    await expect(new UpsertConfigurationsUseCase(repo(withActivity).repository, undefined, none).execute([input('taxEnabled', true)])).rejects.toThrow('Colombia')
    // Ya activos: sin país (legado) se puede seguir editando.
    await expect(new UpsertConfigurationUseCase(repo({ ...withActivity, taxEnabled: true }).repository, undefined, none).execute(input('receiptCopies', 2))).resolves.toBeDefined()
    // C2: con otro país (legado) se editan preferencias no fiscales; cambiar llaves fiscales manteniendo impuestos, no.
    await expect(new UpsertConfigurationUseCase(repo({ ...withActivity, taxEnabled: true }).repository, undefined, ec).execute(input('receiptCopies', 2))).resolves.toBeDefined()
    for (const [key, value] of [['taxActivity', 'RESTAURANT_INC'], ['taxDefaultCode', 'IVA_19'], ['pricesIncludeTax', false], ['deliveryTaxable', true], ['taxEnabled', true]] as const) {
      const legacy = repo({ ...withActivity, taxEnabled: true })

      await expect(new UpsertConfigurationUseCase(legacy.repository, undefined, ec).execute(input(key, value))).rejects.toThrow('Colombia')
      expect(legacy.r.upsert).not.toHaveBeenCalled()
    }
    await expect(new UpsertConfigurationsUseCase(repo({ ...withActivity, taxEnabled: true }).repository, undefined, ec).execute([input('receiptCopies', 2), input('taxActivity', 'RESTAURANT_INC')])).rejects.toThrow('Colombia')
    await expect(new ResetConfigurationUseCase(repo({ ...withActivity, taxEnabled: true, taxDefaultCode: 'IVA_19' }).repository, undefined, ec).execute({ scope: ConfigurationScope.STORE, ownerId: 'store-1', componentName: 'StoreSettings', key: 'taxDefaultCode' })).rejects.toThrow('Colombia')
    // Desactivar nunca consulta el país.
    await expect(new UpsertConfigurationUseCase(repo({ ...withActivity, taxEnabled: true }).repository, undefined, ec).execute(input('taxEnabled', false))).resolves.toBeDefined()
  })

  it('activar sin actividad ni default → rechazo sin escribir', async () => {
    const { r, repository } = repo({})

    await expect(new UpsertConfigurationUseCase(repository).execute(input('taxEnabled', true))).rejects.toThrow(/taxActivity|taxDefaultCode/)
    expect(r.upsert).not.toHaveBeenCalled()
  })

  it('activar con actividad guardada, o junto con taxDefaultCode en la misma operación → ok', async () => {
    await expect(new UpsertConfigurationUseCase(repo({ taxActivity: 'RESTAURANT_INC' }).repository).execute(input('taxEnabled', true))).resolves.toBeDefined()
    const { r, repository } = repo({})

    await new UpsertConfigurationsUseCase(repository).execute([input('taxEnabled', true), input('taxDefaultCode', 'IVA_19')])
    expect(r.upsertMany).toHaveBeenCalled()
  })

  it('reset de la única fuente del default con taxEnabled=true → rechazo; desactivar siempre se permite', async () => {
    const { r, repository } = repo({ taxEnabled: true, taxDefaultCode: 'IVA_19' })

    await expect(new ResetConfigurationUseCase(repository).execute({ scope: ConfigurationScope.STORE, ownerId: 'store-1', componentName: 'StoreSettings', key: 'taxDefaultCode' })).rejects.toThrow()
    expect(r.reset).not.toHaveBeenCalled()
    await expect(new UpsertConfigurationUseCase(repo({ taxEnabled: true }).repository).execute(input('taxEnabled', false))).resolves.toBeDefined()
  })

  it('activar sin taxActivity con CIIU del comercio → permitido; sin CIIU ni taxActivity → rechazado', async () => {
    const lookup = jest.fn(async (_: string) => '5611' as string | null)
    const { r, repository } = repo({})

    await expect(new UpsertConfigurationUseCase(repository, lookup).execute(input('taxEnabled', true))).resolves.toBeDefined()
    expect(lookup).toHaveBeenCalledWith('store-1')
    expect(r.upsert).toHaveBeenCalled()

    const none = repo({})

    await expect(new UpsertConfigurationUseCase(none.repository, async () => null).execute(input('taxEnabled', true))).rejects.toThrow(/CIIU/)
    expect(none.r.upsert).not.toHaveBeenCalled()
    await expect(new UpsertConfigurationsUseCase(repo({}).repository, async () => null).execute([input('taxEnabled', true)])).rejects.toThrow()
  })

  it('reset de taxActivity con CIIU presente sigue siendo válido; el CIIU solo se consulta si hace falta', async () => {
    const lookup = jest.fn(async () => '4711')
    const { r, repository } = repo({ taxEnabled: true, taxActivity: 'RETAIL_IVA' })

    await new ResetConfigurationUseCase(repository, lookup).execute({ scope: ConfigurationScope.STORE, ownerId: 'store-1', componentName: 'StoreSettings', key: 'taxActivity' })
    expect(r.reset).toHaveBeenCalled()
    const lazy = jest.fn(async () => '4711')

    await new UpsertConfigurationUseCase(repo({ taxActivity: 'RESTAURANT_INC' }).repository, lazy).execute(input('taxEnabled', true))
    await new UpsertConfigurationUseCase(repo({}).repository, lazy).execute(input('taxEnabled', false))
    expect(lazy).not.toHaveBeenCalled()
  })

  it('scope distinto de STORE no consulta el CIIU', async () => {
    const lookup = jest.fn(async () => '5611')

    await expect(new UpsertConfigurationUseCase(repo({}).repository, lookup)
      .execute({ ...input('taxEnabled', true), scope: ConfigurationScope.USER })).rejects.toThrow()
    expect(lookup).not.toHaveBeenCalled()
  })
})
