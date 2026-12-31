import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { inspect } from 'node:util'

import { DataTypes, Sequelize } from 'sequelize'

import {
 guardConsole,
 LogDanger,
 redactForLog
} from './logger.utils'

/** `backend.log` se entrega a soporte: ningún error puede dejar datos de clientes. Errores reales de Sequelize. */
describe('errores en el registro', () => {
  const sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
  const Client = sequelize.define(
    'client',
    {
      name: DataTypes.STRING,
      document: { type: DataTypes.STRING, unique: true },
      address: { type: DataTypes.STRING, allowNull: false },
      visits: { type: DataTypes.INTEGER, validate: { isInt: true } }
    },
    { timestamps: false }
  )
  const row = { name: 'Juan Pérez', document: '1020304050', address: 'Calle 45 # 12-30' }
  const PRIVATE = [...Object.values(row), 'INSERT', 'SELECT']
  const caught = async (work: Promise<unknown>): Promise<any> =>
    await work.then(
      () => {
        throw new Error('debía fallar')
      },
      (error: unknown) => error
    )
  const printed = (value: unknown): string =>
    inspect(redactForLog(value), { depth: 20, showHidden: true })
  const expectClean = (text: string): void => {
    for (const secret of PRIVATE) expect(text).not.toContain(secret)
  }

  beforeAll(async () => {
    await sequelize.sync()
    await Client.create(row)
  })
  afterAll(async () => {
    await sequelize.close()
  })

  it('único repetido: quedan nombre, código y pila; ni SQL, ni parámetros, ni la fila, tampoco anidados', async () => {
    const error = await caught(Client.create(row))

    // Sin limpiar, el mismo error sí los lleva.
    expect(inspect(error, { depth: 20 })).toContain('1020304050')
    const clean = redactForLog(error) as any

    expect(clean).toMatchObject({
      name: 'SequelizeUniqueConstraintError',
      message: 'Validation error',
      original: {
        code: 'SQLITE_CONSTRAINT',
        message: expect.stringContaining('UNIQUE constraint failed: clients.document')
      },
      errors: [{ message: 'document must be unique' }]
    })
    expect(clean.stack).toMatch(/^SequelizeUniqueConstraintError: Validation error\n\s+at /)
    expectClean(printed(error))
    expect(Object.keys(clean.original).sort()).toEqual(['code'])
    expect(clean.errors[0]).toEqual({ message: 'document must be unique' })
  })
  it('consulta inválida, carga masiva, validación y error envuelto', async () => {
    const bad = await caught(
      sequelize.query(
        'SELECT "x" FROM "clientes_x" WHERE "name" = :name AND "document" = :document',
        { replacements: row }
      )
    )
    const bulk = await caught(
      Client.bulkCreate([{ ...row, document: '9', address: null } as never], { validate: true })
    )
    const invalid = await caught(
      Client.create({ ...row, document: '8', visits: 'Juan Pérez' as never })
    )

    expect(redactForLog(bad)).toMatchObject({
      name: 'SequelizeDatabaseError',
      message: 'SQLITE_ERROR: no such table: clientes_x'
    })
    for (const error of [
      bad,
      bulk,
      invalid,
      new Error('No se guardó', { cause: bad }),
      { operation: 'crear', error: bad },
      [bad],
      { ...bad }
    ]) {
      expect(inspect(error, { depth: 20 })).toMatch(/Juan Pérez/)
      expectClean(printed(error))
    }
    expect(printed({ operation: 'crear', error: bad })).toContain('operation: \'crear\'')
  })
  it('el mensaje que repite el valor sale sin él, y el resto del mensaje se conserva', () => {
    const driver = Object.assign(new Error('invalid input syntax for type uuid: "Juan Pérez"'), {
      code: '22P02'
    })
    const wrapped = Object.assign(new Error('falló con 1020304050 en clients'), {
      name: 'SequelizeDatabaseError',
      parameters: ['1020304050'],
      original: driver,
      parent: driver
    })

    expect(redactForLog(wrapped)).toMatchObject({
      message: 'falló con … en clients',
      original: { code: '22P02', message: 'invalid input syntax for type uuid: …' }
    })
    expectClean(printed(wrapped))
  })
  it('una fila del negocio, un ciclo y lo que no es error', async () => {
    const cycle = Object.assign(new Error('ciclo'), {}) as Error & { cause?: unknown }

    cycle.cause = cycle
    const map = new Map([['a', 1]])

    expectClean(printed({ client: await Client.findOne() }))
    expect(printed(cycle)).toContain('ciclo')
    expect(redactForLog({ a: 1, list: ['x', null], at: map })).toEqual({
      a: 1,
      list: ['x', null],
      at: map
    })
    expect(redactForLog('texto')).toBe('texto')
  })
  it('todo console y LogDanger pasan por ahí', async () => {
    const lines: string[] = []
    const methods = ['error', 'warn', 'log', 'info', 'debug', 'trace'] as const
    const original = Object.fromEntries(
      methods.map((method) => [method, console[method]])
    ) as unknown as Console
    const error = await caught(Client.create(row))

    try {
      for (const method of methods)
        console[method] = (...args: unknown[]) => {
          lines.push(
            args
              .map((arg) => (typeof arg === 'string' ? arg : inspect(arg, { depth: 20 })))
              .join(' ')
          )
        }
      guardConsole()
      for (const method of methods) console[method]('Falló', error)
      LogDanger(error)
      LogDanger({ operation: 'x', error })
    } finally {
      Object.assign(console, original)
    }
    expect(lines).toHaveLength(8)
    for (const line of lines) {
      expectClean(line)
      expect(line).toContain('SequelizeUniqueConstraintError')
    }
  })
  it('el servidor lo instala antes de cargar cualquier otro módulo', () => {
    const imports = String(readFileSync(join(__dirname, '../../server.ts'), 'utf8')).match(
      /^import .*$/gm
    )!

    expect(imports.slice(0, 2)).toEqual([
      'import \'./configs/desktop-env.bootstrap\'',
      'import \'./shared/infrastructure/runtime/guard-console\''
    ])
  })
})
