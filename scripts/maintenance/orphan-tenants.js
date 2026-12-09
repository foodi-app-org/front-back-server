/* eslint-disable no-console */
/**
 * Limpieza controlada de prefijos de comercio huérfanos en SQLite y recuperación de páginas libres.
 *
 * Uso (desde front-back-server, con el backend DETENIDO si se usa --apply sobre la base real):
 *   node scripts/maintenance/orphan-tenants.js --db <archivo>            # solo informe (no escribe)
 *   node scripts/maintenance/orphan-tenants.js --db <archivo> --apply    # elimina huérfanos vacíos y hace VACUUM
 *
 * Un prefijo `tenant_<id>` es huérfano si `<id>` no existe en `public.stores`.
 * Solo se eliminan sus tablas si TODAS están vacías. Un prefijo con alguna fila se informa y NO se toca.
 * Las filas que el comercio eliminado dejó en `public` (perfil legal, eventos de seguridad, configuración) se
 * listan como residuos y nunca se modifican.
 * --apply exige un respaldo previo hecho por quien lo ejecuta: este script no respalda.
 * Verifica antes y después: integrity_check, foreign_key_check, filas de cada tabla que queda y sumas financieras.
 */
const sqlite3 = require('sqlite3')
const fs = require('fs')

const arg = name => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined }
const DB = arg('db'); const APPLY = process.argv.includes('--apply')
if (!DB || !fs.existsSync(DB)) { console.error('falta --db <archivo existente>'); process.exit(1) }

const db = new sqlite3.Database(DB, APPLY ? sqlite3.OPEN_READWRITE : sqlite3.OPEN_READONLY)
const all = (sql, params = []) => new Promise((res, rej) => db.all(sql, params, (e, r) => e ? rej(e) : res(r)))
const exec = sql => new Promise((res, rej) => db.exec(sql, e => e ? rej(e) : res()))
const q = name => `"${name.replace(/"/g, '""')}"`

const FINANCIAL = [
  ['sale_p_all', 'sum("netTotal")'], ['sale_p_all', 'sum("totalProductsPrice")'], ['sale_line_p_all', 'sum("unitPrice" * "quantity")'], ['sale_payments', 'sum("amountAppliedMinor")'],
  ['cash_movements', 'sum("amountMinor")'], ['journal_entry_lines', 'sum("debitMinor")'], ['journal_entry_lines', 'sum("creditMinor")'],
  ['sale_refunds', 'sum("amountMinor")'], ['stock_history', 'sum("delta")'], ['product_models', 'sum("stock")']
]

async function snapshot (exclude) {
  const tables = (await all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")).map(r => r.name).filter(name => !exclude.has(name))
  const counts = {}
  for (const name of tables) counts[name] = (await all(`SELECT count(*) n FROM ${q(name)}`))[0].n
  const sums = {}
  for (const name of tables) {
    for (const [table, expr] of FINANCIAL) {
      if (!name.endsWith(`.${table}`)) continue
      sums[`${name} ${expr}`] = String((await all(`SELECT ${expr} v FROM ${q(name)}`))[0].v)
    }
  }
  const integrity = (await all('PRAGMA integrity_check')).map(r => Object.values(r)[0]).join(',')
  const fk = (await all('PRAGMA foreign_key_check')).length
  return { counts, sums, integrity, fk }
}

async function main () {
  const stores = new Set((await all('SELECT "idStore" FROM "public.stores"')).map(r => String(r.idStore)))
  const tenantTables = (await all("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'tenant\\_%' ESCAPE '\\'")).map(r => r.name)
  const byPrefix = new Map()
  for (const name of tenantTables) { const prefix = name.slice(0, name.indexOf('.')); byPrefix.set(prefix, [...(byPrefix.get(prefix) ?? []), name]) }

  const publicTables = (await all("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'public.%'")).map(r => r.name)
  const references = async id => {
    const found = []
    for (const table of publicTables) {
      const columns = (await all(`SELECT name FROM pragma_table_info(?)`, [table])).map(r => r.name)
      for (const column of columns) {
        const n = (await all(`SELECT count(*) n FROM ${q(table)} WHERE ${q(column)} = ?`, [id]))[0].n
        if (n > 0) found.push(`${table}.${column}=${n}`)
      }
    }
    return found
  }

  const removable = []; const kept = []
  for (const [prefix, tables] of byPrefix) {
    const id = prefix.slice('tenant_'.length)
    if (stores.has(id)) continue
    const rows = {}
    for (const table of tables) rows[table] = (await all(`SELECT count(*) n FROM ${q(table)}`))[0].n
    const nonEmpty = Object.entries(rows).filter(([, n]) => n > 0)
    const refs = await references(id)
    const entry = { prefix, tables, rows, refs }
    // Los residuos del comercio en `public` (perfil legal, eventos de seguridad, configuración) son historia y auditoría:
    // se informan y no se tocan. Lo único que se elimina son tablas vacías del prefijo.
    if (nonEmpty.length === 0) removable.push(entry); else kept.push({ ...entry, reason: 'tiene filas' })
  }

  const pages = async () => ({ pages: (await all('PRAGMA page_count'))[0].page_count, free: (await all('PRAGMA freelist_count'))[0].freelist_count })
  console.log(JSON.stringify({ db: DB, comercios: [...stores], huerfanosEliminables: removable.map(e => ({ prefijo: e.prefix, tablas: e.tables, residuosEnPublicNoTocados: e.refs })), huerfanosConservados: kept, paginas: await pages(), bytes: fs.statSync(DB).size }, null, 1))
  if (!APPLY) { console.log('informe solamente: no se escribió nada'); return }

  const dropped = new Set(removable.flatMap(e => e.tables))
  const before = await snapshot(dropped)
  await exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE;' + [...dropped].map(name => `DROP TABLE ${q(name)};`).join('') + 'COMMIT; PRAGMA foreign_keys = ON;')
  await exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE);')
  const after = await snapshot(new Set())
  const same = JSON.stringify(before.counts) === JSON.stringify(after.counts) && JSON.stringify(before.sums) === JSON.stringify(after.sums)
  console.log(JSON.stringify({
    tablasEliminadas: [...dropped], tablasRestantes: Object.keys(after.counts).length, filasYSumasIguales: same,
    integridadAntes: before.integrity, integridadDespues: after.integrity, fkAntes: before.fk, fkDespues: after.fk,
    sumasFinancieras: after.sums, paginas: await pages(), bytes: fs.statSync(DB).size
  }, null, 1))
  if (!same || after.integrity !== 'ok' || after.fk !== before.fk) { console.error('VERIFICACIÓN FALLIDA: restaurar el respaldo'); process.exitCode = 2 }
}
main().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => db.close())
