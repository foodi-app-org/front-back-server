import { Clients } from '../../domain/entities/clients.entity'
import { ClientsRepository } from '../../domain/repositories/clients.repository'
import { type ClientErrorCode, isUniqueViolation } from './client-result'
import { isSameProfile } from './update-client.usecase'

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/**
 * Response structure for CreateClientUseCase.
 */
interface CreateClientResponse {
  success: boolean;
  message: string;
  code?: ClientErrorCode;
  data: Clients | null;
}

/**
 * Use case responsible for creating a new Client (represents a Client in a Store).
 */
export class CreateClientUseCase {
  constructor(
    private readonly clientsRepository: ClientsRepository
  ) { }

  /**
  /**
   * Executes the use case to create a new client (Client).
   * @param input - The client entity containing the table data.
   * @param createKey - Clave de alta (UUID del dispositivo, opcional): será el id del cliente. Repetir el alta tras
   *   perder la conexión devuelve el cliente ya registrado en vez de crear otro.
   * @returns The created Client or an error message.
   */
  async execute(input: Clients, createKey?: string | null): Promise<CreateClientResponse> {
    if (createKey != null) {
      // El id del comercio está reservado al cliente predeterminado.
      if (!UUID.test(createKey) || createKey === input.idStore) return { success: false, message: 'Clave de alta no válida', code: 'VALIDATION', data: null }
      const repeated = await this.replay(input, createKey)

      if (repeated) return repeated
    }
    // Build entity with default handling for nullables
    const table = new Clients(
      createKey ?? input.cliId,
      input.idStore,
      input.idUser ?? null,
      input.clState ?? 1,
      input.gender ?? 0,
      input.clientAddress ?? null,
      input.clientNumber ?? null,
      input.clientName ?? null,
      input.clientLastName ?? null,
      input.ccClient ?? null,
      input.createdAt ?? new Date(),
      input.updatedAt ?? new Date()
    )
    // Persist in repository
    let created: Clients | null

    try {
      created = await this.clientsRepository.create(table)
    } catch (error) {
      if (!isUniqueViolation(error)) throw error
      // Dos envíos a la vez con la misma clave: el primero ganó. Si no es la clave, es el documento.
      const repeated = createKey != null ? await this.replay(input, createKey) : null

      return repeated ?? { success: false, message: 'Ya existe un cliente con ese documento', code: 'DUPLICATE_DOCUMENT', data: null }
    }

    return {
      success: true,
      message: 'Client created successfully',
      data: created
    }
  }

  /** Alta ya registrada con esta clave; null si aún no existe. */
  private async replay(input: Clients, createKey: string): Promise<CreateClientResponse | null> {
    const existing = await this.clientsRepository.findAnyById(createKey)

    if (!existing) return null
    const same = existing.idStore === input.idStore && isSameProfile(existing, {
      clientName: input.clientName ?? null, clientLastName: input.clientLastName ?? null, clientAddress: input.clientAddress ?? null,
      clientNumber: input.clientNumber ?? null, ccClient: input.ccClient ?? null, gender: Number(input.gender ?? 0)
    })

    return same
      ? { success: true, message: 'El cliente ya estaba registrado', data: existing }
      : { success: false, message: 'Este registro ya se envió con otros datos. Revisa la lista de clientes antes de repetirlo.', code: 'CREATE_KEY_REUSED', data: null }
  }
}
