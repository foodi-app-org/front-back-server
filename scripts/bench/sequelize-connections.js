/* eslint-disable no-console */
/**
 * Comprueba empíricamente cómo Sequelize (dialecto sqlite) maneja conexiones y pragmas.
 * Uso (desde front-back-server): node scripts/bench/sequelize-connections.js <dirTrabajo>
 *
 * Responde:
 *  1. ¿Cuántas conexiones físicas se abren para consultas sueltas y para transacciones?
 *  2. ¿synchronous / foreign_keys / busy_timeout son por conexión? ¿journal_mode persiste?
 *  3. ¿Qué valores ve una conexión de transacción recién abierta sin la envoltura de pragmas?
 */
const { Sequelize } = require('sequelize')
const fs = require('fs')
const path = require('path')

const dir = process.argv[2]
fs.mkdirSync(dir, { recursive: true })
const storage = path.join(dir, 'connections.sqlite')
for (const x of ['', '-wal', '-shm']) fs.rmSync(storage + x, { force: true })

const pragma = (connection, name) => new Promise((resolve, reject) =>
  connection.get(`PRAGMA ${name}`, (error, row) => error ? reject(error) : resolve(Object.values(row ?? {})[0])))
const run = (connection, sql) => new Promise((resolve, reject) => connection.exec(sql, error => error ? reject(error) : resolve()))

async function main () {
  const sequelize = new Sequelize({ dialect: 'sqlite', storage, logging: false })
  const manager = sequelize.connectionManager
  const original = manager.getConnection.bind(manager)
  const seen = new Map() // conexión física → etiqueta
  const log = []
  let applyOnNext = false
  manager.getConnection = async options => {
    const connection = await original(options)
    if (!seen.has(connection)) seen.set(connection, `c${seen.size + 1}`)
    log.push(`${options && options.uuid ? 'tx' : 'query'}→${seen.get(connection)}`)
    // synchronous no puede cambiarse dentro de una transacción: solo aquí, antes del BEGIN
    if (applyOnNext && options && options.uuid) { applyOnNext = false; await run(connection, 'PRAGMA synchronous=FULL; PRAGMA busy_timeout=250;') }
    return connection
  }

  await sequelize.query('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)')
  for (let i = 0; i < 3; i++) await sequelize.query('SELECT 1')
  const txState = []
  for (let i = 0; i < 3; i++) {
    await sequelize.transaction(async transaction => {
      await sequelize.query("INSERT INTO t (v) VALUES ('x')", { transaction })
      const connection = transaction.connection
      txState.push({
        synchronous: await pragma(connection, 'synchronous'),
        foreign_keys: await pragma(connection, 'foreign_keys'),
        busy_timeout: await pragma(connection, 'busy_timeout'),
        journal_mode: await pragma(connection, 'journal_mode')
      })
    })
    // journal_mode no puede cambiarse dentro de una transacción: se fija fuera, en la conexión por defecto
    if (i === 0) { await sequelize.query('PRAGMA journal_mode=WAL'); applyOnNext = true }
  }
  console.log('secuencia de conexiones:', log.join(' '))
  console.log('conexiones físicas distintas:', seen.size)
  console.log('estado visto por cada transacción (0=OFF 1=NORMAL 2=FULL):')
  for (const state of txState) console.log('  ', JSON.stringify(state))
  const fallback = await original({})
  console.log('conexión por defecto: synchronous', await pragma(fallback, 'synchronous'), 'journal_mode', await pragma(fallback, 'journal_mode'))
  await sequelize.close()
}
main().catch(error => { console.error(error); process.exit(1) })
