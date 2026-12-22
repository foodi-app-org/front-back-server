import type { PubSub } from 'graphql-subscriptions'

/**
 * Real-time access events for a user inside a store.
 *
 *  - REVOKED: the membership no longer grants access (suspended, removed,
 *    role deactivated). Clients end the session immediately.
 *  - CHANGED: permissions changed (role switched/edited). Clients reload
 *    their permissions and menu without logging out.
 */
export type AccessEventKind = 'REVOKED' | 'CHANGED'

export type AccessEventReason =
  | 'SUSPENDED'
  | 'REMOVED'
  | 'ROLE_DISABLED'
  | 'ROLE_CHANGED'
  | 'PERMISSIONS_CHANGED'
  | 'SESSION_REVOKED'
  | 'OWNERSHIP_TRANSFERRED'
  | 'DEVICE_REVOKED'

export interface AccessEvent {
  userId: string
  idStore: string
  kind: AccessEventKind
  reason: AccessEventReason
  message: string
  at: string
  /** Only this temporary session is affected (other sessions ignore it). */
  sessionId?: string | null
  /** Only the browser holding this device secret is affected, whatever store it is working in. */
  deviceSecretHash?: string | null
}

/** One topic per user: the subscription filters by store. */
export const accessTopic = (userId: string): string => `ACCESS_CHANGED:${userId}`

const MESSAGES: Record<AccessEventReason, string> = {
  SUSPENDED: 'Tu acceso a este comercio fue suspendido.',
  REMOVED: 'Ya no tienes acceso a este comercio.',
  ROLE_DISABLED: 'Tu rol fue desactivado y ya no tienes acceso a este comercio.',
  ROLE_CHANGED: 'Tu rol cambió. Actualizamos tus permisos.',
  PERMISSIONS_CHANGED: 'Los permisos de tu rol cambiaron.',
  SESSION_REVOKED: 'Tu acceso temporal fue revocado.',
  OWNERSHIP_TRANSFERRED: 'Cambió el propietario de este comercio. Actualizamos tus permisos.',
  DEVICE_REVOKED: 'Este dispositivo fue desvinculado del comercio. Vuelve a ingresar.'
}

export interface AccessEventsPort {
  publish (input: { userId: string, idStore: string, kind: AccessEventKind, reason: AccessEventReason, sessionId?: string | null, deviceSecretHash?: string | null }): Promise<void>
}

export const pubsubAccessEvents = (pubsub?: PubSub | null): AccessEventsPort => ({
  async publish ({ userId, idStore, kind, reason, sessionId = null, deviceSecretHash = null }) {
    if (!pubsub || !userId) return

    const event: AccessEvent = { userId, idStore, kind, reason, message: MESSAGES[reason], at: new Date().toISOString(), sessionId, deviceSecretHash }

    try {
      await pubsub.publish(accessTopic(userId), { accessChanged: event })
    } catch (error) {
      // Real-time is best effort: authorization never depends on it.
      console.error('[AccessEvents] publish failed:', error instanceof Error ? error.message : error)
    }
  }
})
