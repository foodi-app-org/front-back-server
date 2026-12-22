/** @jest-environment node */
import { PubSub } from 'graphql-subscriptions'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import type { ReportJob, ReportTable } from '../domain/types'

/**
 * Concurrencia y cancelación de trabajos de reporte sobre SQLite real: un trabajo se reclama
 * una sola vez, las transiciones condicionadas no pisan una cancelación y la capacidad de
 * ejecución es compartida entre la ruta inmediata y el trabajador en segundo plano.
 */
const STORE = 'store-report-concurrency-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-report-concurrency' })

jest.setTimeout(180_000)

type Repo = import('../infrastructure/repositories/sequelize-report-job.repository').SequelizeReportJobRepository

describe('trabajos de reporte — concurrencia y cancelación (SQLite)', () => {
  const load = () => ({
    ...(require('../infrastructure/repositories/sequelize-report-job.repository') as typeof import('../infrastructure/repositories/sequelize-report-job.repository')),
    ...(require('../application/report-job.processor') as typeof import('../application/report-job.processor')),
    ...(require('../application/report-queue.service') as typeof import('../application/report-queue.service')),
    ...(require('../application/report-notification.service') as typeof import('../application/report-notification.service')),
    ...(require('../infrastructure/data/report-data.service') as typeof import('../infrastructure/data/report-data.service'))
  })
  let repo: Repo
  const table: ReportTable = {
    reportId: 'sales.summary', name: 'Resumen', columns: [{ key: 'a', label: 'A', type: 'currency' }], rows: [{ a: 10.5 }]
  }
  const newJob = () => repo.create({
    idStore: STORE, idUser: 'u1', reportIds: ['sales.summary'], filters: null, format: 'XLSX',
    startDate: '2026-01-01', endDate: '2026-01-31', timezone: 'America/Bogota', status: 'PENDING', expiresAt: null
  })
  const fakeStorage = () => {
    const files = new Set<string>()

    return {
      files,
      write: jest.fn(async (name: string) => { files.add(name)

 return { fileName: name, size: 1 } }),
      remove: jest.fn(async (name: string) => { files.delete(name) }),
      exists: (name: string) => files.has(name)
    }
  }

  beforeAll(async () => {
    await sandbox.setup()
    repo = new (load().SequelizeReportJobRepository)(sandbox.db.tenant)
  })
  afterAll(() => sandbox.teardown())
  afterEach(() => jest.restoreAllMocks())

  it('reclama un trabajo pendiente una sola vez aunque lo pidan en paralelo', async () => {
    const job = await newJob()
    const claims = await Promise.all(Array.from({ length: 6 }, () => repo.claimNextPending(job.id)))

    expect(claims.filter(Boolean)).toHaveLength(1)
    expect((await repo.findById(job.id))?.status).toBe('PROCESSING')
  })

  it('una actualización condicionada no sobrescribe un estado que cambió', async () => {
    const job = await newJob()

    await repo.claimNextPending(job.id)
    await repo.update(job.id, { status: 'CANCELLED', finishedAt: new Date() }, 'PROCESSING')
    const late = await repo.update(job.id, { progress: 50, stage: 'Procesando' }, 'PROCESSING')

    expect(late).toBeNull()
    const saved = await repo.findById(job.id)

    expect(saved).toMatchObject({ status: 'CANCELLED' })
    expect(saved?.progress).not.toBe(50)
  })

  it('cancelar durante la consulta detiene el trabajo sin escribir archivo ni notificar éxito', async () => {
    const { ReportJobProcessor, ReportNotificationService, ReportDataService } = load()
    const job = await newJob()
    const claimed = (await repo.claimNextPending(job.id))!

    jest.spyOn(ReportDataService.prototype, 'buildSelection').mockImplementation(async function * () {
      await repo.update(job.id, { status: 'CANCELLED', finishedAt: new Date() }, 'PROCESSING')
      yield table
    })
    const notifier = new ReportNotificationService(new PubSub())
    const publish = jest.spyOn(notifier, 'publish')
    const storage = fakeStorage()
    const result = await new ReportJobProcessor(repo, notifier, undefined, storage as never).process(claimed)

    expect(result.status).toBe('CANCELLED')
    expect(storage.write).not.toHaveBeenCalled()
    expect(publish.mock.calls.map(call => call[0])).not.toContain('report:completed')
  })

  it('cancelar mientras se guarda el archivo lo elimina y conserva la cancelación', async () => {
    const { ReportJobProcessor, ReportNotificationService, ReportDataService } = load()
    const job = await newJob()
    const claimed = (await repo.claimNextPending(job.id))!

    jest.spyOn(ReportDataService.prototype, 'buildSelection').mockImplementation(async function * () { yield table })
    const storage = fakeStorage()

    storage.write.mockImplementation(async (name: string) => {
      storage.files.add(name)
      await repo.update(job.id, { status: 'CANCELLED', finishedAt: new Date() }, 'PROCESSING')

      return { fileName: name, size: 1 }
    })
    const result = await new ReportJobProcessor(repo, new ReportNotificationService(new PubSub()), undefined, storage as never).process(claimed)

    expect(result.status).toBe('CANCELLED')
    expect(storage.files.size).toBe(0)
    expect(result.fileName ?? null).toBeNull()
  })

  it('un fallo marca FAILED y limpia el archivo parcial', async () => {
    const { ReportJobProcessor, ReportNotificationService, ReportDataService } = load()
    const job = await newJob()
    const claimed = (await repo.claimNextPending(job.id))!

    jest.spyOn(ReportDataService.prototype, 'buildSelection').mockImplementation(async function * () { yield table })
    const storage = fakeStorage()
    const notifier = new ReportNotificationService(new PubSub())
    // Falla al registrar COMPLETED, después de escribir: el archivo se borra y el trabajo queda FAILED.
    const realUpdate = repo.update.bind(repo)

    jest.spyOn(repo, 'update').mockImplementation(async (id, patch, expected) => {
      if (patch.status === 'COMPLETED') throw new Error('disco lleno')

      return realUpdate(id, patch, expected)
    })
    const result = await new ReportJobProcessor(repo, notifier, undefined, storage as never).process(claimed)

    expect(storage.write).toHaveBeenCalledTimes(1)
    expect(storage.remove).toHaveBeenCalledTimes(1)
    expect(storage.files.size).toBe(0)
    expect(result).toMatchObject({ status: 'FAILED', errorMessage: 'disco lleno' })
    expect((await repo.findById(job.id))?.status).toBe('FAILED')
  })

  it('el reclamo condicionado no toma un trabajo que cambió de estado tras leerlo', async () => {
    const { models } = await import('../../../shared/infrastructure/db')
    const job = await newJob()
    const scoped = models.ReportJob.schema(sandbox.db.tenant)
    const stale = await scoped.findOne({ where: { id: job.id } })

    // Lectura vieja: la fila figura PENDING, pero ya fue cancelada antes del UPDATE.
    await repo.update(job.id, { status: 'CANCELLED', finishedAt: new Date() }, 'PENDING')
    jest.spyOn(scoped, 'findOne').mockResolvedValue(stale)
    jest.spyOn(models.ReportJob, 'schema').mockReturnValue(scoped)

    expect(await repo.claimNextPending(job.id)).toBeNull()
    jest.restoreAllMocks()
    expect((await repo.findById(job.id))?.status).toBe('CANCELLED')
  })

  it('la actualización condicionada no pisa un estado que cambió tras leerlo', async () => {
    const { models } = await import('../../../shared/infrastructure/db')
    const job = await newJob()

    await repo.claimNextPending(job.id)
    const scoped = models.ReportJob.schema(sandbox.db.tenant)
    const stale = await scoped.findByPk(job.id)

    await repo.update(job.id, { status: 'CANCELLED', finishedAt: new Date() }, 'PROCESSING')
    jest.spyOn(scoped, 'findByPk').mockResolvedValue(stale)
    jest.spyOn(models.ReportJob, 'schema').mockReturnValue(scoped)

    expect(await repo.update(job.id, { status: 'COMPLETED', progress: 100 }, 'PROCESSING')).toBeNull()
    jest.restoreAllMocks()
    expect(await repo.findById(job.id)).toMatchObject({ status: 'CANCELLED' })
  })

  it('la ruta inmediata antes de iniciar la cola no reclama ni falla: el trabajo queda PENDING', async () => {
    const { ReportQueueService } = load()

    type Queue = import('../application/report-queue.service').ReportQueueService
    const queue = new (ReportQueueService as unknown as new (concurrency: number) => Queue)(2)
    const job = await newJob()

    expect(await queue.processNow(sandbox.db.tenant, job)).toMatchObject({ id: job.id, status: 'PENDING' })
    expect((await repo.findById(job.id))?.status).toBe('PENDING')
    expect((queue as unknown as { running: number }).running).toBe(0)
    // El trabajador lo toma al arrancar.
    expect(await repo.claimNextPending(job.id)).toMatchObject({ id: job.id, status: 'PROCESSING' })
  })

  it('la ruta inmediata respeta la capacidad compartida y deja pendiente el excedente', async () => {
    const { ReportQueueService, ReportJobProcessor } = load()
    const queue = ReportQueueService.getInstance()

    queue.start(new PubSub())
    queue.stop()
    const capacity = (queue as unknown as { concurrency: number }).concurrency
    const releases: Array<() => void> = []
    const process = jest.spyOn(ReportJobProcessor.prototype, 'process').mockImplementation(
      (job: ReportJob) => new Promise<ReportJob>(resolve => releases.push(() => resolve({ ...job, status: 'COMPLETED' })))
    )
    const jobs = await Promise.all(Array.from({ length: capacity + 1 }, () => newJob()))
    const pending = jobs.map(job => queue.processNow(sandbox.db.tenant, job))

    // Espera a que los reclamos lleguen al procesador.
    for (let i = 0; i < 50 && process.mock.calls.length < capacity; i++) await new Promise(r => setTimeout(r, 20))

    expect(process).toHaveBeenCalledTimes(capacity)
    const overflow = await pending[capacity]

    expect(overflow.status).toBe('PENDING')
    releases.forEach(release => release())
    const done = await Promise.all(pending.slice(0, capacity))

    expect(done.every(job => job.status === 'COMPLETED')).toBe(true)
    expect((queue as unknown as { running: number }).running).toBe(0)
  })
})
