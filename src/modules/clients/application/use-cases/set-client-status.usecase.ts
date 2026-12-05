import { CLIENT_STATUS, ClientStatus } from '../../domain/entities/clients.entity'
import { ClientsRepository } from '../../domain/repositories/clients.repository'
import { ClientResult, fail, ok } from './client-result'

const REVERSIBLE_STATUSES: ClientStatus[] = [CLIENT_STATUS.ACTIVE, CLIENT_STATUS.INACTIVE]

/**
 * Activa o desactiva un cliente. Conserva identidad, ventas y devoluciones.
 * Idempotente: si ya está en el estado solicitado no escribe.
 * Reactivar nunca crea registros nuevos.
 */
export class SetClientStatusUseCase {
  constructor(private readonly clientsRepository: ClientsRepository) {}

  async execute(idStore: string, cliId: string, status: number): Promise<ClientResult> {
    if (!cliId) return fail('VALIDATION', 'Identificador de cliente requerido')
    if (!REVERSIBLE_STATUSES.includes(status as ClientStatus)) {
      return fail('INVALID_STATUS', 'Estado no válido para activar o desactivar')
    }

    const current = await this.clientsRepository.findAnyById(cliId)
    if (!current || current.idStore !== idStore || current.clState === CLIENT_STATUS.DELETED) {
      return fail('NOT_FOUND', 'Cliente no encontrado')
    }

    const target = status as ClientStatus
    if (current.clState === target) {
      return ok(target === CLIENT_STATUS.ACTIVE ? 'El cliente ya está activo' : 'El cliente ya está inactivo', undefined)
    }

    const changed = await this.clientsRepository.setStatus(cliId, idStore, target)
    if (!changed) return fail('NOT_FOUND', 'Cliente no encontrado')

    return ok(
      target === CLIENT_STATUS.ACTIVE ? 'Cliente reactivado con éxito' : 'Cliente desactivado con éxito',
      undefined
    )
  }
}
