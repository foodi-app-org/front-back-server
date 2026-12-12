import {
  Clients,
  CLIENT_STATUS,
  ClientProfilePatch
} from '../../domain/entities/clients.entity'
import { ClientsRepository } from '../../domain/repositories/clients.repository'
import { ClientResult, fail, ok } from './client-result'
import { validateClientProfile, ClientProfileInput } from './client-profile.input'

export interface UpdateClientInput extends ClientProfileInput {
  /** Versión conocida por el cliente (updatedAt). Si no coincide, hay conflicto de concurrencia. */
  expectedUpdatedAt?: Date | string | null
}

const isSameProfile = (current: Clients, next: ClientProfilePatch): boolean =>
  (current.clientName ?? null) === next.clientName &&
  (current.clientLastName ?? null) === next.clientLastName &&
  (current.clientAddress ?? null) === next.clientAddress &&
  (current.clientNumber ?? null) === next.clientNumber &&
  (current.ccClient ?? null) === next.ccClient &&
  Number(current.gender ?? 0) === next.gender

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Error && error.name === 'SequelizeUniqueConstraintError'

/**
 * Edita el perfil de un cliente activo o inactivo. No crea registros ni cambia el estado.
 * Sin cambios reales no escribe en base de datos.
 */
export class UpdateClientUseCase {
  constructor(private readonly clientsRepository: ClientsRepository) {}

  async execute(idStore: string, cliId: string, input: UpdateClientInput): Promise<ClientResult<Clients>> {
    if (!cliId) return fail('VALIDATION', 'Identificador de cliente requerido')

    const validation = validateClientProfile(input)
    if (!validation.valid) {
      return fail('VALIDATION', validation.errors[0] ?? 'Datos del cliente no válidos', validation.errors)
    }

    const expected = input.expectedUpdatedAt ? new Date(input.expectedUpdatedAt) : undefined
    if (expected && Number.isNaN(expected.getTime())) {
      return fail('VALIDATION', 'Versión del cliente no válida')
    }

    const current = await this.clientsRepository.findAnyById(cliId)
    if (!current || current.idStore !== idStore || current.clState === CLIENT_STATUS.DELETED) {
      return fail('NOT_FOUND', 'Cliente no encontrado')
    }

    if (expected && current.updatedAt && new Date(current.updatedAt).getTime() !== expected.getTime()) {
      return fail('CONFLICT', 'El cliente fue modificado por otro usuario. Recarga los datos antes de guardar.')
    }

    if (isSameProfile(current, validation.value)) {
      return ok('Sin cambios que guardar', current)
    }

    try {
      const updated = await this.clientsRepository.updateProfile(cliId, idStore, validation.value, expected)
      if (!updated) {
        return fail('CONFLICT', 'El cliente fue modificado por otro usuario. Recarga los datos antes de guardar.')
      }
      return ok('Cliente actualizado con éxito', updated)
    } catch (error) {
      if (isUniqueViolation(error)) {
        return fail('DUPLICATE_DOCUMENT', 'Ya existe un cliente con ese documento')
      }
      throw error
    }
  }
}
