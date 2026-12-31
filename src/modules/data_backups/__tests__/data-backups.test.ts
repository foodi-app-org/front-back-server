/** @jest-environment node */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { QueryTypes, Sequelize } from 'sequelize'

import {
 assertKept, FREE_SPACE_MARGIN_BYTES, listBackups
} from '../../../shared/infrastructure/db/sequelize/sqlite-backup'
import {
 BACKUP_ERROR_MESSAGES, backupAlert, backupErrorCode, type BackupState, isLowSpace
} from '../domain/data-backup'
import { FileBackupStateStore, STATE_FILE } from '../infrastructure/backup-state.store'
import {
 copyBackupTo, ownFolder, prepareExternalFolder
} from '../infrastructure/external-folder'
import { createDataBackups } from '../main/data-backups.factory'

const HOUR = 60 * 60_000

describe('espacio del disco', () => {
  const GB = 1024 ** 3

  it.each([
    ['base pequeña, justo en el mínimo', 2 * GB, GB / 100, false],
    ['base pequeña, por debajo', 2 * GB - 1, GB / 100, true],
    ['base grande: deben caber dos', 4 * GB, 2.2 * GB, true],
    ['base grande con espacio', 5 * GB, 2.2 * GB, false],
    ['no se pudo leer', null, 9 * GB, false]
  ])('%s', (_name, free, database, low) => { expect(isLowSpace(free, database)).toBe(low) })
})

describe('copias de seguridad con segunda carpeta', () => {
  let root: string
  let db: Sequelize
  let clock: Date
  const data = () => path.join(root, 'app_data')
  const database = () => path.join(data(), 'database.sqlite')
  const backups = () => path.join(data(), 'backups')
  const usb = () => path.join(root, 'usb')
  const logs: string[] = []
  const create = (options: { keep?: number, intervalMs?: number } = {}) =>
    createDataBackups({ database: database(), backups: backups() }, { now: () => clock, log: message => { logs.push(message) }, ...options })
  const external = () => ownFolder(usb(), (JSON.parse(fs.readFileSync(path.join(backups(), STATE_FILE), 'utf8')) as BackupState).installationId)
  const sales = async (source: Sequelize) => ({
    rows: await source.query('SELECT id, product, total FROM sales ORDER BY id', { type: QueryTypes.SELECT }),
    total: await source.query('SELECT count(id) AS n, sum(total) AS total FROM sales', { type: QueryTypes.SELECT }),
    search: await source.query('SELECT rowid FROM sales_fts WHERE sales_fts MATCH \'queso\' ORDER BY rowid', { type: QueryTypes.SELECT })
  })

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'copias-'))
    fs.mkdirSync(data()); fs.mkdirSync(usb())
    clock = new Date('2026-11-10T15:00:00Z')
    logs.length = 0
    db = new Sequelize({ dialect: 'sqlite', storage: database(), logging: false })
    await db.query('PRAGMA journal_mode = WAL')
    await db.query('CREATE TABLE sales (id INTEGER PRIMARY KEY, product TEXT NOT NULL, total INTEGER NOT NULL)')
    await db.query('CREATE VIRTUAL TABLE sales_fts USING fts5(product, content=\'sales\', content_rowid=\'id\')')
    for (let id = 1; id <= 40; id++) {
      const product = id % 2 ? 'pan de queso' : 'café'

      await db.query('INSERT INTO sales (id, product, total) VALUES (:id, :product, :total)', { replacements: { id, product, total: id * 1_250 } })
      await db.query('INSERT INTO sales_fts (rowid, product) VALUES (:id, :product)', { replacements: { id, product } })
    }
    fs.writeFileSync(path.join(data(), 'store_1.png'), 'logo')
    fs.writeFileSync(path.join(data(), 'session-signing-key'), 'secreto')
  })
  afterEach(async () => {
    jest.restoreAllMocks()
    await db.close()
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('de extremo a extremo: copia externa, restauración en una carpeta limpia y mismos datos', async () => {
    const service = create()

    await service.setFolder(usb(), 'dueno')
    await service.idle()
    expect(service.overview()).toMatchObject({ alert: 'SAME_DISK', running: false, copies: 1, state: { external: { lastAttempt: { error: null } } } })
    const before = await sales(db)
    // Lo vendido después de la copia no puede aparecer: la comparación es contra el momento de la copia.

    await db.query('INSERT INTO sales (id, product, total) VALUES (99, \'posterior\', 1)')

    const clean = path.join(root, 'otro-equipo')
    const [copy] = listBackups(external())

    fs.mkdirSync(clean)
    fs.copyFileSync(path.join(external(), copy.file), path.join(clean, 'database.sqlite'))
    const restored = new Sequelize({ dialect: 'sqlite', storage: path.join(clean, 'database.sqlite'), logging: false })

    try {
      const after = await sales(restored)

      expect(after).toEqual(before)
      expect(after.search).toHaveLength(20)
      // La base restaurada admite nuevas ventas.
      await restored.query('INSERT INTO sales (id, product, total) VALUES (41, \'nueva\', 10)')
    } finally { await restored.close() }
    expect(fs.readFileSync(path.join(external(), 'imagenes', 'store_1.png'), 'utf8')).toBe('logo')
    // Solo la base y las imágenes salen del equipo: nunca claves ni otros archivos.
    expect(fs.readdirSync(external()).sort()).toEqual([copy.file, `${copy.file}.json`, 'imagenes'].sort())
    expect(fs.readdirSync(path.join(external(), 'imagenes'))).toEqual(['store_1.png'])
  })

  it('USB ausente: la copia local queda, el fallo se ve y se pone al día al reconectar, sin escribir en el punto de montaje vacío', async () => {
    const service = create()

    await service.setFolder(usb(), 'dueno'); await service.idle()
    fs.renameSync(usb(), `${usb()}-fuera`)
    clock = new Date(clock.getTime() + 25 * HOUR)
    await service.check()
    expect(service.overview()).toMatchObject({ alert: 'EXTERNAL_FAILED', copies: 2, state: { lastAttempt: { error: null }, external: { lastAttempt: { error: 'UNAVAILABLE' } } } })
    // El punto de montaje sigue existiendo, vacío, en el disco del equipo.

    fs.mkdirSync(usb())
    clock = new Date(clock.getTime() + HOUR)
    await service.check()
    expect(service.overview().alert).toBe('EXTERNAL_FAILED')
    expect(fs.readdirSync(usb())).toEqual([])
    // Reconectado: la siguiente revisión lo resuelve sin esperar otra copia diaria.

    fs.rmdirSync(usb()); fs.renameSync(`${usb()}-fuera`, usb())
    clock = new Date(clock.getTime() + HOUR)
    await service.check()
    expect(service.overview()).toMatchObject({ alert: 'SAME_DISK', copies: 2 })
    expect(listBackups(external())).toHaveLength(2)
  })

  it('copia local dañada después de verificada: no se propaga; se hace otra y esa es la que sale', async () => {
    const service = create()

    await service.setFolder(usb(), 'dueno'); await service.idle()
    fs.renameSync(usb(), `${usb()}-fuera`)
    clock = new Date(clock.getTime() + 25 * HOUR)
    await service.check()
    const [damaged] = listBackups(backups())
    const file = path.join(backups(), damaged.file)
    const bytes = fs.readFileSync(file)

    bytes[bytes.length - 100] ^= 0xff
    fs.writeFileSync(file, bytes)
    fs.renameSync(`${usb()}-fuera`, usb())
    clock = new Date(clock.getTime() + HOUR)
    await service.check()
    expect(listBackups(external()).map(copy => copy.file)).not.toContain(damaged.file)
    expect(listBackups(external())[0].file).toBe(listBackups(backups())[0].file)
    expect(service.overview().alert).toBe('SAME_DISK')
  })

  it('al elegir la carpeta sale una copia nueva, no la del día anterior; reiniciar o revisar antes de 24 h no crea otra', async () => {
    const service = create()

    await service.beforeStart(1024 ** 3)
    clock = new Date(clock.getTime() + 23 * HOUR); await service.check(); await create().beforeStart(1024 ** 3)
    expect(service.overview().copies).toBe(1)
    await service.setFolder(usb(), 'dueno'); await service.idle()
    expect(listBackups(external())[0].createdAt).toBe(clock.toISOString())
  })

  it('instalación nueva: el comercio creado después de la primera copia entra en la siguiente revisión, una sola vez', async () => {
    const service = create()

    await service.beforeStart(1024 ** 3)
    await db.query('CREATE TABLE store_products (id INTEGER PRIMARY KEY)')
    clock = new Date(clock.getTime() + HOUR); await service.check()
    expect(listBackups(backups())).toHaveLength(2)
    clock = new Date(clock.getTime() + HOUR); await service.check()
    expect(listBackups(backups())).toHaveLength(2)
  })

  it('con las copias automáticas desactivadas, un comercio nuevo no crea ninguna', async () => {
    await create().beforeStart(1024 ** 3)
    await db.query('CREATE TABLE store_products (id INTEGER PRIMARY KEY)')
    clock = new Date(clock.getTime() + HOUR); await create({ intervalMs: 0 }).check()
    expect(listBackups(backups())).toHaveLength(1)
  })

  it('una copia externa dañada en la memoria se detecta y se vuelve a copiar', async () => {
    const service = create()

    await service.setFolder(usb(), 'dueno'); await service.idle()
    const [copy] = listBackups(external())
    const file = path.join(external(), copy.file)
    const good = fs.readFileSync(file)

    fs.writeFileSync(file, Buffer.alloc(good.length, 1))
    await service.setFolder(usb(), 'dueno'); await service.idle()
    expect(fs.readFileSync(file).equals(good)).toBe(true)
  })

  it('una copia local que falla queda registrada y se ve tras reiniciar', async () => {
    const service = create()

    service.copyNow(); await service.idle()
    fs.renameSync(database(), `${database()}.x`)
    clock = new Date(clock.getTime() + 25 * HOUR)
    await service.check()
    expect(service.overview().alert).toBe('FAILED')
    expect(create().overview()).toMatchObject({ alert: 'FAILED', copies: 1, state: { lastAttempt: { error: expect.any(String) }, lastVerified: { file: expect.any(String) } } })
  })

  it('dos copias a la vez: la segunda se rechaza y solo queda una', async () => {
    const service = create()

    service.copyNow()
    expect(service.overview().running).toBe(true)
    expect(() => { service.copyNow() }).toThrow(expect.objectContaining({ code: 'IN_PROGRESS' }))
    await expect(service.setFolder(usb(), 'dueno')).rejects.toMatchObject({ code: 'IN_PROGRESS' })
    await service.check()
    await service.idle()
    expect(listBackups(backups())).toHaveLength(1)
    expect(service.overview().running).toBe(false)
  })

  it('la rotación externa conserva lo ajeno, también lo que se llama igual en otra carpeta', async () => {
    const service = create({ keep: 2 })

    await service.setFolder(usb(), 'dueno'); await service.idle()
    const foreign = path.join(usb(), 'database.auto-20200101-000000.sqlite')
    const other = path.join(usb(), 'copias-seguridad-otroequi')
    const mine = path.join(external(), 'mis-notas.txt')

    fs.mkdirSync(other)
    for (const file of [foreign, `${foreign}.json`, path.join(other, 'database.auto-20200101-000000.sqlite'), mine, path.join(external(), 'database.auto-20200102-000000.sqlite')]) fs.writeFileSync(file, 'ajeno')
    for (let day = 0; day < 4; day++) {
      clock = new Date(clock.getTime() + 25 * HOUR)
      await service.check()
    }
    expect(listBackups(external())).toHaveLength(2)
    for (const file of [foreign, `${foreign}.json`, path.join(other, 'database.auto-20200101-000000.sqlite'), mine, path.join(external(), 'database.auto-20200102-000000.sqlite')]) expect(fs.readFileSync(file, 'utf8')).toBe('ajeno')
  })

  it('las copias a mano no desplazan el historial diario: queda la última de cada día', async () => {
    const service = create({ keep: 3 })

    for (let day = 0; day < 3; day++) { await service.check(); clock = new Date(clock.getTime() + 25 * HOUR) }
    const daily = listBackups(backups()).map(copy => copy.file)

    clock = new Date(clock.getTime() - 24 * HOUR)
    for (let minute = 0; minute < 5; minute++) { service.copyNow(); await service.idle(); clock = new Date(clock.getTime() + 60_000) }
    const left = listBackups(backups())

    expect(left.filter(copy => copy.manual)).toHaveLength(1)
    expect(left.map(copy => copy.file)).toEqual(expect.arrayContaining(daily.slice(0, 2)))
  })

  it('un manifiesto ilegible no detiene las copias', async () => {
    fs.mkdirSync(backups(), { recursive: true })
    fs.writeFileSync(path.join(backups(), 'database.auto-20260101-000000.sqlite'), 'x')
    fs.writeFileSync(path.join(backups(), 'database.auto-20260101-000000.sqlite.json'), '{')
    const service = create()

    await service.check()
    expect(service.overview().copies).toBe(1)
  })

  it('una copia fechada en el futuro (reloj mal puesto) no impide las siguientes', async () => {
    const service = create({ keep: 1 })

    clock = new Date('2026-12-20T00:00:00Z'); await service.check()
    clock = new Date('2026-11-10T15:00:00Z'); await service.check()
    expect(service.overview()).toMatchObject({ latest: { createdAt: '2026-11-10T15:00:00.000Z' } })
  })

  it('al quitar la carpeta deja de copiar y conserva lo copiado', async () => {
    const service = create()

    await service.setFolder(usb(), 'dueno'); await service.idle()
    const folder = external()

    service.clearFolder('dueno')
    clock = new Date(clock.getTime() + 25 * HOUR)
    await service.check()
    expect(listBackups(folder)).toHaveLength(1)
    expect(service.overview()).toMatchObject({ alert: 'NO_EXTERNAL', copies: 2 })
  })

  it('si alguna imagen no se puede copiar lo dice, con la base ya copiada', async () => {
    if (process.getuid?.() === 0) return
    fs.writeFileSync(path.join(data(), 'privada.jpg'), 'x'); fs.chmodSync(path.join(data(), 'privada.jpg'), 0o000)
    const service = create()

    await service.setFolder(usb(), 'dueno'); await service.idle()
    expect(service.overview().state.external).toMatchObject({ lastAttempt: { error: 'IMAGES_INCOMPLETE' }, lastVerified: { file: expect.any(String) } })
  })

  describe('espacio, manifiestos y reloj', () => {
    const free = (bytes: number) => jest.spyOn(fs.promises, 'statfs').mockResolvedValue({ bavail: bytes, bsize: 1 } as never)

    it('sin espacio para base, WAL y margen no escribe nada, ni en el equipo ni fuera', async () => {
      const service = create()

      await service.setFolder(usb(), 'dueno'); await service.idle()
      const before = [fs.readdirSync(backups()), fs.readdirSync(external())]
      const size = fs.statSync(database()).size + fs.statSync(`${database()}-wal`).size
      const write = jest.spyOn(fs, 'createWriteStream')

      free(size + FREE_SPACE_MARGIN_BYTES - 1)
      clock = new Date(clock.getTime() + HOUR)
      service.copyNow(); await service.idle()
      expect(service.overview().state.lastAttempt?.error).toBe('NO_SPACE')
      expect([fs.readdirSync(backups()), fs.readdirSync(external())]).toEqual(before)
      free(size + FREE_SPACE_MARGIN_BYTES)
      service.copyNow(); await service.idle()
      expect(service.overview().state.lastAttempt?.error).toBeNull()
      // Fuera: queda una copia pendiente y ya no cabe.

      write.mockClear()
      free(FREE_SPACE_MARGIN_BYTES)
      const [copy] = listBackups(backups())
      const own = ownFolder(usb(), '99999999-0000-4000-8000-000000000000')

      fs.mkdirSync(own)
      await expect(copyBackupTo(own, backups(), copy, 7)).rejects.toMatchObject({ code: 'ENOSPC' })
      expect(fs.readdirSync(own)).toEqual([])
      expect(write).not.toHaveBeenCalled()
    })

    it('tras corregir un reloj adelantado conserva la recién hecha, el historial real y solo dos futuras', async () => {
      const service = create({ keep: 6 })
      const day = async (at: string, manual: boolean) => { clock = new Date(at); if (manual) { service.copyNow(); await service.idle() } else await service.check() }

      for (const date of ['07', '08', '09']) await day(`2026-11-${date}T12:00:00Z`, false)
      for (const date of ['20', '21', '22']) await day(`2027-11-${date}T12:00:00Z`, false)
      // Mismo día, más tarde: la manual adelantada ganaba y borraba la nueva.
      await day('2026-11-10T20:00:00Z', true)
      await day('2026-11-10T15:00:00Z', true)
      const left = listBackups(backups()).map(copy => copy.createdAt.slice(0, 13))

      expect(left).toEqual(['2027-11-22T12', '2027-11-21T12', '2026-11-10T15', '2026-11-09T12', '2026-11-08T12', '2026-11-07T12'])
      expect(service.overview()).toMatchObject({ latest: { createdAt: '2026-11-10T15:00:00.000Z' }, state: { lastAttempt: { error: null } } })
    })

    it('las copias futuras no gastan el cupo del historial real', async () => {
      const service = create({ keep: 3 })

      for (const at of ['2026-11-08', '2026-11-09', '2027-11-20', '2026-11-10']) { clock = new Date(`${at}T12:00:00Z`); await service.check() }
      expect(listBackups(backups()).map(copy => copy.createdAt.slice(0, 10))).toEqual(['2027-11-20', '2026-11-10', '2026-11-09', '2026-11-08'])
      clock = new Date('2026-11-11T12:00:00Z'); await service.check()
      expect(listBackups(backups()).map(copy => copy.createdAt.slice(0, 10))).toEqual(['2027-11-20', '2026-11-11', '2026-11-10', '2026-11-09'])
    })

    it('una manual hecha con el reloj media hora adelantado no borra la recién hecha', async () => {
      const service = create()

      clock = new Date('2026-11-10T15:30:00Z'); service.copyNow(); await service.idle()
      clock = new Date('2026-11-10T15:00:00Z'); service.copyNow(); await service.idle()
      expect(listBackups(backups()).map(copy => copy.createdAt)).toEqual(['2026-11-10T15:00:00.000Z'])
      expect(service.overview().state).toMatchObject({ lastAttempt: { error: null }, lastVerified: { createdAt: '2026-11-10T15:00:00.000Z' } })
    })

    it('no informa éxito si la copia no quedó en la carpeta', () => {
      fs.mkdirSync(backups())
      expect(() => { assertKept(backups(), 'database.auto-20261110-150000.sqlite') }).toThrow('no quedó')
    })

    it('si falla el manifiesto no queda un archivo huérfano', async () => {
      const service = create()
      const rename = fs.promises.rename

      jest.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => { if (String(to).endsWith('.json')) throw Object.assign(new Error('EIO'), { code: 'EIO' }); await rename(from, to) })
      service.copyNow(); await service.idle()
      expect(service.overview().state.lastAttempt?.error).toBe('UNKNOWN')
      expect(fs.readdirSync(backups())).toEqual([STATE_FILE])
    })

    it('un corte entre la copia y su manifiesto: la copia buena se recupera y la que no abre se conserva sin contar', async () => {
      const service = create()

      service.copyNow(); await service.idle()
      const [orphan] = listBackups(backups())
      const bad = path.join(backups(), 'database.auto-20260101-000000.sqlite')

      fs.rmSync(path.join(backups(), `${orphan.file}.json`)); fs.writeFileSync(bad, 'no es una base')
      expect(service.overview().copies).toBe(0)
      clock = new Date(clock.getTime() + 25 * HOUR)
      await service.check()
      const back = listBackups(backups()).find(copy => copy.file === orphan.file)

      expect(back).toMatchObject({ createdAt: orphan.createdAt, bytes: orphan.bytes, sha256: orphan.sha256, tables: orphan.tables })
      expect(service.overview().copies).toBe(2)
      expect(fs.readFileSync(bad, 'utf8')).toBe('no es una base')
    })

    it('un archivo truncado no cuenta como copia y se hace otra', async () => {
      const service = create()

      service.copyNow(); await service.idle()
      const [copy] = listBackups(backups())

      fs.truncateSync(path.join(backups(), copy.file), copy.bytes - 1)
      expect(service.overview()).toMatchObject({ copies: 0, latest: undefined })
      clock = new Date(clock.getTime() + HOUR); await service.check()
      expect(service.overview().copies).toBe(1)
    })

    it('una memoria FAT32 que no admite el tamaño lo dice y propone exFAT', () => {
      const code = backupErrorCode(Object.assign(new Error('EFBIG'), { code: 'EFBIG' }))

      expect(BACKUP_ERROR_MESSAGES[code]).toContain('exFAT')
    })
  })

  describe('ruta de la segunda carpeta', () => {
    const id = '12345678-0000-4000-8000-000000000000'
    const codeOf = async (value: string, platform?: NodeJS.Platform) => await prepareExternalFolder(value, data(), id, platform).then(() => 'OK', error => backupErrorCode(error))

    it('rechaza relativa, inexistente, archivo, no escribible y los datos de la aplicación (también por enlace o mayúsculas)', async () => {
      const inside = path.join(data(), 'dentro')
      const link = path.join(root, 'atajo')
      const locked = path.join(root, 'bloqueada')

      fs.mkdirSync(inside); fs.symlinkSync(inside, link); fs.mkdirSync(locked, { mode: 0o500 })
      expect(await codeOf('copias')).toBe('INVALID_PATH')
      expect(await codeOf('')).toBe('INVALID_PATH')
      expect(await codeOf(`${usb()}\u0000`)).toBe('INVALID_PATH')
      expect(await codeOf(path.join(root, 'no-existe'))).toBe('NOT_FOUND')
      expect(await codeOf(database())).toBe('NOT_A_FOLDER')
      expect(await codeOf(data())).toBe('INSIDE_DATA_FOLDER')
      expect(await codeOf(inside)).toBe('INSIDE_DATA_FOLDER')
      expect(await codeOf(link)).toBe('INSIDE_DATA_FOLDER')
      if (fs.existsSync(data().toUpperCase())) expect(await codeOf(data().toUpperCase())).toBe('INSIDE_DATA_FOLDER')
      if (process.getuid?.() !== 0) expect(await codeOf(locked)).toBe('NOT_WRITABLE')
      expect(await codeOf(usb())).toBe('OK')
    })

    it('en Windows no acepta rutas de dispositivo ni sin unidad', async () => {
      for (const value of ['\\\\?\\C:\\x', '\\\\.\\PhysicalDrive0', '\\copias', 'C:copias']) expect(await codeOf(value, 'win32')).toBe('INVALID_PATH')
      expect(await codeOf('E:\\copias', 'win32')).toBe('NOT_FOUND')
    })

    it('no sigue un enlace puesto en lugar de su subcarpeta y avisa si está en el mismo disco', async () => {
      const victim = path.join(root, 'victima')

      expect(await prepareExternalFolder(usb(), data(), id)).toMatchObject({ sameDisk: true })
      fs.mkdirSync(victim); fs.rmSync(ownFolder(usb(), id), { recursive: true }); fs.symlinkSync(victim, ownFolder(usb(), id))
      expect(await codeOf(usb())).toBe('UNAVAILABLE')
      expect(fs.readdirSync(victim)).toEqual([])
    })
  })

  describe('estado', () => {
    it('se reemplaza entero: un corte a mitad deja el anterior', () => {
      const store = new FileBackupStateStore(backups())

      store.update(state => ({ ...state, lastAttempt: { at: clock.toISOString(), error: 'NO_SPACE' } }))
      fs.writeFileSync(path.join(backups(), `${STATE_FILE}.tmp`), '{"version":')
      expect(new FileBackupStateStore(backups()).read()).toEqual(store.read())
    })

    it('ordena los avisos por gravedad y respeta las 48 horas', () => {
      const at = (hours: number) => new Date(clock.getTime() - hours * HOUR).toISOString()
      const copy = (hours: number) => ({ file: 'f', createdAt: at(hours), bytes: 1 })
      const state: BackupState = { version: 1, installationId: 'x', createdAt: at(1), lastAttempt: null, lastVerified: null, external: null }
      const folder = { path: '/x', configuredAt: at(100), configuredBy: 'd', sameDisk: false, lastAttempt: { at: at(1), error: null }, lastVerified: copy(1) }

      expect(backupAlert(state, undefined, clock)).toBe('NO_EXTERNAL')
      expect(backupAlert({ ...state, createdAt: at(49) }, undefined, clock)).toBe('STALE')
      expect(backupAlert(state, copy(47), clock)).toBe('NO_EXTERNAL')
      expect(backupAlert({ ...state, lastAttempt: { at: at(1), error: 'NO_SPACE' } }, copy(1), clock, true)).toBe('LOW_SPACE')
      expect(backupAlert({ ...state, external: folder }, copy(49), clock)).toBe('STALE')
      expect(backupAlert({ ...state, external: folder }, copy(1), clock)).toBe('NONE')
      expect(backupAlert({ ...state, external: { ...folder, sameDisk: true } }, copy(1), clock)).toBe('SAME_DISK')
      expect(backupAlert({ ...state, external: { ...folder, lastVerified: copy(49) } }, copy(1), clock)).toBe('EXTERNAL_FAILED')
      expect(backupAlert({ ...state, external: { ...folder, lastAttempt: { at: at(1), error: 'UNAVAILABLE' } }, lastAttempt: { at: at(1), error: 'NO_SPACE' } }, copy(1), clock)).toBe('FAILED')
    })
  })
})
