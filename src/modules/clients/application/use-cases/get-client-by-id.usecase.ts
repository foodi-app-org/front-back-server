import { CLIENT_STATUS,Clients } from '../../domain/entities/clients.entity'
import { ClientsRepository } from '../../domain/repositories/clients.repository'
import {
 ClientResult, fail, ok
} from './client-result'

/**
 * Obtiene un cliente en cualquier estado (activo o inactivo) para ficha y edición.
 * Un cliente eliminado lógicamente no es visible como registro operativo.
 */
export class GetClientByIdUseCase {
  constructor(private readonly clientsRepository: ClientsRepository) {}

  async execute(cliId: string): Promise<ClientResult<Clients>> {
    if (!cliId) return fail('VALIDATION', 'Identificador de cliente requerido')

    const client = await this.clientsRepository.findAnyById(cliId)

    if (!client || client.clState === CLIENT_STATUS.DELETED) {
      return fail('NOT_FOUND', 'Cliente no encontrado')
    }

    return ok('Cliente obtenido', client)
  }
}
