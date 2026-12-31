import type { FileUpload } from 'graphql-upload-ts'

import { getMembership, isValidStoreId } from '../../../../../shared/infrastructure/authorization/access-resolver'
import type { GraphQLContext } from '../../../../../shared/types/context'
import { CategoryStoreServicesPublic } from '../../../../category_store/main/factories/category_store.factory'
import { LocationLookup } from '../../../../geolocations/infrastructure/services/location-lookup'
import type { StoreLegalInput } from '../../../../merchant_legal/domain/entities/store-legal-profile.entity'
import { MerchantLegalServices } from '../../../../merchant_legal/infrastructure/services'
import type { CreateStoreDTO } from '../../../application/use-cases/create-store.usecase'
import type { UpdateStoreInfoInput } from '../../../application/use-cases/update-store-info.usecase'
import { StoreServicesPublic } from '../../../infrastructure/services'
import { StoreServicesTenantFactory } from '../../../main/factories/store-services.factory'

/* -------------------------------------------------------------------------- */
/*                                   Types                                    */
/* -------------------------------------------------------------------------- */

interface StoreParent {
  catStore?: string | null
  ctId?: string | null
  dId?: string | null
  cId?: string | null
}

interface UpdateStoreInfoArgs {
  input: UpdateStoreInfoInput
}

interface NewRegisterStoreArgs {
  input: CreateStoreDTO & { legal?: StoreLegalInput | null }
}

interface GetStoreArgs {
  id?: string
}

interface SetScheduleOpenAllArgs {
  scheduleOpenAll: boolean
}

interface CreateDeliveryTimeArgs {
  minutes: number
}

interface UpsertGoalArgs {
  input: {
    idStore?: string | null
    dailyGoal: number
  }
}

interface BannerInput {
  bnImage: string
  idStore: string
}

interface RegisterBannerArgs {
  input: BannerInput
}

interface DeleteBannerArgs {
  idStore: string
}

interface RegisterLogoArgs {
  logo: Promise<FileUpload>
  idStore?: string | null
}

interface DeleteLogoArgs {
  idStore?: string | null
}

interface DeleteStoreArgs {
  idStore?: string | null
}

/* -------------------------------------------------------------------------- */
/*                               Helper methods                               */
/* -------------------------------------------------------------------------- */

/**
 * Returns the tenant-specific store services.
 */
const getTenantServices = (context: GraphQLContext) => StoreServicesTenantFactory(context.restaurant ?? '')
/**
 * The ACTIVE store: the one whose permissions were checked for this request. The id sent by the
 * client is only accepted when it is the same one; '' = nothing may be changed.
 */
const activeStoreId = (
  context: GraphQLContext,
  idStore?: string | null
): string => {
  const active = typeof context.restaurant === 'string' ? context.restaurant.trim() : ''

  if (!isValidStoreId(active)) return ''

  return idStore && idStore !== active ? '' : active
}
const OTHER_STORE = { success: false, message: 'Solo puedes modificar el comercio activo.' }

/* -------------------------------------------------------------------------- */
/*                                  Resolvers                                 */
/* -------------------------------------------------------------------------- */

export const storeResolvers = {
  /* --------------------------------- Types -------------------------------- */
  Type: {
    Store: {
      cateStore: (
        parent: StoreParent,
        _: unknown,
        context: GraphQLContext
      ) => {
        if (!context.User?.id) {
          return null
        }

        return CategoryStoreServicesPublic.findById.execute(
          parent.catStore ?? ''
        )
      },
      // The store keeps only the ids of its location: resolve the names.
      city: (parent: StoreParent) => LocationLookup.city(parent.ctId),
      department: (parent: StoreParent) => LocationLookup.department(parent.dId),
      pais: (parent: StoreParent) => LocationLookup.country(parent.cId)
    }
  },

  /* -------------------------------- Queries ------------------------------- */

  Query: {
    /**
     * Retrieves store information by ID.
     */
    getStore: async (
      _: unknown,
      { id }: GetStoreArgs,
      context: GraphQLContext
    ) => {
      const storeId = id ?? context.restaurant ?? ''
      const userId = context.User?.id

      // The policy only asks for a session: the row (tax id, phone, address) is for its members.
      if (!userId || !(await getMembership(context, userId, storeId))) return null

      return StoreServicesPublic.findById.execute(storeId)
    }
  },

  /* ------------------------------- Mutations ------------------------------ */

  Mutation: {
    /**
     * Creates a new store.
     */
    newRegisterStore: async (
      _: unknown,
      { input }: NewRegisterStoreArgs,
      context: GraphQLContext
    ) => {
      const { legal, ...storeInput } = input ?? ({} as NewRegisterStoreArgs['input'])
      // Validate the legal onboarding data BEFORE creating the store/tenant so
      // an invalid payload never leaves a half-registered merchant behind.
      const legalCheck = await MerchantLegalServices.saveStoreLegalProfile.validate(legal)

      if (!legalCheck.valid) {
        return {
          success: false,
          code: 'STORE_LEGAL_INVALID',
          message: legalCheck.errors.join('. '),
          idStore: '',
          token: '',
          admin: false,
          isVerifyEmail: false
        }
      }
      // The owner is the session account, never the email sent by the client.
      const ownerId = context.User?.id ?? null
      const result = await StoreServicesPublic.create.execute(storeInput, ownerId)

      if (result?.success && result.idStore && legal) {
        // R2.10 (ONB-14): el alta crea el schema del tenant (DDL + migraciones) y el perfil legal vive
        // en otra transacción, así que no caben en una sola tx: se COMPENSA. Si el perfil falla, se
        // elimina el comercio recién creado para no dejar una tienda huérfana sin perfil legal.
        try {
          await MerchantLegalServices.saveStoreLegalProfile.execute(result.idStore, legal, legalCheck.activities)
        } catch (error) {
          const rollback = await StoreServicesPublic.delete.execute(result.idStore, ownerId)
            .catch((cause: unknown) => {
              console.error('newRegisterStore: compensación lanzó excepción', { idStore: result.idStore, error: cause instanceof Error ? cause.message : String(cause) })

              return { success: false, message: 'No fue posible eliminar el comercio.' }
            })

          console.error('newRegisterStore: perfil legal no guardado; compensación', {
            idStore: result.idStore, rolledBack: rollback.success, error: error instanceof Error ? error.message : String(error)
          })

          // D6: la respuesta dice si la compensación se completó. ROLLED_BACK = la tienda ya no existe
          // (aunque la limpieza del schema quede pendiente): no se devuelve su id. FAILED = la tienda
          // sigue creada sin perfil legal: se devuelve su id para completarlo o eliminarlo. El mensaje
          // al usuario nunca incluye detalles internos.
          return {
            success: false,
            code: 'STORE_LEGAL_SAVE_FAILED',
            compensation: rollback.success ? 'ROLLED_BACK' : 'FAILED',
            message: rollback.success
              ? 'No se pudo guardar el perfil legal; el registro del comercio se revirtió. Intenta de nuevo.'
              : 'No se pudo guardar el perfil legal y no fue posible revertir el comercio creado. Completa el perfil legal o contacta a soporte.',
            idStore: rollback.success ? '' : result.idStore,
            token: '',
            admin: false,
            isVerifyEmail: false
          }
        }
      }

      return result
    },

    /**
     * Enables or disables the schedule for all days.
     */
    setScheduleOpenAll: async (
      _: unknown,
      { scheduleOpenAll }: SetScheduleOpenAllArgs,
      context: GraphQLContext
    ) => {
      const storeId = context.restaurant ?? ''
      const services = getTenantServices(context)

      await services.updateScheduleOpenAll.execute(
        storeId,
        scheduleOpenAll
      )

      return {
        success: true,
        message: 'Schedule updated successfully',
        errors: null
      }
    },

    /**
     * Updates the public information of the active store (name, contact,
     * address, location, delivery time).
     */
    updateStoreInfo: (
      _: unknown,
      { input }: UpdateStoreInfoArgs,
      context: GraphQLContext
    ) => {
      const storeId = context.restaurant ?? ''

      return getTenantServices(context).updateStoreInfo.execute(storeId, input ?? {})
    },

    /**
     * Updates the store delivery time.
     */
    createDeliveryTime: (
      _: unknown,
      { minutes }: CreateDeliveryTimeArgs,
      context: GraphQLContext
    ) => {
      const storeId = context.restaurant

      if (!storeId) {
        return {
          success: false,
          message: 'No se pudo crear el tiempo de entrega'
        }
      }

      const services = getTenantServices(context)

      return services.updateDeliveryTime.execute(
        storeId,
        minutes
      )
    },

    /**
     * Creates or updates the store daily goal.
     */
    upsertGoal: (
      _: unknown,
      { input }: UpsertGoalArgs,
      context: GraphQLContext
    ) => {
      const storeId = activeStoreId(context, input?.idStore)

      if (!storeId) {
        return {
          ...OTHER_STORE,
          data: null
        }
      }

      const services = getTenantServices(context)

      return services.upsertGoal.execute(
        storeId,
        Number(input.dailyGoal)
      )
    },

    /**
     * Registers or updates a store banner.
     */
    registerBanner: (
      _: unknown,
      { input }: RegisterBannerArgs,
      context: GraphQLContext
    ) => {
      const idStore = activeStoreId(context, input?.idStore)

      if (!idStore) return OTHER_STORE

      return getTenantServices(context).registerBanner.execute({ bnImage: input.bnImage, idStore })
    },

    /**
     * Deletes a specific store banner.
     */
    deleteOneBanner: (
      _: unknown,
      { idStore }: DeleteBannerArgs,
      context: GraphQLContext
    ) => {
      const storeId = activeStoreId(context, idStore)

      if (!storeId) return OTHER_STORE

      return getTenantServices(context).deleteOneBanner.execute(storeId)
    },

    /**
     * Registers or updates the store logo.
     */
    registerLogo: (
      _: unknown,
      { logo, idStore }: RegisterLogoArgs,
      context: GraphQLContext
    ) => {
      const storeId = activeStoreId(context, idStore)

      if (!storeId) return OTHER_STORE

      return getTenantServices(context).registerLogo.execute({ logo, idStore: storeId })
    },

    /**
     * Deletes the store logo.
     */
    deleteALogoStore: (
      _: unknown,
      { idStore }: DeleteLogoArgs,
      context: GraphQLContext
    ) => {
      const storeId = activeStoreId(context, idStore)

      if (!storeId) return OTHER_STORE

      return getTenantServices(context).deleteALogoStore.execute({ idStore: storeId })
    },

    /**
     * Permanently deletes a store/tenant.
     * Requires an authenticated session.
     */
    deleteStore: (
      _: unknown,
      { idStore }: DeleteStoreArgs,
      context: GraphQLContext
    ) => {
      // Only the ACTIVE store, whose OWNER policy was enforced for this
      // request. Accepting another id let any owner delete foreign stores.
      const targetStore = typeof context.restaurant === 'string' ? context.restaurant.trim() : ''

      if (idStore && idStore !== targetStore) {
        return {
          success: false,
          message: 'Solo puedes eliminar el comercio activo del que eres propietario.',
          idStore: targetStore,
          storesDeleted: 0,
          usersDeleted: 0
        }
      }

      if (!context.User?.id) {
        return {
          success: false,
          message: 'No autorizado. Debes iniciar sesión para eliminar un comercio.',
          idStore: targetStore,
          storesDeleted: 0,
          usersDeleted: 0
        }
      }

      if (!targetStore) {
        return {
          success: false,
          message: 'idStore es requerido para eliminar el comercio.',
          idStore: '',
          storesDeleted: 0,
          usersDeleted: 0
        }
      }

      return StoreServicesPublic.delete.execute(targetStore, context.User.id)
    }
  }
}
