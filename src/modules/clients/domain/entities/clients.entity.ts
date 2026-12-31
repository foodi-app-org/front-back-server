enum ClientsStateEnum {
  UNAVAILABLE = 0,
  ACTIVE = 1,
  OCCUPIED = 2,
  DELETED = -1
}

/**
 * Domain entity representing a Table inside a Store.
 */
export class Clients {
  constructor(
    public readonly cliId: string,
    public readonly idStore: string,
    public readonly idUser: string | null,
    public readonly clState: ClientsStateEnum = ClientsStateEnum.ACTIVE,
    public readonly gender: number,
    public readonly clientAddress: string | null,
    public readonly clientNumber: string | null,
    public readonly clientName: string | null,
    public readonly clientLastName: string | null,
    public readonly ccClient: string | null,
    public readonly createdAt: Date = new Date(),
    public readonly updatedAt: Date = new Date()
  ) {}
}

/**
 * Estados persistidos en `clients.clState`.
 * INACTIVE conserva el registro e historial; DELETED solo se permite sin ventas asociadas.
 */
export const CLIENT_STATUS = {
  INACTIVE: 0,
  ACTIVE: 1,
  DELETED: -1
} as const

export type ClientStatus = typeof CLIENT_STATUS[keyof typeof CLIENT_STATUS]

export type ClientListStatus = 'active' | 'inactive'

export type ClientSortKey = 'newest' | 'oldest' | 'name'

export interface ClientListQuery {
  idStore: string
  status: ClientListStatus
  search?: string
  fromDate?: Date
  toDate?: Date
  page: number
  pageSize: number
  sort: ClientSortKey
}

export interface ClientListResult {
  items: Clients[]
  totalRecords: number
}

/**
 * Cliente de las ventas sin cliente elegido: la venta lo busca con el id del comercio. Sin él, esas ventas
 * quedarían sin cliente, así que no se desactiva ni se elimina.
 * @param client Cliente guardado.
 * @returns true si es el predeterminado.
 */
export const isDefaultClient = (client: Pick<Clients, 'cliId' | 'idStore'> & { default?: unknown }): boolean =>
  client.cliId === client.idStore || client.default === true || Number(client.default) === 1

export interface ClientStatusCounts {
  active: number
  inactive: number
}

/** Campos editables de perfil (no incluye estado, tenant ni fechas). */
export interface ClientProfilePatch {
  clientName: string | null
  clientLastName: string | null
  clientAddress: string | null
  clientNumber: string | null
  ccClient: string | null
  gender: number
}

export class PaginationMeta {
  public totalRecords: number

  public totalPages: number

  public currentPage: number

  constructor(totalRecords: number, pageSize: number, currentPage: number) {
    this.totalRecords = totalRecords
    this.totalPages = Math.ceil(totalRecords / pageSize)
    this.currentPage = currentPage
  }
}

/**
 * Paginated response for Clients
 */
export class ClientsPagination {
  public success: boolean

  public message: string

  public data: Clients[]

  public pagination: PaginationMeta

  constructor(
    data: Clients[],
    totalRecords: number,
    pageSize: number,
    currentPage: number,
    message = 'Data fetched successfully'
  ) {
    this.success = true
    this.message = message
    this.data = data
    this.pagination = new PaginationMeta(totalRecords, pageSize, currentPage)
  }
}
