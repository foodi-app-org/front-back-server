/** @jest-environment node */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { QueryTypes, Sequelize } from 'sequelize'

import {
 backupIsDue, backupSettings, backupSqlite, listBackups, startBackupSchedule, verifyBackup
} from '../sqlite-backup'
import {
  analyzeStaleTables,
  analyzeUnanalyzedTables,
  maintenanceSettings,
  startSqliteMaintenance
} from '../sqlite-maintenance'

describe('mantenimiento y respaldo de SQLite', () => {
  let dir: string
  let db: Sequelize
  const file = () => path.join(dir, 'database.sqlite')
  const backups = () => path.join(dir, 'backups')
  const scalar = async (sql: string): Promise<unknown> => Object.values((await db.query(sql, { type: QueryTypes.SELECT }))[0] as object)[0]
  const fill = async (rows: number): Promise<void> => {
    await db.transaction(async transaction => {
      for (let i = 0; i < rows; i++) await db.query('INSERT INTO t (v) VALUES (:v)', { transaction, replacements: { v: 'x'.repeat(500) } })
    })
  }

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlite-upkeep-'))
    db = new Sequelize({ dialect: 'sqlite', storage: file(), logging: false })
    await db.query('PRAGMA journal_mode = WAL')
    await db.query('PRAGMA wal_autocheckpoint = 0')
    await db.query('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)')
    await db.query('CREATE INDEX t_v ON t (v)')
  })
  afterEach(async () => {
    await db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  describe('checkpoint en segundo plano', () => {
    it('vuelca el WAL a la base sin esperar al umbral automático', async () => {
      const maintenance = startSqliteMaintenance(db, { checkpointMs: 0, optimizeMs: 0 })

      await fill(300)
      const [before] = await db.query('PRAGMA wal_checkpoint(NOOP)', { type: QueryTypes.SELECT }).catch(() => [null])

      void before
      expect(fs.statSync(`${file()}-wal`).size).toBeGreaterThan(100_000)
      await maintenance.checkpoint()
      // Tras un checkpoint completo, la siguiente escritura reutiliza el WAL desde el principio.
      const [state] = await db.query('PRAGMA wal_checkpoint(PASSIVE)', { type: QueryTypes.SELECT }) as Array<{ busy: number, log: number, checkpointed: number }>

      expect(state.busy).toBe(0)
      expect(state.checkpointed).toBe(state.log)
      await maintenance.stop()
    })

    it('no se solapa consigo mismo y no falla la aplicación si el checkpoint falla', async () => {
      const errors: string[] = []
      const query = jest.spyOn(db, 'query')
      const maintenance = startSqliteMaintenance(db, { checkpointMs: 0, optimizeMs: 0, onError: message => errors.push(message) })

      await Promise.all([maintenance.checkpoint(), maintenance.checkpoint(), maintenance.checkpoint()])
      expect(query.mock.calls.filter(call => String(call[0]).includes('wal_checkpoint'))).toHaveLength(1)

      query.mockRejectedValueOnce(new Error('SQLITE_BUSY'))
      await expect(maintenance.checkpoint()).resolves.toBeUndefined()
      expect(errors).toEqual(['SQLite checkpoint: SQLITE_BUSY'])
      query.mockRestore()
      await maintenance.stop()
    })

    it('avisa cuando una lectura abierta de otra conexión impide reiniciar el WAL, y se recupera al cerrarse', async () => {
      const warnings: string[] = []
      const maintenance = startSqliteMaintenance(db, { checkpointMs: 0, optimizeMs: 0, walWarnFrames: 20, walRestartFrames: 1_000_000, onWarning: message => warnings.push(message) })

      await fill(10)
      // Un lector de otra conexión (como el servidor huérfano) fija su instantánea.
      const reader = new Sequelize({ dialect: 'sqlite', storage: file(), logging: false })
      const open = await reader.transaction()

      await reader.query('SELECT COUNT(*) FROM t', { transaction: open })
      await fill(300)
      await maintenance.checkpoint()
      expect(maintenance.wal()).toMatchObject({ stuckSince: expect.any(String) })
      expect(maintenance.wal()!.frames - maintenance.wal()!.checkpointed).toBeGreaterThanOrEqual(20)
      expect(warnings).toEqual([expect.stringContaining('impide reiniciar el WAL')])
      // Sin el lector, el siguiente checkpoint vuelca todo y deja de estar atascado.
      await open.commit()
      await reader.close()
      await maintenance.checkpoint()
      expect(maintenance.wal()).toMatchObject({ stuckSince: null })
      expect(maintenance.wal()!.checkpointed).toBe(maintenance.wal()!.frames)
      await maintenance.stop()
    })

    it('el temporizador hace checkpoints solo', async () => {
      const maintenance = startSqliteMaintenance(db, { checkpointMs: 10, optimizeMs: 0 })

      await fill(200)
      await new Promise(resolve => setTimeout(resolve, 80))
      const [state] = await db.query('PRAGMA wal_checkpoint(PASSIVE)', { type: QueryTypes.SELECT }) as Array<{ log: number, checkpointed: number }>

      expect(state.checkpointed).toBe(state.log)
      await maintenance.stop()
    })
  })

  describe('PRAGMA optimize', () => {
    it('se ejecuta con límite de análisis, también al detenerse, y deja estadísticas', async () => {
      const query = jest.spyOn(db, 'query')
      const maintenance = startSqliteMaintenance(db, { checkpointMs: 0, optimizeMs: 0, analysisLimit: 123 })

      await fill(500)
      await db.query('SELECT count(*) FROM t WHERE v = :v', { replacements: { v: 'x' } })
      await maintenance.optimize()
      const statements = query.mock.calls.map(call => String(call[0]))

      expect(statements.indexOf('PRAGMA analysis_limit = 123')).toBeGreaterThanOrEqual(0)
      expect(statements.indexOf('PRAGMA optimize')).toBeGreaterThan(statements.indexOf('PRAGMA analysis_limit = 123'))
      query.mockClear()
      // Turno de la cola de escritura = duración del callback de una transacción gestionada.
      let turns = 0

      type Work = (t: unknown) => Promise<unknown>
      const managed = db.transaction.bind(db) as (work: Work) => Promise<unknown>
      const transaction = jest.spyOn(db, 'transaction').mockImplementation(((work: Work) =>
        managed(async t => { turns++; try { return await work(t) } finally { turns-- } })) as never)
      const inTurn: string[] = []

      query.mockImplementation(function (this: Sequelize, ...args: Parameters<Sequelize['query']>) {
        if (turns > 0) inTurn.push(String(args[0]))

        return Sequelize.prototype.query.apply(this, args)
      } as never)
      await maintenance.stop()
      transaction.mockRestore()
      // Sin el control de transacción (BEGIN/COMMIT también pasan por query).
      const onStop = query.mock.calls.filter(call => !/^(BEGIN|COMMIT|ROLLBACK)/i.test(String(call[0])))
      const [limit, optimize] = onStop.slice(-2)

      // El límite se fija justo antes de optimize, los dos en la conexión de consultas sueltas (optimize < 3.46
      // solo mira las tablas que consultó su conexión) y durante un turno de la cola de escritura (optimize
      // puede ejecutar ANALYZE y tomar el lock de escritura, regresión SQLITE_BUSY en venta).
      expect(String(limit[0])).toBe('PRAGMA analysis_limit = 123')
      expect(String(optimize[0])).toBe('PRAGMA optimize')
      expect((limit[1] as { transaction?: unknown }).transaction).toBeUndefined()
      expect((optimize[1] as { transaction?: unknown }).transaction).toBeUndefined()
      expect(inTurn).toEqual(expect.arrayContaining(['PRAGMA analysis_limit = 123', 'PRAGMA optimize']))
      query.mockRestore()
      await maintenance.stop() // idempotente
    })

    it('analiza las tablas con índices sin estadísticas aunque ninguna consulta las haya usado', async () => {
      await fill(300)
      await db.query('CREATE TABLE u (id INTEGER PRIMARY KEY, k TEXT)')
      await db.query('CREATE INDEX u_k ON u (k)')
      await db.query('INSERT INTO u (k) SELECT \'k\' || (id % 3) FROM t')
      const maintenance = startSqliteMaintenance(db, { checkpointMs: 0, optimizeMs: 0, analysisLimit: 100 })

      await maintenance.optimize()
      const stats = await db.query<{ idx: string }>('SELECT "idx" FROM sqlite_stat1 ORDER BY "idx"', { type: QueryTypes.SELECT })

      expect(stats.map(row => row.idx)).toEqual(expect.arrayContaining(['t_v', 'u_k']))
      const query = jest.spyOn(db, 'query')

      await maintenance.optimize()
      expect(query.mock.calls.map(call => String(call[0])).filter(sql => sql.startsWith('ANALYZE'))).toEqual([])
      query.mockRestore()
      await maintenance.stop()
    })

    it('una tabla vacía (sin filas en sqlite_stat1) se analiza una vez y no ocupa el cupo de las demás', async () => {
      await db.query('CREATE TABLE vacia (id INTEGER PRIMARY KEY, k TEXT)')
      await db.query('CREATE INDEX vacia_k ON vacia (k)')
      const { analyzeUnanalyzedTables } = require('../sqlite-maintenance')

      expect(await analyzeUnanalyzedTables(db, 100)).toEqual(expect.arrayContaining(['t', 'vacia']))
      expect(await db.query('SELECT "idx" FROM sqlite_stat1 WHERE "tbl" = \'vacia\'', { type: QueryTypes.SELECT })).toEqual([])
      expect(await analyzeUnanalyzedTables(db, 100)).toEqual([])
    })

    it('la conexión suelta escribe sqlite_stat1 mientras una transacción gestionada sin escrituras sigue abierta (sin SQLITE_BUSY ni bloqueo)', async () => {
      await fill(300)
      await db.query('SELECT count(*) FROM t WHERE v = :v', { replacements: { v: 'x' } })
      let timer: ReturnType<typeof setTimeout> | undefined
      const deadline = new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error('bloqueo')), 5000) })

      await Promise.race([deadline, db.transaction(async transaction => {
        await db.query('SELECT count(*) FROM t', { transaction }) // instantánea de lectura abierta
        await db.query('PRAGMA analysis_limit = 100')
        await db.query('ANALYZE t')
        await db.query('PRAGMA optimize')
      })]).finally(() => clearTimeout(timer))
      expect(Number(await scalar('SELECT count(*) FROM sqlite_stat1 WHERE "tbl" = \'t\''))).toBeGreaterThan(0)
    })

    it('un bloque de ANALYZE revertido no marca sus tablas como analizadas; los bloques confirmados sí', async () => {
      // 25 tablas con índice: bloque 1 = 20 tablas (confirmado), bloque 2 = 5 (falla en su 2º ANALYZE).
      await fill(1)
      const names = Array.from({ length: 25 }, (_, i) => `z${String(i).padStart(2, '0')}`)

      for (const name of names) {
        await db.query(`CREATE TABLE ${name} (id INTEGER PRIMARY KEY, k TEXT)`)
        await db.query(`CREATE INDEX ${name}_k ON ${name} (k)`)
        await db.query(`INSERT INTO ${name} (k) VALUES ('a'), ('b')`)
      }
      const all = ['t', ...names].sort()
      const secondChunk = all.slice(20)
      const query = jest.spyOn(db, 'query')
      const original = query.getMockImplementation() ?? Sequelize.prototype.query

      query.mockImplementation(function (this: Sequelize, ...args: Parameters<Sequelize['query']>) {
        if (String(args[0]) === `ANALYZE "${secondChunk[1]}"`) return Promise.reject(new Error('SQLITE_BUSY'))

        return (original as (...a: unknown[]) => unknown).apply(this, args)
      } as never)
      await expect(analyzeUnanalyzedTables(db, 100)).rejects.toThrow('SQLITE_BUSY')
      query.mockRestore()

      const analyzed = await db.query<{ tbl: string }>('SELECT DISTINCT "tbl" FROM sqlite_stat1 ORDER BY "tbl"', { type: QueryTypes.SELECT })

      expect(analyzed.map(row => row.tbl)).toEqual(all.slice(0, 20))
      // El siguiente ciclo reintenta solo el bloque revertido.
      expect(await analyzeUnanalyzedTables(db, 100)).toEqual(secondChunk)
    })

    it('re-analiza las tablas cuyas estadísticas se tomaron con muy pocas filas (regresión etapa 6: rollup de 618 s)', async () => {

      await fill(1)
      await db.query('ANALYZE t')
      expect(await scalar('SELECT "stat" FROM sqlite_stat1 WHERE "idx" = \'t_v\'')).toMatch(/^1 /)
      expect(await analyzeStaleTables(db, 100)).toEqual([])
      await fill(250)
      expect(await analyzeStaleTables(db, 100)).toEqual(['t'])
      expect(Number(String(await scalar('SELECT "stat" FROM sqlite_stat1 WHERE "idx" = \'t_v\'')).split(' ')[0])).toBeGreaterThan(100)
      expect(await analyzeStaleTables(db, 100)).toEqual([])
    })

    it('ANALYZE corre dentro de transacciones gestionadas (cola de escritura), nunca suelto (regresión SQLITE_BUSY en venta)', async () => {
      await fill(1)
      await db.query('ANALYZE t')
      await fill(250)
      const query = jest.spyOn(db, 'query')

      expect(await analyzeStaleTables(db, 100)).toEqual(['t'])
      const analyzes = query.mock.calls.filter(call => String(call[0]).startsWith('ANALYZE') || String(call[0]).startsWith('PRAGMA analysis_limit'))

      query.mockRestore()
      expect(analyzes.length).toBe(2)
      for (const call of analyzes) expect((call[1] as { transaction?: unknown }).transaction).toBeTruthy()
    })

    it('la comprobación de estadísticas corre poco después de arrancar y avisa lo que re-analizó', async () => {
      await fill(1)
      await db.query('ANALYZE t')
      await fill(250)
      const warnings: string[] = []
      const maintenance = startSqliteMaintenance(db, { checkpointMs: 0, optimizeMs: 0, statsMs: 20, onWarning: message => warnings.push(message) })

      await new Promise(resolve => setTimeout(resolve, 200))
      await maintenance.stop()
      expect(warnings.some(message => message.includes('re-analizadas: 1 tablas'))).toBe(true)
      expect(Number(String(await scalar('SELECT "stat" FROM sqlite_stat1 WHERE "idx" = \'t_v\'')).split(' ')[0])).toBeGreaterThan(100)
    })

    it('lee los intervalos del entorno y nunca deja el análisis sin límite', () => {
      expect(maintenanceSettings({})).toEqual({ checkpointMs: 1000, optimizeMs: 3_600_000, statsMs: 60_000, analysisLimit: 400, walWarnFrames: 16_384, walRestartFrames: 262_144 })
      expect(maintenanceSettings({ SQLITE_CHECKPOINT_INTERVAL_MS: '0', SQLITE_OPTIMIZE_INTERVAL_MS: '5', SQLITE_STATS_CHECK_INTERVAL_MS: '0', SQLITE_ANALYSIS_LIMIT: '0' }))
        .toEqual({ checkpointMs: 0, optimizeMs: 5, statsMs: 0, analysisLimit: 400, walWarnFrames: 16_384, walRestartFrames: 262_144 })
      expect(maintenanceSettings({ SQLITE_CHECKPOINT_INTERVAL_MS: 'x' }).checkpointMs).toBe(1000)
    })
  })

  describe('respaldo en línea', () => {
    it('copia mientras hay una transacción abierta, verifica la copia y la copia se puede restaurar', async () => {
      await fill(400)
      const open = await db.transaction()

      await db.query('INSERT INTO t (v) VALUES (\'sin confirmar\')', { transaction: open })
      const manifest = await backupSqlite(file(), backups(), { now: () => new Date('2027-01-05T10:00:00Z') })

      await open.commit()

      expect(manifest).toMatchObject({ file: 'database.auto-20270105-100000.sqlite', quickCheck: 'ok', foreignKeyViolations: 0, tables: 1 })
      expect(fs.readdirSync(backups()).sort()).toEqual(['database.auto-20270105-100000.sqlite', 'database.auto-20270105-100000.sqlite.json'])
      // Restauración: el archivo se abre como base y contiene solo lo confirmado al iniciar la copia.
      const restored = new Sequelize({ dialect: 'sqlite', storage: path.join(backups(), manifest.file), logging: false })
      const [row] = await restored.query('SELECT count(*) AS n, sum(length(v)) AS bytes FROM t', { type: QueryTypes.SELECT }) as Array<{ n: number, bytes: number }>

      await restored.close()
      expect(row).toEqual({ n: 400, bytes: 200_000 })
      expect(await scalar('SELECT count(*) FROM t')).toBe(401)
    })

    it('verifica una base con índice de búsqueda FTS5 (regresión: ninguna copia automática pasaba desde el buscador de productos)', async () => {
      await db.query('CREATE VIRTUAL TABLE t_fts USING fts5(v)')
      await db.query('INSERT INTO t_fts (v) VALUES (\'pan de queso\'), (\'café\')')
      const made = await backupSqlite(file(), backups())
      const copy = new Sequelize({ dialect: 'sqlite', storage: path.join(backups(), made.file), logging: false })

      try {
        expect(made.quickCheck).toBe('ok')
        expect(await copy.query('SELECT v FROM t_fts WHERE t_fts MATCH \'queso\'', { type: QueryTypes.SELECT })).toEqual([{ v: 'pan de queso' }])
      } finally { await copy.close() }
    })

    it('conserva solo los últimos N respaldos propios y no toca otros archivos', async () => {
      fs.mkdirSync(backups(), { recursive: true })
      fs.writeFileSync(path.join(backups(), 'database.pre-migracion.sqlite'), 'manual')
      for (const day of ['01', '02', '03', '04']) await backupSqlite(file(), backups(), { keep: 2, now: () => new Date(`2027-02-${day}T08:00:00Z`) })
      expect(listBackups(backups()).map(b => b.file)).toEqual(['database.auto-20270204-080000.sqlite', 'database.auto-20270203-080000.sqlite'])
      expect(fs.readFileSync(path.join(backups(), 'database.pre-migracion.sqlite'), 'utf8')).toBe('manual')
    })

    it('una copia que no pasa la verificación no queda como respaldo ni desplaza a los anteriores', async () => {
      const good = await backupSqlite(file(), backups(), { now: () => new Date('2027-03-01T08:00:00Z') })

      await expect(backupSqlite(path.join(dir, 'no-existe.sqlite'), backups(), { now: () => new Date('2027-03-02T08:00:00Z') })).rejects.toThrow()
      expect(listBackups(backups()).map(b => b.file)).toEqual([good.file])
      expect(fs.readdirSync(backups()).some(name => name.endsWith('.partial'))).toBe(false)

      const corrupt = path.join(dir, 'corrupta.sqlite')

      fs.writeFileSync(corrupt, Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(8192, 7)]))
      await expect(verifyBackup(corrupt)).rejects.toThrow()
    })

    it('borra las copias a medias de un proceso cerrado; no una en curso ni archivos ajenos', async () => {
      fs.mkdirSync(backups(), { recursive: true })
      const put = (name: string, minutes: number): void => {
        const target = path.join(backups(), name); const at = new Date(Date.now() - minutes * 60_000)

        fs.writeFileSync(target, 'x'); fs.utimesSync(target, at, at)
      }

      for (const suffix of ['', '-journal', '-wal', '-shm']) put(`database.auto-20270101-080000.sqlite.partial${suffix}`, 90)
      put('database.auto-20270102-080000.sqlite.partial', 1); put('database.auto-20270103-080000.sqlite', 90); put('mi-copia.sqlite.partial', 90)
      const made = await backupSqlite(file(), backups())

      expect(fs.readdirSync(backups()).sort()).toEqual(['database.auto-20270102-080000.sqlite.partial', 'database.auto-20270103-080000.sqlite', made.file, `${made.file}.json`, 'mi-copia.sqlite.partial'].sort())
    })

    it('no copia nada más arrancar: un reinicio seguido no deja una copia cortada', () => {
      jest.useFakeTimers()
      try {
        const results: unknown[] = []
        const stop = startBackupSchedule(path.join(dir, 'no-existe.sqlite'), backups(), { onResult: result => results.push(result) })

        jest.advanceTimersByTime(119_000); expect(fs.existsSync(backups())).toBe(false)
        stop(); jest.advanceTimersByTime(3 * 60 * 60_000); expect(fs.existsSync(backups())).toBe(false)

        const again = startBackupSchedule(path.join(dir, 'no-existe.sqlite'), backups())

        jest.advanceTimersByTime(120_000); expect(fs.existsSync(backups())).toBe(true); again()
      } finally { jest.useRealTimers() }
    })

    it('sabe cuándo toca un respaldo nuevo', async () => {
      const day = 24 * 60 * 60_000

      expect(backupIsDue(backups(), day)).toBe(true)
      await backupSqlite(file(), backups(), { now: () => new Date('2027-04-01T08:00:00Z') })
      expect(backupIsDue(backups(), day, new Date('2027-04-01T20:00:00Z'))).toBe(false)
      expect(backupIsDue(backups(), day, new Date('2027-04-02T08:00:00Z'))).toBe(true)
      expect(backupSettings({})).toEqual({ keep: 7, intervalMs: day })
      expect(backupSettings({ SQLITE_BACKUP_KEEP: '0', SQLITE_BACKUP_INTERVAL_HOURS: '0' })).toEqual({ keep: 7, intervalMs: 0 })
    })
  })
})
