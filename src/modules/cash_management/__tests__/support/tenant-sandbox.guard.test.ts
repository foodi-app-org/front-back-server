/** @jest-environment node */
import { assertSandboxHost } from './tenant-sandbox'

describe('tenant-sandbox: guarda de host', () => {
  it('permite localhost/127.0.0.1/servicio de CI; rechaza un host remoto salvo TEST_DB_ALLOW_REMOTE=1', () => {
    for (const host of ['localhost', '127.0.0.1', 'postgres']) expect(() => { assertSandboxHost(new URL(`postgres://u:p@${host}:5432/db`), {}) }).not.toThrow()
    const remote = new URL('postgres://u:p@prod-db.example.com:5432/db')

    expect(() => { assertSandboxHost(remote, {}) }).toThrow('TEST_DB_REMOTE_HOST: DATABASE_URL apunta a prod-db.example.com')
    expect(() => { assertSandboxHost(remote, { TEST_DB_ALLOW_REMOTE: '1' }) }).not.toThrow()
  })
})
