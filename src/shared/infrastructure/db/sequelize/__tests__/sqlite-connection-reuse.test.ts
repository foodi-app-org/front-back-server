/** @jest-environment node */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { QueryTypes, Sequelize } from 'sequelize'

import { idleConnectionLimit, reuseSqliteTransactionConnections } from '../sqlite-connection-reuse'

const pragma = (connection: unknown, name: string): Promise<unknown> =>
  new Promise((resolve, reject) => {
    (connection as { get: (sql: string, cb: (error: Error | null, row?: Record<string, unknown>) => void) => void })
      .get(`PRAGMA ${name}`, (error, row) => (error ? reject(error) : resolve(Object.values(row ?? {})[0])))
  })

describe('reutilización de conexiones SQLite entre transacciones', () => {
  let dir: string
  let sequelize: Sequelize | undefined
  let db: Sequelize
  const open = (maxIdle?: number, onLeak?: (message: string) => void) => {
    const instance = new Sequelize({ dialect: 'sqlite', storage: path.join(dir, 'reuse.sqlite'), logging: false })

    sequelize = instance
    db = instance

    return reuseSqliteTransactionConnections(instance, { maxIdle, onLeak })
  }
  const count = async (): Promise<number> =>
    Number((await db.query<{ n: number }>('SELECT count(*) AS n FROM t', { type: QueryTypes.SELECT }))[0].n)

  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlite-reuse-')) })
  afterEach(async () => {
    await sequelize?.close()
    sequelize = undefined
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('las transacciones sucesivas comparten una conexión física', async () => {
    const stats = open()

    await db.query('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)')
    const seen = new Set<unknown>()

    for (let i = 0; i < 5; i++) {
      await db.transaction(async transaction => {
        seen.add((transaction as unknown as { connection: unknown }).connection)
        await db.query('INSERT INTO t (v) VALUES (\'x\')', { transaction })
      })
    }
    expect(seen.size).toBe(1)
    // Sequelize no espera a que la conexión vuelva al fondo.
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(stats()).toMatchObject({ opened: 1, reused: 4, idle: 1, leakedTransactions: 0 })
    expect(await count()).toBe(5)
  })

  it('una transacción revertida no deja nada a la siguiente', async () => {
    const stats = open()

    await db.query('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)')
    await expect(db.transaction(async transaction => {
      await db.query('INSERT INTO t (v) VALUES (\'perdida\')', { transaction })
      throw new Error('fallo de negocio')
    })).rejects.toThrow('fallo de negocio')
    await db.transaction(async transaction => {
      await db.query('INSERT INTO t (v) VALUES (\'buena\')', { transaction })
    })
    expect(await count()).toBe(1)
    expect(stats()).toMatchObject({ reused: 1, leakedTransactions: 0 })
  })

  it('revierte y reporta una transacción que seguía abierta al liberar la conexión', async () => {
    const leaks: string[] = []
    const stats = open(undefined, message => leaks.push(message))

    await db.query('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)')
    const manager = db.connectionManager as unknown as {
      getConnection: (options: { uuid: string }) => Promise<{ uuid?: string, exec: (sql: string, cb: (error: Error | null) => void) => void }>
      releaseConnection: (connection: unknown) => Promise<void>
    }
    const connection = await manager.getConnection({ uuid: 'tx-colgada' })

    connection.uuid = 'tx-colgada'
    await new Promise<void>((resolve, reject) => connection.exec('BEGIN; INSERT INTO t (v) VALUES (\'colgada\')', error => (error ? reject(error) : resolve())))
    await manager.releaseConnection(connection)

    expect(stats().leakedTransactions).toBe(1)
    expect(leaks).toHaveLength(1)
    await db.transaction(async transaction => {
      expect((transaction as unknown as { connection: unknown }).connection).toBe(connection)
      await db.query('INSERT INTO t (v) VALUES (\'buena\')', { transaction })
    })
    expect(await count()).toBe(1)
  })

  it('transacciones simultáneas usan conexiones distintas y el fondo no supera su límite', async () => {
    const stats = open(1)

    await db.query('PRAGMA journal_mode = WAL')
    await db.query('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)')
    const first = await db.transaction()
    const second = await db.transaction()

    expect((first as unknown as { connection: unknown }).connection).not.toBe((second as unknown as { connection: unknown }).connection)
    await first.commit()
    await second.commit()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(stats()).toMatchObject({ opened: 2, idle: 1 })
  })

  it('los ajustes por conexión se conservan entre transacciones', async () => {
    open()
    await db.query('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)')
    await db.transaction(async transaction => {
      const connection = (transaction as unknown as { connection: { exec: (sql: string, cb: (error: Error | null) => void) => void } }).connection

      await db.query('INSERT INTO t (v) VALUES (\'x\')', { transaction })
      expect(await pragma(connection, 'foreign_keys')).toBe(1)
    })
    const manager = db.connectionManager as unknown as { getConnection: (o: { uuid: string }) => Promise<{ uuid?: string }>, releaseConnection: (c: unknown) => Promise<void> }
    const connection = await manager.getConnection({ uuid: 'ajustes' })

    connection.uuid = 'ajustes'
    await new Promise<void>((resolve, reject) => (connection as unknown as { exec: (sql: string, cb: (error: Error | null) => void) => void })
      .exec('PRAGMA busy_timeout = 250', error => (error ? reject(error) : resolve())))
    await manager.releaseConnection(connection)
    await db.transaction(async transaction => {
      expect(await pragma((transaction as unknown as { connection: unknown }).connection, 'busy_timeout')).toBe(250)
      expect(await pragma((transaction as unknown as { connection: unknown }).connection, 'foreign_keys')).toBe(1)
    })
  })

  it.each([
    ['claves foráneas desactivadas', 'PRAGMA foreign_keys = OFF'],
    ['modo de solo lectura', 'PRAGMA query_only = ON'],
    ['reglas heredadas de ALTER', 'PRAGMA legacy_alter_table = ON']
  ])('no reutiliza una conexión que quedó con %s', async (_label, pragmaSql) => {
    const leaks: string[] = []
    const stats = open(undefined, message => leaks.push(message))

    await db.query('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)')
    const manager = db.connectionManager as unknown as {
      getConnection: (o: { uuid: string }) => Promise<{ uuid?: string, exec: (sql: string, cb: (error: Error | null) => void) => void }>
      releaseConnection: (c: unknown) => Promise<void>
    }
    const altered = await manager.getConnection({ uuid: 'alterada' })

    altered.uuid = 'alterada'
    await new Promise<void>((resolve, reject) => altered.exec(pragmaSql, error => (error ? reject(error) : resolve())))
    await manager.releaseConnection(altered)

    expect(stats()).toMatchObject({ discarded: 1, idle: 0 })
    expect(leaks).toHaveLength(1)
    await db.transaction(async transaction => {
      const connection = (transaction as unknown as { connection: unknown }).connection

      expect(connection).not.toBe(altered)
      expect(await pragma(connection, 'foreign_keys')).toBe(1)
      expect(await pragma(connection, 'query_only')).toBe(0)
      await db.query('INSERT INTO t (v) VALUES (\'x\')', { transaction })
    })
    expect(await count()).toBe(1)
  })

  it('una consulta tardía sobre una transacción ya terminada se rechaza y no llega a la siguiente', async () => {
    open()
    await db.query('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)')
    const finished = await db.transaction()

    await db.query('INSERT INTO t (v) VALUES (\'primera\')', { transaction: finished })
    await finished.commit()

    const next = await db.transaction()

    expect((next as unknown as { connection: unknown }).connection).toBe((finished as unknown as { connection: unknown }).connection)
    await expect(db.query('INSERT INTO t (v) VALUES (\'tardía\')', { transaction: finished })).rejects.toThrow(/commit has been called/i)
    await next.rollback()
    expect(await count()).toBe(1)
  })

  it('las transacciones anidadas (SAVEPOINT) usan la conexión de su madre y no la devuelven antes de tiempo', async () => {
    const stats = open()

    await db.query('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)')
    await db.transaction(async parent => {
      await db.query('INSERT INTO t (v) VALUES (\'madre\')', { transaction: parent })
      await expect(db.transaction({ transaction: parent }, async child => {
        expect((child as unknown as { connection: unknown }).connection).toBe((parent as unknown as { connection: unknown }).connection)
        await db.query('INSERT INTO t (v) VALUES (\'hija\')', { transaction: child })
        throw new Error('la hija falla')
      })).rejects.toThrow('la hija falla')
      expect(stats().idle).toBe(0)
      await db.query('INSERT INTO t (v) VALUES (\'madre sigue\')', { transaction: parent })
    })
    expect(await count()).toBe(2)
  })

  it('cuarenta transacciones a la vez no comparten conexión ni ven filas ajenas sin confirmar', async () => {
    open()
    await db.query('PRAGMA journal_mode = WAL')
    await db.query('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)')
    const inUse = new Set<unknown>()
    let overlaps = 0
    let tail: Promise<unknown> = Promise.resolve()
    // Un escritor a la vez, como la cola de sequelize.connect: lo que se prueba es el fondo de conexiones.
    const queued = <T>(work: () => Promise<T>): Promise<T> => { const run = tail.then(work)

 tail = run.catch(() => undefined)

 return run }
    const results = await Promise.allSettled(Array.from({ length: 40 }, (_, i) => queued(() => db.transaction(async transaction => {
      const connection = (transaction as unknown as { connection: unknown }).connection

      if (inUse.has(connection)) overlaps++
      inUse.add(connection)
      try {
        await db.query('INSERT INTO t (v) VALUES (:v)', { transaction, replacements: { v: `tx-${i}` } })
        const [mine] = await db.query<{ n: number }>('SELECT count(*) AS n FROM t WHERE v NOT IN (SELECT v FROM t WHERE v = :v) AND v LIKE \'tx-%\' AND CAST(substr(v, 4) AS INTEGER) % 2 = 1', { transaction, replacements: { v: `tx-${i}` }, type: QueryTypes.SELECT })

        expect(Number(mine.n)).toBe(0) // ninguna fila de una transacción impar (todas se revierten) es visible
        if (i % 2 === 1) throw new Error('revertida')
      } finally { inUse.delete(connection) }
    }))))

    expect(overlaps).toBe(0)
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(20)
    expect(await count()).toBe(20)
  })

  it('con el fondo en 0 se conserva una conexión por transacción', async () => {
    const stats = open(0)

    await db.query('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)')
    const seen = new Set<unknown>()

    for (let i = 0; i < 3; i++) {
      await db.transaction(async transaction => { seen.add((transaction as unknown as { connection: unknown }).connection) })
    }
    expect(seen.size).toBe(3)
    expect(stats()).toMatchObject({ opened: 0, reused: 0, idle: 0, discarded: 0 })
  })

  it('lee el límite del entorno y descarta valores inválidos', () => {
    expect(idleConnectionLimit(undefined)).toBe(2)
    expect(idleConnectionLimit('0')).toBe(0)
    expect(idleConnectionLimit('4')).toBe(4)
    expect(idleConnectionLimit('-1')).toBe(2)
    expect(idleConnectionLimit('abc')).toBe(2)
  })
})
