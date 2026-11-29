// src/shared/types/GQLContext.ts

import { Request, Response } from 'express'
import { PubSub } from 'graphql-subscriptions'

import type { StoreMembership } from '../infrastructure/authorization/access-resolver'


interface User {
    id: string
}
/**
 * GraphQLContext Context passed to each resolver.
 */
export interface GraphQLContext {
  req: Request
  res?: Response
  userAgent?: string
  setCookies?: string[]
  setHeaders?: string[]
  User?: User | null
  restaurant?: string | null
  pubsub: PubSub
  /** Present when the request uses a store-bound temporary session. */
  temporarySession?: {
    id: string
    idStore: string
    employeeId: string | null
    purpose: string
    method: string
    expiresAt: Date
  } | null
  /** Effective membership in the active store, resolved by the authorization layer. */
  access?: StoreMembership | null
}
