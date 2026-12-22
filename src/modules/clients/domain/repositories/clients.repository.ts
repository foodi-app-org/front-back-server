import {
  Clients,
  ClientListQuery,
  ClientListResult,
  ClientProfilePatch,
  ClientStatus,
  ClientStatusCounts,
  ClientsPagination
} from '../entities/clients.entity'

/**
 * Puerto de persistencia de clientes. Cada implementación está ligada a un tenant.
 */
export interface ClientsRepository {
  /**
   * Creates a new client.
   * @param table - Client entity to be created.
   * @returns The created client or null if failed.
   */
  create(table: Clients): Promise<Clients | null>

  /**
   * Retrieves all clients of a store (legacy listing).
   * @deprecated Usar `list` con filtros y paginación en backend.
   */
  getAll(idStore: string): Promise<ClientsPagination | null>

  /**
   * Finds an ACTIVE client by its ID (flujos comerciales: POS, cliente por defecto).
   */
  findById(id: string): Promise<Clients | null>

  /**
   * Finds a client in any state, including INACTIVE (historial de ventas).
   * Los registros DELETED tampoco se excluyen: conservan la identidad de ventas antiguas.
   */
  findAnyById(cliId: string): Promise<Clients | null>

  /** Finds an ACTIVE client by its legal ID. */
  findByLegalId(legalId: string): Promise<Clients | null>

  /** Paginated, filtered listing by status. Excludes DELETED rows. */
  list(query: ClientListQuery): Promise<ClientListResult>

  /** Counts non-deleted clients per visible status for a store. */
  countByStatus(idStore: string): Promise<ClientStatusCounts>

  /**
   * Updates profile fields of a client. When `expectedUpdatedAt` is provided, the
   * update applies only if the stored version still matches (optimistic concurrency).
   * @returns the updated client, `null` if not found or the version does not match.
   */
  updateProfile(cliId: string, idStore: string, patch: ClientProfilePatch, expectedUpdatedAt?: Date): Promise<Clients | null>

  /** Sets the persisted state of a client. */
  setStatus(cliId: string, idStore: string, status: ClientStatus): Promise<boolean>

  /**
   * Marks the client as DELETED and, in the same transaction and with its row locked, checks that nothing references
   * it: a sale or tab registered between the check and the deletion is seen (or sees the client deleted).
   */
  deleteIfUnreferenced(cliId: string, idStore: string): Promise<'deleted' | 'missing' | 'has-history' | 'has-open-orders'>

  /** Number of sales (orders_statuses) that reference the client. Used to guard deletion. */
  countSalesReferencing(cliId: string): Promise<number>

  /** Open table tabs plus active waitlist orders that carry the client. Used to guard deletion. */
  countOpenOrdersReferencing(cliId: string, idStore: string): Promise<number>
}
