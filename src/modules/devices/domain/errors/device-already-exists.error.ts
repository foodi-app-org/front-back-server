/**
 * Thrown when a device row for the same (deviceId, userId) already exists.
 * Raised by the repository when the database unique index rejects an insert (concurrent sign-ins).
 */
export class DeviceAlreadyExistsError extends Error {
  constructor(message = 'Device already registered for this user') {
    super(message)
    this.name = 'DeviceAlreadyExistsError'
  }
}
