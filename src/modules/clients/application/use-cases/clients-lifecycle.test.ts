import {
 CLIENT_STATUS, ClientListQuery, Clients, ClientStatus
} from '../../domain/entities/clients.entity'
import { ClientsRepository } from '../../domain/repositories/clients.repository'
import { escapeLikeTerm, normalizeSearchTerm } from '../../infrastructure/repositories/search-term'
import { validateClientProfile } from './client-profile.input'
import { DeleteClientUseCase } from './delete-client.usecase'
import { GetClientByIdUseCase } from './get-client-by-id.usecase'
import { ListClientsUseCase } from './list-clients.usecase'
import { SetClientStatusUseCase } from './set-client-status.usecase'
import { UpdateClientUseCase } from './update-client.usecase'

const STORE = 'store-a'
const OTHER_STORE = 'store-b'

interface Row {
  cliId: string
  idStore: string
  clState: number
  clientName: string | null
  clientLastName: string | null
  clientAddress: string | null
  clientNumber: string | null
  ccClient: string | null
  gender: number
  createdAt: Date
  updatedAt: Date
}

const makeRow = (overrides: Partial<Row> = {}): Row => ({
  cliId: 'c1',
  idStore: STORE,
  clState: CLIENT_STATUS.ACTIVE,
  clientName: 'Ana',
  clientLastName: 'Gómez',
  clientAddress: null,
  clientNumber: '3001234567',
  ccClient: '123',
  gender: 2,
  createdAt: new Date('2026-01-01T10:00:00Z'),
  updatedAt: new Date('2026-01-01T10:00:00Z'),
  ...overrides
})

/**
 * Repositorio en memoria que simula un tenant (un esquema). Registra llamadas de escritura
 * para verificar que las reglas de negocio no escriben cuando no deben.
 */
class FakeClientsRepository implements ClientsRepository {
  rows = new Map<string, Row>()

  salesByClient = new Map<string, number>()

  writes = { setStatus: 0, updateProfile: 0, create: 0 }

  duplicateDocumentOnUpdate = false

  seed(...rows: Row[]) {
    rows.forEach(row => this.rows.set(row.cliId, row))

    return this
  }

  private asClient(row: Row | undefined): Clients | null {
    return row ? (row as unknown as Clients) : null
  }

  async create(): Promise<Clients | null> {
    this.writes.create += 1

    return null
  }

  async getAll(): Promise<null> { return null }

  async findById(id: string): Promise<Clients | null> {
    const row = this.rows.get(id)

    return row && row.clState === CLIENT_STATUS.ACTIVE ? this.asClient(row) : null
  }

  async findAnyById(id: string): Promise<Clients | null> {
    return this.asClient(this.rows.get(id))
  }

  async findByLegalId(): Promise<Clients | null> { return null }

  async list(query: ClientListQuery) {
    const items = [...this.rows.values()].filter(row => {
      if (row.idStore !== query.idStore) return false
      if (row.clState === CLIENT_STATUS.DELETED) return false

      return query.status === 'active' ? row.clState > 0 : row.clState === 0
    })

    return { items: items.slice(0, query.pageSize) as unknown as Clients[], totalRecords: items.length }
  }

  async countByStatus(idStore: string) {
    const rows = [...this.rows.values()].filter(r => r.idStore === idStore && r.clState !== CLIENT_STATUS.DELETED)

    return {
      active: rows.filter(r => r.clState > 0).length,
      inactive: rows.filter(r => r.clState === 0).length
    }
  }

  async updateProfile(cliId: string, idStore: string, patch: Partial<Row>, expected?: Date): Promise<Clients | null> {
    this.writes.updateProfile += 1
    if (this.duplicateDocumentOnUpdate) {
      const error = new Error('unique')

      error.name = 'SequelizeUniqueConstraintError'
      throw error
    }
    const row = this.rows.get(cliId)

    if (!row || row.idStore !== idStore) return null
    if (expected && row.updatedAt.getTime() !== expected.getTime()) return null
    Object.assign(row, patch, { updatedAt: new Date('2026-02-01T00:00:00Z') })

    return this.asClient(row)
  }

  async setStatus(cliId: string, idStore: string, status: ClientStatus): Promise<boolean> {
    this.writes.setStatus += 1
    const row = this.rows.get(cliId)

    if (!row || row.idStore !== idStore) return false
    row.clState = status

    return true
  }

  async countSalesReferencing(cliId: string): Promise<number> {
    return this.salesByClient.get(cliId) ?? 0
  }

  // Mesas y pedidos en espera reales: clients/__tests__/clients.integration.test.ts
  async countOpenOrdersReferencing(): Promise<number> { return 0 }

  async deleteIfUnreferenced(cliId: string, idStore: string) {
    if ((this.salesByClient.get(cliId) ?? 0) > 0) return 'has-history' as const

    return await this.setStatus(cliId, idStore, -1) ? 'deleted' as const : 'missing' as const
  }
}

const profile = {
  clientName: 'Ana',
  clientLastName: 'Gómez',
  clientAddress: 'Prefiere mesa junto a la ventana',
  clientNumber: '3001234567',
  ccClient: '123',
  gender: 2
}

describe('validateClientProfile', () => {
  it('exige nombre y normaliza espacios y vacíos a null', () => {
    const result = validateClientProfile({ ...profile, clientName: '   ', clientLastName: '  Ana   María  ', clientAddress: '' })

    expect(result.valid).toBe(false)

    const ok = validateClientProfile({ ...profile, clientLastName: '  Ana   María  ', clientAddress: '' })

    expect(ok).toEqual({
      valid: true,
      value: expect.objectContaining({ clientLastName: 'Ana María', clientAddress: null })
    })
  })

  it('rechaza teléfono y documento con caracteres fuera de rango', () => {
    const result = validateClientProfile({ ...profile, clientNumber: '300<script>', ccClient: 'a b' })

    expect(result.valid).toBe(false)
    if (!result.valid) {
      expect(result.errors).toEqual(expect.arrayContaining([
        expect.stringContaining('teléfono'),
        expect.stringContaining('documento')
      ]))
    }
  })

  it('rechaza géneros fuera de 0/1/2 y caracteres de control', () => {
    const result = validateClientProfile({ ...profile, gender: 9, clientLastName: 'x\u0007y' })

    expect(result.valid).toBe(false)
    if (!result.valid) {
      expect(result.errors).toEqual(expect.arrayContaining([
        'El género no es válido',
        'El texto contiene caracteres no permitidos'
      ]))
    }
  })
})

describe('búsqueda: normalización y escape', () => {
  it('colapsa espacios y escapa comodines LIKE', () => {
    expect(normalizeSearchTerm('  Ana   Gómez ')).toBe('Ana Gómez')
    expect(normalizeSearchTerm(undefined)).toBe('')
    expect(escapeLikeTerm('50%_off\\')).toBe('50\\%\\_off\\\\')
  })
})

describe('ListClientsUseCase', () => {
  const repo = () => new FakeClientsRepository().seed(
    makeRow({ cliId: 'a1', clState: 1 }),
    makeRow({ cliId: 'i1', clState: 0 }),
    makeRow({ cliId: 'd1', clState: -1 }),
    makeRow({ cliId: 'o1', idStore: OTHER_STORE, clState: 1 })
  )

  it('filtra por estado, excluye eliminados y aísla por tienda', async () => {
    const useCase = new ListClientsUseCase(repo())
    const active = await useCase.execute({ idStore: STORE, status: 'active' })
    const inactive = await useCase.execute({ idStore: STORE, status: 'inactive' })

    expect(active.success && active.data.totalRecords).toBe(1)
    expect(inactive.success && inactive.data.totalRecords).toBe(1)
  })

  it('devuelve contadores solo cuando se solicitan', async () => {
    const useCase = new ListClientsUseCase(repo())
    const without = await useCase.execute({ idStore: STORE })
    const withCounts = await useCase.execute({ idStore: STORE, withCounts: true })

    expect(without.success && without.data.counts).toBeNull()
    expect(withCounts.success && withCounts.data.counts).toEqual({ active: 1, inactive: 1 })
  })

  it('rechaza estado, orden, búsqueda y fechas inválidas', async () => {
    const useCase = new ListClientsUseCase(repo())

    expect(await useCase.execute({ idStore: STORE, status: 'deleted' })).toMatchObject({ success: false, code: 'VALIDATION' })
    expect(await useCase.execute({ idStore: STORE, sort: 'drop table' })).toMatchObject({ success: false, code: 'VALIDATION' })
    expect(await useCase.execute({ idStore: STORE, search: 'a'.repeat(101) })).toMatchObject({ success: false, code: 'VALIDATION' })
    expect(await useCase.execute({ idStore: STORE, fromDate: 'no-fecha', toDate: '2026-01-02' })).toMatchObject({ success: false })
    expect(await useCase.execute({ idStore: STORE, fromDate: '2026-01-02', toDate: '2026-01-01' })).toMatchObject({ success: false })
    expect(await useCase.execute({ idStore: STORE, fromDate: '2026-01-01' })).toMatchObject({ success: false })
  })

  it('acota el tamaño de página y calcula total de páginas', async () => {
    const useCase = new ListClientsUseCase(repo())
    const result = await useCase.execute({ idStore: STORE, pageSize: 5000, page: 0 })

    expect(result.success && result.data.pageSize).toBe(100)
    expect(result.success && result.data.currentPage).toBe(1)
    expect(result.success && result.data.totalPages).toBe(1)
  })
})

describe('GetClientByIdUseCase', () => {
  it('muestra clientes inactivos pero no eliminados', async () => {
    const repository = new FakeClientsRepository().seed(makeRow({ cliId: 'i1', clState: 0 }), makeRow({ cliId: 'd1', clState: -1 }))
    const useCase = new GetClientByIdUseCase(repository)

    expect(await useCase.execute('i1')).toMatchObject({ success: true })
    expect(await useCase.execute('d1')).toMatchObject({ success: false, code: 'NOT_FOUND' })
  })
})

describe('UpdateClientUseCase', () => {
  it('no escribe cuando no hay cambios reales', async () => {
    const repository = new FakeClientsRepository().seed(makeRow({ clientAddress: profile.clientAddress }))
    const result = await new UpdateClientUseCase(repository).execute(STORE, 'c1', { ...profile, clientName: '  Ana ' })

    expect(result).toMatchObject({ success: true, message: 'Sin cambios que guardar' })
    expect(repository.writes.updateProfile).toBe(0)
  })

  it('edita clientes inactivos sin cambiar su estado', async () => {
    const repository = new FakeClientsRepository().seed(makeRow({ clState: 0 }))
    const result = await new UpdateClientUseCase(repository).execute(STORE, 'c1', { ...profile, clientName: 'Ana B.' })

    expect(result.success).toBe(true)
    expect(repository.rows.get('c1')?.clState).toBe(0)
    expect(repository.rows.get('c1')?.clientName).toBe('Ana B.')
  })

  it('no edita clientes de otra tienda ni eliminados', async () => {
    const repository = new FakeClientsRepository().seed(makeRow({ cliId: 'x', idStore: OTHER_STORE }), makeRow({ cliId: 'd', clState: -1 }))
    const useCase = new UpdateClientUseCase(repository)

    expect(await useCase.execute(STORE, 'x', { ...profile, clientName: 'Z' })).toMatchObject({ code: 'NOT_FOUND' })
    expect(await useCase.execute(STORE, 'd', { ...profile, clientName: 'Z' })).toMatchObject({ code: 'NOT_FOUND' })
    expect(repository.writes.updateProfile).toBe(0)
  })

  it('detecta conflicto cuando la versión mostrada está desactualizada', async () => {
    const repository = new FakeClientsRepository().seed(makeRow())
    const stale = new Date('2025-12-31T00:00:00Z')
    const result = await new UpdateClientUseCase(repository).execute(STORE, 'c1', { ...profile, clientName: 'Ana B.', expectedUpdatedAt: stale })

    expect(result).toMatchObject({ success: false, code: 'CONFLICT' })
    expect(repository.writes.updateProfile).toBe(0)
  })

  it('traduce violación de unicidad de documento', async () => {
    const repository = new FakeClientsRepository().seed(makeRow())

    repository.duplicateDocumentOnUpdate = true
    const result = await new UpdateClientUseCase(repository).execute(STORE, 'c1', { ...profile, clientName: 'Ana B.' })

    expect(result).toMatchObject({ success: false, code: 'DUPLICATE_DOCUMENT' })
  })
})

describe('SetClientStatusUseCase', () => {
  it('desactiva y reactiva conservando el mismo registro (sin crear)', async () => {
    const repository = new FakeClientsRepository().seed(makeRow())
    const useCase = new SetClientStatusUseCase(repository)

    expect(await useCase.execute(STORE, 'c1', 0)).toMatchObject({ success: true })
    expect(repository.rows.get('c1')?.clState).toBe(0)
    expect(await useCase.execute(STORE, 'c1', 1)).toMatchObject({ success: true })
    expect(repository.rows.get('c1')?.clState).toBe(1)
    expect(repository.writes.create).toBe(0)
    expect(repository.rows.size).toBe(1)
  })

  it('es idempotente: mismo estado no escribe', async () => {
    const repository = new FakeClientsRepository().seed(makeRow({ clState: 0 }))
    const result = await new SetClientStatusUseCase(repository).execute(STORE, 'c1', 0)

    expect(result).toMatchObject({ success: true, message: 'El cliente ya está inactivo' })
    expect(repository.writes.setStatus).toBe(0)
  })

  it('rechaza estados no reversibles y clientes eliminados', async () => {
    const repository = new FakeClientsRepository().seed(makeRow(), makeRow({ cliId: 'd', clState: -1 }))
    const useCase = new SetClientStatusUseCase(repository)

    expect(await useCase.execute(STORE, 'c1', -1)).toMatchObject({ code: 'INVALID_STATUS' })
    expect(await useCase.execute(STORE, 'c1', 2)).toMatchObject({ code: 'INVALID_STATUS' })
    expect(await useCase.execute(STORE, 'd', 1)).toMatchObject({ code: 'NOT_FOUND' })
    expect(await useCase.execute(OTHER_STORE, 'c1', 0)).toMatchObject({ code: 'NOT_FOUND' })
  })
})

describe('DeleteClientUseCase', () => {
  it('bloquea la eliminación de clientes con ventas y no toca el registro', async () => {
    const repository = new FakeClientsRepository().seed(makeRow({ clState: 0 }))

    repository.salesByClient.set('c1', 3)
    const result = await new DeleteClientUseCase(repository).execute(STORE, 'c1')

    expect(result).toMatchObject({ success: false, code: 'HAS_HISTORY' })
    expect(repository.rows.get('c1')?.clState).toBe(0)
    expect(repository.writes.setStatus).toBe(0)
  })

  it('elimina lógicamente clientes sin historial', async () => {
    const repository = new FakeClientsRepository().seed(makeRow({ clState: 0 }))
    const result = await new DeleteClientUseCase(repository).execute(STORE, 'c1')

    expect(result.success).toBe(true)
    expect(repository.rows.get('c1')?.clState).toBe(CLIENT_STATUS.DELETED)
  })

  it('no elimina registros de otra tienda', async () => {
    const repository = new FakeClientsRepository().seed(makeRow({ idStore: OTHER_STORE }))

    expect(await new DeleteClientUseCase(repository).execute(STORE, 'c1')).toMatchObject({ code: 'NOT_FOUND' })
    expect(repository.writes.setStatus).toBe(0)
  })
})
