import {
  ClientListStatus,
  Clients,
  ClientSortKey,
  ClientStatusCounts
} from '../../domain/entities/clients.entity'
import { ClientsRepository } from '../../domain/repositories/clients.repository'
import {
 ClientResult, fail, ok
} from './client-result'

export interface ListClientsInput {
  idStore: string
  status?: string | null
  search?: string | null
  fromDate?: Date | string | null
  toDate?: Date | string | null
  page?: number | null
  pageSize?: number | null
  sort?: string | null
  withCounts?: boolean
}

export interface ListClientsData {
  items: Clients[]
  totalRecords: number
  totalPages: number
  currentPage: number
  pageSize: number
  counts: ClientStatusCounts | null
}

const DEFAULT_PAGE_SIZE = 30
const MAX_PAGE_SIZE = 100
const MAX_SEARCH_LENGTH = 100
const STATUSES: ClientListStatus[] = ['active', 'inactive']
const SORTS: ClientSortKey[] = ['newest', 'oldest', 'name']
const parseDate = (value: Date | string | null | undefined): Date | null | 'INVALID' => {
  if (value === null || value === undefined || value === '') return null
  const date = value instanceof Date ? value : new Date(value)

  return Number.isNaN(date.getTime()) ? 'INVALID' : date
}

/**
 * Listado paginado de clientes por estado, con búsqueda y rango de fechas en backend.
 * Clientes DELETED nunca se listan.
 */
export class ListClientsUseCase {
  constructor(private readonly clientsRepository: ClientsRepository) {}

  async execute(input: ListClientsInput): Promise<ClientResult<ListClientsData>> {
    const status = (input.status ?? 'active') as ClientListStatus

    if (!STATUSES.includes(status)) {
      return fail('VALIDATION', 'Estado de listado no válido')
    }

    const sort = (input.sort ?? 'newest') as ClientSortKey

    if (!SORTS.includes(sort)) {
      return fail('VALIDATION', 'Ordenamiento no válido')
    }

    const search = (input.search ?? '').replace(/\s+/g, ' ').trim()

    if (search.length > MAX_SEARCH_LENGTH) {
      return fail('VALIDATION', `La búsqueda no puede superar ${MAX_SEARCH_LENGTH} caracteres`)
    }

    const fromDate = parseDate(input.fromDate)
    const toDate = parseDate(input.toDate)

    if (fromDate === 'INVALID' || toDate === 'INVALID') {
      return fail('VALIDATION', 'Fecha de filtro no válida')
    }
    if ((fromDate && !toDate) || (!fromDate && toDate)) {
      return fail('VALIDATION', 'El rango de fechas requiere inicio y fin')
    }
    if (fromDate && toDate && fromDate > toDate) {
      return fail('VALIDATION', 'La fecha inicial no puede ser posterior a la final')
    }

    const page = Math.max(1, Math.floor(input.page ?? 1))
    const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(input.pageSize ?? DEFAULT_PAGE_SIZE)))
    const [result, counts] = await Promise.all([
      this.clientsRepository.list({
        idStore: input.idStore,
        status,
        search,
        fromDate: fromDate ?? undefined,
        toDate: toDate ?? undefined,
        page,
        pageSize,
        sort
      }),
      input.withCounts ? this.clientsRepository.countByStatus(input.idStore) : Promise.resolve(null)
    ])

    return ok('Clientes obtenidos', {
      items: result.items,
      totalRecords: result.totalRecords,
      totalPages: Math.max(1, Math.ceil(result.totalRecords / pageSize)),
      currentPage: page,
      pageSize,
      counts
    })
  }
}
