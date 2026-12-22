import type { PairedDevice } from './device-pairing'

export interface NewPairingCode {
  id: string
  idStore: string
  codeHash: string
  createdBy: string
  expiresAt: Date
}

export interface ConsumedPairingCode {
  id: string
  idStore: string
  createdBy: string
}

export interface RedeemPairingCode {
  codeHash: string
  now: Date
  /** Device row to create when this secret has no active row in the code's store. */
  deviceId: string
  name: string
  secretHash: string
  userAgent: string | null
  ip: string | null
}

export interface RedeemedPairingCode {
  code: ConsumedPairingCode
  device: PairedDevice
  /** False when the secret already had an active row in the store (kept and renamed). */
  created: boolean
}

export type RevokeOutcome = 'REVOKED' | 'ALREADY_REVOKED' | null

export type DeviceSessionRef = { familyId: string } | { temporarySessionId: string }

/** Account with a live session on a paired device (refresh family or temporary employee access). */
export interface ActiveDeviceUser {
  userId: string
  name: string | null
  email: string | null
  temporary: boolean
  /** Last refresh/sign-in of that session (null when unknown). */
  lastActiveAt: Date | null
}

export interface DevicePairingRepository {
  createCode (code: NewPairingCode): Promise<void>
  /**
   * One transaction: marks the code used if it is unused and unexpired (two redemptions never both
   * win), keeps the active row of the secret in the code's store (renamed) or creates it, and links
   * the code to it. Null when the code is unknown, used or expired; on failure nothing is written.
   */
  redeemCode (input: RedeemPairingCode): Promise<RedeemedPairingCode | null>
  /** The browser already holds a secret of a device that is active in some store. */
  isKnownSecret (secretHash: string): Promise<boolean>
  findActive (idStore: string, secretHash: string): Promise<PairedDevice | null>
  touch (id: string, now: Date, ip: string | null): Promise<void>
  list (idStore: string, limit: number): Promise<PairedDevice[]>
  rename (idStore: string, id: string, name: string): Promise<boolean>
  /** REVOKED now, ALREADY_REVOKED earlier (same store), null when the store has no such device. */
  revoke (idStore: string, id: string, actorId: string, now: Date): Promise<RevokeOutcome>
  /** Idempotent: a session already linked to the device is not linked twice. */
  linkSession (pairedDeviceId: string, ref: DeviceSessionRef): Promise<void>
  /** Ids of the active rows of this secret, in every store (one browser, one row per store). */
  activeIdsOfSecret (secretHash: string): Promise<string[]>
  /** Display name and email of an account (sign-in notices). */
  accountOf (userId: string): Promise<{ name: string | null, email: string | null } | null>
  /** Secret hash of each device (internal: presence lookup; never returned to clients). */
  secretHashesOf (deviceIds: string[]): Promise<Map<string, string>>
  /**
   * Accounts that signed in on this store from the given addresses (sign-in register of the store,
   * one row per browser and account), most recent first.
   */
  signInsFrom (idStore: string, isAddress: (ip: string | null) => boolean, limit: number): Promise<ActiveDeviceUser[]>
  /** Live sessions (unrevoked, unexpired) linked to each device, with the account behind them. */
  activeUsers (deviceIds: string[], now: Date): Promise<Map<string, ActiveDeviceUser[]>>
  sessionsOf (pairedDeviceId: string): Promise<{ familyIds: string[], temporarySessionIds: string[] }>
  isRequired (idStore: string): Promise<boolean>
  setRequired (idStore: string, required: boolean, actorId: string, now: Date): Promise<void>
}
