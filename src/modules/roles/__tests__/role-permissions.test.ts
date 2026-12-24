import { PERMISSION_ACTIONS, PERMISSION_VIEWS } from '../../../shared/infrastructure/authorization/permission-catalog'
import { RoleUseCase } from '../application/use-cases/roles.usecase'
import { PermissionAction } from '../domain/entities/roles.entity'
import type { IRoleRepository } from '../domain/repositories/roles.repository'

type Normalizer = { normalizePermissions: (permissions: unknown) => Record<string, string[]> }
const useCase = new RoleUseCase({} as IRoleRepository) as unknown as Normalizer

describe('permisos de un rol', () => {
  // Regresión: el enum del dominio no tenía read_all y guardar un rol con
  // «Ver lo de otros empleados» fallaba con «El permiso read_all no está permitido».
  it('el enum del dominio contiene exactamente las acciones del catálogo', () => {
    expect([...Object.values(PermissionAction)].sort()).toEqual([...PERMISSION_ACTIONS].sort())
  })

  it('acepta todas las acciones que el catálogo ofrece en cada módulo', () => {
    const everything = Object.fromEntries(PERMISSION_VIEWS.map(({ view, actions }) => [view, [...actions]]))
    const normalized = useCase.normalizePermissions(everything)

    for (const { view, actions } of PERMISSION_VIEWS) {
      expect([...normalized[view]].sort()).toEqual([...actions].sort())
    }
    expect(normalized.orders).toContain('read_all')
    expect(normalized.tables).toContain('read_all')
  })

  it('rechaza read_all en un módulo que no lo ofrece', () => {
    expect(() => useCase.normalizePermissions({ products: ['read', 'read_all'] }))
      .toThrow('La acción read_all no aplica al módulo products.')
  })
})
