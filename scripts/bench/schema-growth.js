/* eslint-disable no-console */
/**
 * Simulación de crecimiento del esquema por modelo multi-tenant y años de particiones trimestrales.
 *
 * Uso (desde front-back-server):
 *   node scripts/bench/schema-growth.js <dirTrabajo> [maxTablasMedidas=330000]
 *
 * Modelos:
 *   A  tablas por comercio + particiones por comercio      T × (BASE + PART × 4 × años)
 *   B  tablas compartidas (idStore) + particiones compartidas    BASE + PART × 4 × años
 *   C  tablas por comercio + particiones compartidas        T × BASE + PART × 4 × años
 *   D  tablas compartidas + particiones por comercio        BASE + T × PART × 4 × años
 *
 * Mide: objetos de esquema, tamaño del archivo vacío, bytes de DDL, apertura de conexión + 1ª consulta,
 * memoria residente de una conexión (proceso hijo), transacción de 17 filas con conexión nueva y reutilizada,
 * y una migración (ALTER TABLE ADD COLUMN) sobre las instancias de una tabla particionada (muestra de 20, proyectada).
 * Las configuraciones que superan maxTablasMedidas se reportan como extrapolación lineal.
 */
const sqlite3 = require('sqlite3')
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const BASE = 98 // tablas por comercio hoy
const PART = 11 // tablas lógicas particionadas (ADR-P4)
const IDX = 2 // índices explícitos por tabla (hoy 764 índices / 367 tablas)

const open = file => new Promise((res, rej) => { const db = new sqlite3.Database(file, e => e ? rej(e) : res(db)) })
const exec = (db, sql) => new Promise((res, rej) => db.exec(sql, e => e ? rej(e) : res()))
const all = (db, sql) => new Promise((res, rej) => db.all(sql, (e, r) => e ? rej(e) : res(r)))
const close = db => new Promise(res => db.close(() => res()))
const now = () => Number(process.hrtime.bigint()) / 1e6
const med = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

const ddl = name => `CREATE TABLE "${name}" (id VARCHAR(36) PRIMARY KEY NOT NULL, idStore VARCHAR(36) NOT NULL, saleId VARCHAR(36), pCodeRef VARCHAR(100), amount BIGINT, name VARCHAR(255), createdAt TEXT NOT NULL);` +
  `CREATE INDEX "${name}_a" ON "${name}"(idStore, createdAt);CREATE INDEX "${name}_b" ON "${name}"(saleId);`

function * tableNames (model, tenants, years) {
  const quarters = years * 4
  const perTenantBase = model === 'A' || model === 'C'
  const perTenantPart = model === 'A' || model === 'D'
  for (let t = 0; t < (perTenantBase ? tenants : 1); t++) {
    for (let i = 0; i < BASE; i++) yield `${perTenantBase ? `tenant_${t}` : 'shared'}.base_${i}`
  }
  for (let t = 0; t < (perTenantPart ? tenants : 1); t++) {
    for (let q = 0; q < quarters; q++) {
      for (let i = 0; i < PART; i++) yield `${perTenantPart ? `tenant_${t}` : 'shared'}.part_${i}_${2027 + Math.floor(q / 4)}_q${(q % 4) + 1}`
    }
  }
}
const countTables = (model, tenants, years) => {
  const q = years * 4
  return ({ A: tenants * (BASE + PART * q), B: BASE + PART * q, C: tenants * BASE + PART * q, D: BASE + tenants * PART * q })[model]
}

async function probe (file) {
  // proceso hijo: memoria residente atribuible a una conexión con el esquema cargado
  global.gc && global.gc()
  const before = process.memoryUsage().rss
  const db = await open(file)
  await all(db, 'SELECT count(*) FROM sqlite_master')
  const after = process.memoryUsage().rss
  console.log(JSON.stringify({ rssMb: (after - before) / 1048576 }))
  await close(db)
}

async function measure (dir, model, tenants, years) {
  const file = path.join(dir, `schema-${model}-${tenants}-${years}.sqlite`)
  for (const x of ['', '-wal', '-shm']) fs.rmSync(file + x, { force: true })
  let db = await open(file)
  await exec(db, 'PRAGMA journal_mode=WAL; PRAGMA synchronous=OFF;')
  const t0 = now()
  let sql = 'BEGIN;'; let n = 0; let first = null; let firstPart = null
  for (const name of tableNames(model, tenants, years)) {
    if (!first) first = name
    if (!firstPart && name.includes('.part_0_')) firstPart = name
    sql += ddl(name)
    if (++n % 2000 === 0) { await exec(db, sql + 'COMMIT;'); sql = 'BEGIN;' }
  }
  await exec(db, sql + 'COMMIT;')
  const buildS = (now() - t0) / 1000
  const ddlBytes = (await all(db, 'SELECT sum(length(sql)) s FROM sqlite_master'))[0].s
  await exec(db, 'PRAGMA wal_checkpoint(TRUNCATE);')
  await close(db)

  const opens = []
  for (let i = 0; i < 7; i++) {
    const s = now(); const c = await open(file)
    await exec(c, 'PRAGMA busy_timeout=250; PRAGMA foreign_keys=ON;'); await all(c, `SELECT count(*) FROM "${first}"`)
    opens.push(now() - s); await close(c)
  }
  const rss = JSON.parse(execFileSync(process.execPath, ['--expose-gc', __filename, '--probe', file], { env: process.env }).toString()).rssMb

  const target = firstPart || first
  const row = i => `INSERT INTO "${target}" VALUES ('${Date.now()}-${Math.random()}-${i}','s','sale','T-1',1000,'x','2027-01-01T00:00:00.000Z');`
  const tx = () => 'BEGIN IMMEDIATE;' + Array.from({ length: 17 }, (_, i) => row(i)).join('') + 'COMMIT;'
  const fresh = []; const reused = []
  for (let i = 0; i < 15; i++) {
    const s = now(); const c = await open(file)
    await exec(c, 'PRAGMA busy_timeout=250; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;' + tx()); await close(c)
    fresh.push(now() - s)
  }
  db = await open(file)
  await exec(db, 'PRAGMA busy_timeout=250; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;' + tx())
  for (let i = 0; i < 200; i++) { const s = now(); await exec(db, tx()); reused.push(now() - s) }

  // migración: una columna nueva en todas las instancias de la tabla lógica part_0
  const instances = [...tableNames(model, tenants, years)].filter(name => name.includes('.part_0_'))
  // se muestrean hasta 20 sentencias (cada ALTER reanaliza el esquema: costo ∝ objetos) y se proyecta al total
  const sample = instances.slice(0, 20)
  const m0 = now()
  for (const name of sample) await exec(db, `ALTER TABLE "${name}" ADD COLUMN extra INTEGER;`)
  const alterMs = (now() - m0) / sample.length
  const migrationS = alterMs * instances.length / 1000
  await close(db)
  const sizeMb = fs.statSync(file).size / 1048576
  for (const x of ['', '-wal', '-shm']) fs.rmSync(file + x, { force: true })

  return { tables: n, objects: n * (1 + IDX), sizeMb, ddlMb: ddlBytes / 1048576, buildS, openMs: med(opens), rssMb: rss, txFreshMs: med(fresh), txReusedMs: med(reused), migTables: instances.length, alterMs, migrationS }
}

async function main () {
  if (process.argv[2] === '--probe') return probe(process.argv[3])
  const dir = process.argv[2]; const cap = Number(process.argv[3] || 330000)
  fs.mkdirSync(dir, { recursive: true })
  const db = await open(':memory:')
  console.log(`node ${process.version} sqlite ${(await all(db, 'select sqlite_version() v'))[0].v} ${process.platform}/${process.arch}`)
  await close(db)
  console.log('modelo|comercios|años|tablas|objetos|archivoMB|ddlMB|aperturaMs|rssMB|txConexionNuevaMs|txReutilizadaMs|migracionTablas|alterMs|migracionS|medido')
  const fmt = v => typeof v === 'number' ? (v >= 100 ? v.toFixed(0) : v.toFixed(2)) : v
  const perTable = {} // modelo → última medición, para extrapolar
  for (const years of [5, 10]) {
    for (const model of ['A', 'B', 'C', 'D']) {
      for (const tenants of [1, 10, 50, 100, 1000]) {
        if (model === 'B' && tenants !== 1 && tenants !== 1000) continue // B no depende del nº de comercios
        const tables = countTables(model, tenants, years)
        let r; let measured = 'sí'
        if (tables <= cap) { r = await measure(dir, model, tenants, years); perTable[model] = r } else {
          const k = tables / perTable[model].tables; const b = perTable[model]; measured = 'extrapolado (lineal: cota inferior)'
          const q = years * 4; const mig = (model === 'A' || model === 'D') ? tenants * q : q
          r = { tables, objects: tables * (1 + IDX), sizeMb: b.sizeMb * k, ddlMb: b.ddlMb * k, openMs: b.openMs * k, rssMb: b.rssMb * k, txFreshMs: b.txFreshMs + (b.openMs * k - b.openMs), txReusedMs: b.txReusedMs, migTables: mig, alterMs: b.alterMs * k, migrationS: b.alterMs * k * mig / 1000 }
        }
        console.log([model, tenants, years, r.tables, r.objects, fmt(r.sizeMb), fmt(r.ddlMb), fmt(r.openMs), fmt(r.rssMb), fmt(r.txFreshMs), fmt(r.txReusedMs), r.migTables, fmt(r.alterMs), fmt(r.migrationS), measured].join('|'))
      }
    }
  }
}
main().catch(e => { console.error(e); process.exit(1) })
