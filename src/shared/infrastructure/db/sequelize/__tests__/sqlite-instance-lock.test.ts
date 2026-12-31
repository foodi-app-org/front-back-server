/** @jest-environment node */
import fs from 'fs'
import os from 'os'
import path from 'path'

import {
 acquireInstanceLock, instanceLockPath, releaseInstanceLock
} from '../sqlite-instance-lock'

describe('un servidor por archivo SQLite', () => {
  let database: string

  beforeEach(() => { database = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sqlite-lock-')), 'database.sqlite') })

  it('el segundo servidor se rechaza mientras el primero vive', () => {
    expect(acquireInstanceLock(database, 100, () => true)).toEqual({ acquired: true })
    expect(acquireInstanceLock(database, 200, () => true)).toEqual({ acquired: false, owner: { pid: 100, startedAt: expect.any(String) } })
  })

  it('toma el bloqueo de un proceso que ya no existe', () => {
    acquireInstanceLock(database, 100, () => true)
    const result = acquireInstanceLock(database, 200, pid => pid !== 100)

    expect(result).toEqual({ acquired: true, replaced: { pid: 100, startedAt: expect.any(String) } })
    expect(JSON.parse(fs.readFileSync(instanceLockPath(database), 'utf8')).pid).toBe(200)
  })

  it('solo libera su propio bloqueo; un archivo ilegible se reemplaza', () => {
    acquireInstanceLock(database, 100, () => true)
    releaseInstanceLock(database, 200)
    expect(fs.existsSync(instanceLockPath(database))).toBe(true)
    releaseInstanceLock(database, 100)
    expect(fs.existsSync(instanceLockPath(database))).toBe(false)
    fs.writeFileSync(instanceLockPath(database), 'basura')
    expect(acquireInstanceLock(database, 300, () => true)).toEqual({ acquired: true })
  })
})
