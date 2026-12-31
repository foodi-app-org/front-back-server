/** @jest-environment node */
import { buildASTSchema, GraphQLObjectType } from 'graphql'

import { typeDefs } from '../../graphql/typeDefs'
import { MUTATION_POLICIES, QUERY_POLICIES } from '../operation-policies'
import {
 fullPermissions, isActionAllowedForView, normalizePermissionMap, PERMISSION_VIEWS
} from '../permission-catalog'

const fieldsOf = (type: GraphQLObjectType | null | undefined): string[] =>
  type ? Object.keys(type.getFields()) : []

describe('Tabla de políticas RBAC', () => {
  const schema = buildASTSchema(typeDefs as never, { assumeValidSDL: true })

  it('toda Query del schema tiene política explícita (denegación por defecto)', () => {
    const missing = fieldsOf(schema.getQueryType()).filter(name => !(name in QUERY_POLICIES))

    expect(missing).toEqual([])
  })

  it('toda Mutation del schema tiene política explícita', () => {
    const missing = fieldsOf(schema.getMutationType()).filter(name => !(name in MUTATION_POLICIES))

    expect(missing).toEqual([])
  })

  it('las políticas solo referencian vistas y acciones del catálogo', () => {
    const invalid: string[] = []

    for (const [name, policy] of Object.entries({ ...QUERY_POLICIES, ...MUTATION_POLICIES })) {
      if (policy.kind !== 'permission') continue
      for (const [view, action] of policy.anyOf) {
        if (!isActionAllowedForView(view, action)) invalid.push(`${name}:${view}.${action}`)
      }
    }
    expect(invalid).toEqual([])
  })

  it('el resumen de órdenes exige el mismo permiso de lectura que la lista', () => {
    expect(QUERY_POLICIES.purchaseOrderSummary).toEqual({ kind: 'permission', anyOf: [['purchases', 'read']] })
    expect(QUERY_POLICIES.purchaseOrderSummary).toEqual(QUERY_POLICIES.purchaseOrders)
  })

  it('portada y SKU por lote: también el tablero (rentabilidad) y finanzas (detalle de factura)', () => {
    expect(QUERY_POLICIES.catalogUnitCards).toEqual({
      kind: 'permission',
      anyOf: [['products', 'read'], ['purchases', 'read'], ['suppliers', 'read'], ['inventory', 'read'], ['orders', 'read'], ['dashboard', 'read'], ['finance', 'read']]
    })
  })

  it('las operaciones críticas no son públicas', () => {
    for (const name of ['createOrder', 'registerSalesStore', 'requestSaleRefund', 'saveCashRegister', 'deleteStore', 'createRoleMutation', 'inviteEmployee', 'createUser']) {
      expect(MUTATION_POLICIES[name].kind).not.toBe('public')
    }
    expect(MUTATION_POLICIES.createUser.kind).toBe('deny')
    expect(MUTATION_POLICIES.deleteStore.kind).toBe('owner')
  })

  it('reemplazar o quitar la imagen de una categoría existente exige categories.update (no basta create)', () => {
    for (const name of ['setImageCategoryProduct', 'removeImageCategoryProduct']) {
      expect(MUTATION_POLICIES[name]).toEqual({ kind: 'permission', anyOf: [['categories', 'update']] })
    }
  })

  it('posponer la configuración inicial exige settings.update, no propietario', () => {
    expect(MUTATION_POLICIES.dismissStoreSetup).toEqual({ kind: 'permission', anyOf: [['settings', 'update']] })
  })

  it('responder si maneja recetas exige settings.update', () => {
    expect(MUTATION_POLICIES.setStoreUsesRecipes).toEqual({ kind: 'permission', anyOf: [['settings', 'update']] })
  })
})

describe('Catálogo de permisos', () => {
  it('normaliza descartando vistas, acciones desconocidas y claves peligrosas', () => {
    const normalized = normalizePermissionMap({
      orders: ['read', 'CREATE', 'fly'],
      refunds: ['export'],
      __proto__: ['read'],
      unknown: ['read']
    })

    expect(normalized).toEqual({ orders: ['read', 'create'] })
    expect(Object.getPrototypeOf(normalized)).toBe(Object.prototype)
  })

  it('acepta JSON serializado y rechaza basura', () => {
    expect(normalizePermissionMap('{"clients":["read"]}')).toEqual({ clients: ['read'] })
    expect(normalizePermissionMap('not-json')).toEqual({})
    expect(normalizePermissionMap(['orders'])).toEqual({})
  })

  it('el propietario recibe todas las acciones de todas las vistas', () => {
    const full = fullPermissions()

    for (const definition of PERMISSION_VIEWS) {
      expect(full[definition.view]).toEqual([...definition.actions])
    }
  })
})

describe('R4.02: perfil fiscal solo propietario', () => {
  it('updateStoreLegalProfile exige propietario', () => {
    expect(MUTATION_POLICIES.updateStoreLegalProfile).toEqual({ kind: 'owner' })
  })

  it('H5: cancelScheduledTaxProfileVersion exige propietario', () => {
    expect(MUTATION_POLICIES.cancelScheduledTaxProfileVersion).toEqual({ kind: 'owner' })
  })
})
