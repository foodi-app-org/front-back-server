import { CLIENT_STATUS, isDefaultClient } from '../../domain/entities/clients.entity'
import { ClientsRepository } from '../../domain/repositories/clients.repository'
import {
 ClientResult, fail, ok
} from './client-result'

/**
 * Eliminación lógica (clState = DELETED). Solo se permite si el cliente no tiene ventas,
 * devoluciones ni documentos asociados, ni mesas abiertas o pedidos en espera, y no es el predeterminado: ventas y finanzas nunca se borran en cascada.
 * Con historial, el sistema ofrece desactivar en su lugar.
 */
export class DeleteClientUseCase {
  constructor(private readonly clientsRepository: ClientsRepository) {}

  async execute(idStore: string, cliId: string): Promise<ClientResult> {
    if (!cliId) return fail('VALIDATION', 'Identificador de cliente requerido')

    const current = await this.clientsRepository.findAnyById(cliId)

    if (!current || current.idStore !== idStore || current.clState === CLIENT_STATUS.DELETED) {
      return fail('NOT_FOUND', 'Cliente no encontrado')
    }

    if (isDefaultClient(current)) {
      return fail('DEFAULT_CLIENT', 'Es el cliente predeterminado: lo usan las ventas sin cliente y no se puede eliminar.')
    }

    const outcome = await this.clientsRepository.deleteIfUnreferenced(cliId, idStore)

    if (outcome === 'has-history') {
      return fail(
        'HAS_HISTORY',
        'El cliente tiene ventas asociadas y no puede eliminarse. Desactívalo para conservar su historial.'
      )
    }
    if (outcome === 'has-open-orders') {
      return fail(
        'HAS_OPEN_ORDERS',
        'El cliente tiene mesas abiertas o pedidos en espera sin cobrar. Cóbralos o quítales el cliente antes de eliminarlo.'
      )
    }
    if (outcome === 'missing') return fail('NOT_FOUND', 'Cliente no encontrado')

    return ok('Cliente eliminado con éxito', undefined)
  }
}
