import { getTenantName } from '../../../../shared/utils/tenant.utils'

import { RoleUseCase } from '../../application/use-cases/roles.usecase'
import { RoleError } from '../../domain/errors/roles.error'
import { SequelizeRolesRepository } from '../repositories/sequelize.controller.repository'

/**
 * Creates a role service scoped to an authenticated store.
 *
 * @param idStore - Store identifier.
 * @returns RoleUseCase instance.
 */
export const RolesServicesTenantFactory = (
  idStore: string
): RoleUseCase => {
  if (typeof idStore !== 'string' || !idStore.trim()) {
    throw new RoleError(
      'ROLE_INVALID_TENANT',
      'El identificador del comercio es obligatorio.'
    )
  }

  const tenantSchema = getTenantName(idStore)

  const repository = new SequelizeRolesRepository(
    tenantSchema,
    idStore
  )

  return new RoleUseCase(repository)
}

/**
 * Creates a role service using a validated tenant schema.
 *
 * Maintains compatibility with existing GraphQL resolvers.
 *
 * @param tenantSchema - Authenticated tenant schema.
 * @param idStore - Authenticated store identifier.
 */
export const RoleServicesTenantFactory = (
  tenantSchema: string,
  idStore: string
): RoleUseCase => {
  if (
    typeof idStore !== 'string' ||
    !idStore.trim() ||
    tenantSchema !== getTenantName(idStore)
  ) {
    throw new RoleError(
      'ROLE_INVALID_TENANT',
      'El esquema no corresponde al comercio autenticado.'
    )
  }

  return RolesServicesTenantFactory(idStore)
}
