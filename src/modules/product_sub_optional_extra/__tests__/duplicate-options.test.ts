import { CreateProductSubOptionalUseCase } from '../application/use-cases/product-sub-optional-extra.usecase'
import { UpdateProductSubOptionalUseCase } from '../application/use-cases/update-product-sub-optional-extra.usecase'
import { findDuplicateOption, normalizeOptionName } from '../domain/entities/product-sub-optional-extra.entity'

const options = [
  { opSubExPid: 'op-1', exCode: 'c1', exCodeOptionExtra: 'L1', OptionalSubProName: 'BBQ' },
  { opSubExPid: 'op-2', exCode: 'c2', exCodeOptionExtra: 'L1', OptionalSubProName: 'Ajo' }
]
const fakeRepo = () => {
  const created: unknown[] = []
  const updated: unknown[] = []

  return {
    created,
    updated,
    repo: {
      getAllByExtraCode: async () => options,
      create: async (entity: unknown) => { created.push(entity)

 return entity },
      finByopSubExPid: async (id: string) => options.find(option => option.opSubExPid === id) ?? null,
      findByCode: async (code: string) => options.find(option => option.exCode === code) ?? null,
      updateByOpSubExPid: async (_id: string, data: unknown) => { updated.push(data)

 return data },
      updateByExCode: async (_code: string, data: unknown) => { updated.push(data)

 return data }
    } as never
  }
}

describe('opciones duplicadas en una lista', () => {
  it('normaliza mayúsculas y espacios', () => {
    expect(normalizeOptionName('  Salsa   BBQ ')).toBe('salsa bbq')
    expect(findDuplicateOption(options, ' bbq ')?.opSubExPid).toBe('op-1')
    expect(findDuplicateOption(options, 'Mostaza')).toBeUndefined()
  })

  it('crear rechaza un nombre repetido y acepta uno nuevo', async () => {
    const { repo, created } = fakeRepo()
    const useCase = new CreateProductSubOptionalUseCase(repo)
    const duplicate = await useCase.execute({ exCodeOptionExtra: 'L1', OptionalSubProName: '  bbq', pId: 'p', exCode: 'x' }, 'store')

    expect(duplicate).toMatchObject({ success: false, message: '«bbq» ya está en esta lista.' })
    expect(created).toHaveLength(0)

    const ok = await useCase.execute({ exCodeOptionExtra: 'L1', OptionalSubProName: ' Mostaza ', pId: 'p', exCode: 'y' }, 'store')

    expect(ok.success).toBe(true)
    expect((created[0] as { OptionalSubProName: string }).OptionalSubProName).toBe('Mostaza')
  })

  it('renombrar no puede chocar con otra opción, pero sí consigo misma', async () => {
    const { repo, updated } = fakeRepo()
    const useCase = new UpdateProductSubOptionalUseCase(repo)

    expect((await useCase.execute({ opSubExPid: 'op-2', OptionalSubProName: 'BBQ' }, 'store')).success).toBe(false)
    expect((await useCase.execute({ opSubExPid: 'op-1', OptionalSubProName: 'bbq' }, 'store')).success).toBe(true)
    expect(updated).toHaveLength(1)
  })
})
