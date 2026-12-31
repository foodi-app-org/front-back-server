/** @jest-environment node */
import * as XLSX from 'xlsx'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = 'store-simp'
const OTHER = 'store-simp-b'
const OTHER_OWNER = 'owner-simp-b'
const actor = { id: 'owner-simp', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(300_000)

const FULL = { suppliers: ['read', 'create', 'update', 'delete'] }
const imports = () => require('../interfaces/graphql/resolvers/supplier-imports.resolver').supplierImportsResolvers
const parties = () => require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
const runner = () => require('../infrastructure/processing/supplier-import-runner') as typeof import('../infrastructure/processing/supplier-import-runner')
const context = (permissions: Record<string, string[]> = FULL, store = STORE) => ({
  restaurant: store, User: { id: actor.id, restaurant: { idStore: store } }, pubsub: { publish: jest.fn(async () => undefined) }, access: { idStore: store, isOwner: true, permissions }
})

type Row = Record<string, unknown> & { id: string, rowNumber: number, state: string, kind: string, error: string | null }
type Cells = Record<string, unknown> & { rowNumber: number }

/** NIT de empresa válido y distinto por índice. */
const nit = (index: number) => String(901000000 + index)
const fresh = (rowNumber: number, index: number, more: Record<string, unknown> = {}): Cells => ({ rowNumber, docType: 'NIT', docNumber: nit(index), name: `Proveedor ${index}`, vatResponsible: 'Sí', ...more })

describe('Importación masiva de proveedores — integración', () => {
  const mutate = (name: string, args: Record<string, unknown>, ctx = context()) => imports().Mutation[name](null, args, ctx)
  const query = (name: string, args: Record<string, unknown>, ctx = context()) => imports().Query[name](null, args, ctx)
  const rowsOf = async (jobId: string): Promise<Record<number, Row>> => Object.fromEntries(((await query('supplierImportRows', { jobId, limit: 200 })).items as Row[]).map(row => [row.rowNumber, row]))
  const states = async (jobId: string) => Object.fromEntries(Object.values(await rowsOf(jobId)).map(row => [row.rowNumber, row.state]))
  const jobOf = async (jobId: string) => (await query('supplierImport', { id: jobId })).job
  const processor = (options: Record<string, unknown> = {}) => runner().createSupplierImportProcessor(STORE, options)
  const supplier = async (document: string, status = 'ACTIVE') => (await parties().Query.thirdParties(null, { search: document, status }, context())).items[0] ?? null
  const count = async () => { const page = await parties().Query.thirdParties(null, { limit: 1 }, context())

 return page.activeTotal + page.archivedTotal }
  const raw = (name: string) => sandbox.db.models[name].schema(sandbox.db.tenant)
  let sequence = 0
  const draft = async (rows: Cells[]): Promise<string> => {
    sequence += 1
    const { job } = await mutate('createSupplierImport', { idempotencyKey: `simp-key-${String(sequence).padStart(4, '0')}`, fileName: `lote-${sequence}.xlsx` })

    expect(await mutate('appendSupplierImportRows', { jobId: job.id, rows })).toMatchObject({ success: true })
    expect(await mutate('validateSupplierImport', { jobId: job.id })).toMatchObject({ success: true, job: { status: 'PENDING' } })

    return job.id
  }
  const confirm = async (jobId: string, onlyValid = false) => { expect(await mutate('confirmSupplierImport', { jobId, onlyValid })).toMatchObject({ success: true, job: { status: 'QUEUED' } }) }

  beforeAll(async () => {
    await sandbox.setup()
    const create = (input: Record<string, unknown>, profile: unknown = null) => parties().Mutation.createThirdParty(null, { input: { kind: 'JURIDICA', docType: 'NIT', isSupplier: true, isCustomer: false, ...input }, profile }, context())

    await create({ docNumber: '800197268', name: 'Andina S.A.S.', tradeName: 'Andina', email: 'viejo@andina.com', phone: '3001112233', paymentTermDays: 30, notes: 'Paga los viernes' }, { vatResponsible: true })
    const archived = await create({ docNumber: '900373115', name: 'Archivada S.A.S.' })

    await parties().Mutation.archiveThirdParty(null, { id: archived.thirdParty.id }, context())
    await create({ docNumber: '72345678', docType: 'CC', kind: 'NATURAL', name: 'Pedro Cliente', isSupplier: false, isCustomer: true })
    await sandbox.db.models.User.schema('public').create({ id: OTHER_OWNER, email: `${OTHER_OWNER}@test.local`, name: OTHER_OWNER })
    await sandbox.db.models.Store.schema('public').create({ idStore: OTHER, id: OTHER_OWNER, storeName: 'Otra', deliveryTimeMinutes: 30, emailStore: 'otra-simp@test.local', storePhone: '3000000002' })
    await (await sandbox.db.umzug.createUmzugMigrator(require('@shared/utils/tenant.utils').getTenantName(OTHER))).up()
  })
  afterAll(async () => { await sandbox.teardown() })

  it('flujo completo: crea, actualiza sin borrar, restaura, convierte cliente y omite; el borrador no toca el directorio', async () => {
    const before = await count()
    const jobId = await draft([
      fresh(2, 1, { docNumber: '901.000.001-6', tradeName: 'Uno', municipality: 'Barranquilla', department: 'Atlántico', paymentTermDays: '45', simpleRegime: 'Sí' }),
      { rowNumber: 3, docType: 'NIT', docNumber: '800197268-4', phone: '3009998877' },
      { rowNumber: 4, docType: 'NIT', docNumber: '900373115', email: 'nuevo@archivada.com' },
      { rowNumber: 5, docType: 'CC', docNumber: '72345678', name: 'Pedro Cliente' },
      fresh(6, 2),
      fresh(7, 2, { name: 'Repetido' })
    ])

    expect(await states(jobId)).toEqual({ 2: 'READY', 3: 'SKIPPED', 4: 'NEEDS_DECISION', 5: 'NEEDS_DECISION', 6: 'NEEDS_DECISION', 7: 'NEEDS_DECISION' })
    expect((await jobOf(jobId)).summary).toMatchObject({ totalRows: 6, newRows: 1, existingRows: 1, archivedRows: 1, customerRows: 1, duplicateRows: 2, decisionRows: 4, toCreate: 1, toUpdate: 0 })
    expect(await mutate('confirmSupplierImport', { jobId })).toMatchObject({ success: false, code: 'SUPPLIER_IMPORT_HAS_PENDING' })

    const rows = await rowsOf(jobId)
    const patched = await mutate('updateSupplierImportRows', { jobId, patches: [3, 4, 5].map(number => ({ id: rows[number].id, action: 'UPDATE' })).concat({ id: rows[7].id, action: 'SKIP' }) })

    expect(patched).toMatchObject({ success: true, job: { summary: { toCreate: 2, toUpdate: 3, decisionRows: 0, skippedRows: 1 } } })
    // Omitir una repetida libera a la otra sin tocarla.
    expect((await rowsOf(jobId))[6]).toMatchObject({ kind: 'NEW', state: 'READY' })
    expect(await count()).toBe(before)

    await confirm(jobId)
    // Confirmar dos veces no encola dos veces; un borrador confirmado ya no se edita.
    expect(await mutate('confirmSupplierImport', { jobId })).toMatchObject({ success: true, job: { status: 'QUEUED' } })
    expect(await mutate('updateSupplierImportRows', { jobId, patches: [{ id: rows[2].id, action: 'SKIP' }] })).toMatchObject({ success: false, code: 'SUPPLIER_IMPORT_NOT_EDITABLE' })

    expect(await processor().run(jobId)).toMatchObject({ status: 'COMPLETED', processedRows: 5, failedRows: 0 })
    expect((await jobOf(jobId)).report).toMatchObject({ created: 2, updated: 3, restored: 1, skipped: 1, failed: 0 })
    expect(await count()).toBe(before + 2)
    expect(await supplier('901000001')).toMatchObject({
      docNumber: '901000001', dv: '6', kind: 'JURIDICA', tradeName: 'Uno', municipalityCode: '08001', paymentTermDays: 45, isSupplier: true, isCustomer: false, currentProfile: { vatResponsible: true, simpleRegime: true }
    })
    // Una celda vacía no borra nada y las responsabilidades tributarias no cambian.
    expect(await supplier('800197268')).toMatchObject({ phone: '3009998877', email: 'viejo@andina.com', tradeName: 'Andina', notes: 'Paga los viernes', paymentTermDays: 30, currentProfile: { vatResponsible: true } })
    expect(await supplier('900373115')).toMatchObject({ status: 'ACTIVE', email: 'nuevo@archivada.com' })
    expect(await supplier('72345678')).toMatchObject({ isSupplier: true, isCustomer: true })
    expect(await supplier('901000002')).toMatchObject({ name: 'Proveedor 2' })
  })

  it('una caída a mitad se retoma sin duplicar, incluso si el proveedor se creó y la fila no alcanzó a marcarse', async () => {
    const before = await count()
    const jobId = await draft([10, 11, 12, 13].map((index, at) => fresh(at + 2, index)))

    await confirm(jobId)
    expect(await processor({ crashBefore: (done: number) => done >= 2 }).run(jobId)).toMatchObject({ status: 'PROCESSING' })
    expect(await states(jobId)).toEqual({ 2: 'DONE', 3: 'DONE', 4: 'READY', 5: 'READY' })
    // Latido reciente: otro procesador no lo toma. Vencido, sí.
    expect(await processor().run(jobId)).toBeNull()
    await raw('SupplierImportRow').update({ state: 'READY' }, { where: { jobId, rowNumber: 3 } })
    expect(await processor({ leaseMs: 0 }).run(jobId)).toMatchObject({ status: 'COMPLETED', processedRows: 4, failedRows: 0 })
    expect(await count()).toBe(before + 4)
    expect(await processor({ leaseMs: 0 }).run(jobId)).toBeNull()
  })

  it('fila que falla: el resto se guarda, el CSV trae el motivo y el reintento completa solo lo pendiente', async () => {
    const jobId = await draft([fresh(2, 20), fresh(3, 21, { name: '=Fórmula()' }), fresh(4, 22)])

    await confirm(jobId)
    // Entre confirmar y procesar alguien registra ese NIT a mano.
    const manual = await parties().Mutation.createThirdParty(null, { input: { kind: 'JURIDICA', docType: 'NIT', docNumber: nit(21), name: 'Se adelantó', isSupplier: true, isCustomer: false } }, context())

    expect(await processor().run(jobId)).toMatchObject({ status: 'COMPLETED_WITH_ERRORS', processedRows: 3, failedRows: 1 })
    expect((await rowsOf(jobId))[3]).toMatchObject({ state: 'FAILED', error: 'Ya existe un tercero con ese tipo y número de documento' })
    const csv = Buffer.from((await query('supplierImportFailedRows', { jobId })).contentBase64, 'base64').toString('utf8')

    expect(csv).toContain('\'=Fórmula()')
    expect(csv).toContain('Ya existe un tercero')

    // Sigue ocupado: el alta no se convierte en actualización del proveedor de otra persona.
    expect(await mutate('retrySupplierImport', { jobId })).toMatchObject({ success: false, code: 'SUPPLIER_IMPORT_NOTHING_TO_RETRY' })
    expect(await jobOf(jobId)).toMatchObject({ status: 'COMPLETED_WITH_ERRORS', failedRows: 1 })
    expect(await supplier(nit(21))).toMatchObject({ name: 'Se adelantó' })

    await require('@modules/third_parties/infrastructure/db/sequelize/models/sequelize-third-party.model').SequelizeThirdPartyModel.schema(sandbox.db.tenant).update({ docNumber: '999999' }, { where: { id: manual.thirdParty.id } })
    expect(await mutate('retrySupplierImport', { jobId })).toMatchObject({ success: true, job: { status: 'QUEUED' } })
    expect(await processor().run(jobId)).toMatchObject({ status: 'COMPLETED', processedRows: 3, failedRows: 0 })
    expect(await supplier(nit(21))).toMatchObject({ name: '=Fórmula()' })
  })

  it('un error inesperado a mitad deja el trabajo reintentable aunque ninguna fila haya fallado', async () => {
    const jobId = await draft([fresh(2, 25), fresh(3, 26)])

    await confirm(jobId)
    let turns = 0

    expect(await processor({ log: () => undefined, pause: async () => { if (++turns === 1) throw new Error('disco lleno') } }).run(jobId)).toMatchObject({ status: 'FAILED', error: expect.stringContaining('error inesperado') })
    expect(await states(jobId)).toEqual({ 2: 'DONE', 3: 'READY' })
    expect(await mutate('retrySupplierImport', { jobId })).toMatchObject({ success: true, job: { status: 'QUEUED' } })
    expect(await processor().run(jobId)).toMatchObject({ status: 'COMPLETED', processedRows: 2 })
  })

  it('cancelar a mitad detiene lo que falta y conserva lo guardado', async () => {
    const jobId = await draft([30, 31, 32, 33].map((index, at) => fresh(at + 2, index)))

    await confirm(jobId)
    let turns = 0
    const cancelling = processor({ pause: async () => { if (++turns === 2) expect(await mutate('cancelSupplierImport', { jobId })).toMatchObject({ success: true }) } })

    expect(await cancelling.run(jobId)).toMatchObject({ status: 'CANCELLED', processedRows: 2 })
    expect(await states(jobId)).toEqual({ 2: 'DONE', 3: 'DONE', 4: 'SKIPPED', 5: 'SKIPPED' })
    expect((await jobOf(jobId)).report).toMatchObject({ created: 2, skipped: 2 })
    expect(await mutate('cancelSupplierImport', { jobId })).toMatchObject({ success: false, code: 'SUPPLIER_IMPORT_NOT_CANCELLABLE' })
    expect(await mutate('retrySupplierImport', { jobId })).toMatchObject({ success: false, code: 'SUPPLIER_IMPORT_NOT_RETRYABLE' })
  })

  it('la cola toma el trabajo sola y retoma al arrancar lo que quedó pendiente; el avance se publica por comercio', async () => {
    const waiting = await draft([fresh(2, 40), fresh(3, 41)])

    await confirm(waiting)
    // Sin procesador iniciado no pasa nada en segundo plano.
    expect((await jobOf(waiting)).status).toBe('QUEUED')
    const finished = async (jobId: string) => { for (let turn = 0; turn < 200; turn += 1) { if ((await jobOf(jobId)).status === 'COMPLETED') return true; await new Promise(resolve => setTimeout(resolve, 50)) }

 return false }
    const publish = jest.fn(async (_topic: string, _payload: unknown) => undefined)
    const { eventBus } = require('@shared/infrastructure/event-bus')

    eventBus.subscribe(runner().supplierImportProgressSubscriber({ publish } as never))
    const stop = runner().startSupplierImportProcessor()

    try {
      expect(await finished(waiting)).toBe(true)
      const live = await draft([fresh(2, 42)])

      await mutate('confirmSupplierImport', { jobId: live })
      expect(await finished(live)).toBe(true)
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(publish).toHaveBeenCalledWith(`supplier-import.progress:${STORE}`, { storeId: STORE, jobId: live, status: 'COMPLETED', totalRows: 1, processedRows: 1, failedRows: 0 })
    } finally { stop() }
  })

  it('correcciones: celda, municipio repetido en bloque, IVA en bloque y solo las válidas', async () => {
    const jobId = await draft([
      fresh(2, 50, { municipality: 'Armenia', vatResponsible: null }), fresh(3, 51, { municipality: 'armenia' }), fresh(4, 52, { email: 'mal', phone: 'x' }), fresh(5, 53, { municipality: 'Macondo' })
    ])

    expect((await jobOf(jobId)).summary).toMatchObject({ errorRows: 1, decisionRows: 3, vatPendingRows: 1, unresolvedMunicipalities: [{ name: 'Armenia', rows: 2 }, { name: 'Macondo', rows: 1 }] })
    await mutate('bulkUpdateSupplierImportRows', { jobId, filter: { municipality: 'Armenia' }, change: { municipalityCode: '63001' } })
    await mutate('bulkUpdateSupplierImportRows', { jobId, filter: { vatPending: true }, change: { cells: [{ field: 'vatResponsible', value: 'Sí' }] } })
    const rows = await rowsOf(jobId)

    expect([rows[2], rows[3]]).toEqual([expect.objectContaining({ state: 'READY', municipalityLabel: 'Armenia, Quindio' }), expect.objectContaining({ state: 'READY' })])
    expect(rows[4].issues).toHaveLength(2)
    expect(await mutate('updateSupplierImportRows', { jobId, patches: [{ id: rows[4].id, cells: [{ field: 'inventado', value: 'x' }] }] })).toMatchObject({ success: false, code: 'SUPPLIER_IMPORT_PATCH_INVALID' })
    const fixed = await mutate('updateSupplierImportRows', { jobId, patches: [{ id: rows[4].id, cells: [{ field: 'email', value: 'bien@x.co' }, { field: 'phone', value: '' }] }] })

    expect(fixed).toMatchObject({ job: { summary: { errorRows: 0, decisionRows: 1, vatPendingRows: 0, toCreate: 3 } } })
    expect((await query('supplierImportRows', { jobId, filter: { search: 'proveedor 52' } })).total).toBe(1)
    expect((await query('supplierImportRows', { jobId, filter: { search: '901.000.053' } })).total).toBe(1)
    await confirm(jobId, true)
    expect(await processor().run(jobId)).toMatchObject({ status: 'COMPLETED', processedRows: 3 })
    expect((await rowsOf(jobId))[5]).toMatchObject({ state: 'SKIPPED', error: 'Omitida al confirmar: faltaba una decisión.' })
    expect(await supplier('901000050')).toMatchObject({ municipalityCode: '63001', currentProfile: { vatResponsible: true } })
  })

  it('subida: repetir un lote no duplica filas, la misma clave devuelve el mismo borrador y hay tope de filas', async () => {
    const input = { idempotencyKey: 'simp-misma-clave', fileName: 'a.csv' }
    const [first, second] = await Promise.all([mutate('createSupplierImport', input), mutate('createSupplierImport', input)])

    expect(first.job.id).toBe(second.job.id)
    const jobId = first.job.id

    await mutate('appendSupplierImportRows', { jobId, rows: [fresh(2, 60), fresh(3, 61)] })
    expect(await mutate('appendSupplierImportRows', { jobId, rows: [fresh(2, 60), fresh(3, 61)] })).toMatchObject({ job: { totalRows: 2 } })
    expect(await mutate('appendSupplierImportRows', { jobId, rows: Array.from({ length: 501 }, (_, at) => fresh(at + 2, at)) })).toMatchObject({ success: false, code: 'SUPPLIER_IMPORT_TOO_MANY_ROWS' })
    for (let batch = 0; batch < 10; batch += 1) expect(await mutate('appendSupplierImportRows', { jobId, rows: Array.from({ length: 500 }, (_, at) => fresh(batch * 500 + at + 2, 1000 + batch * 500 + at)) })).toMatchObject({ success: true })
    expect(await mutate('appendSupplierImportRows', { jobId, rows: [fresh(9000, 90000)] })).toMatchObject({ success: false, code: 'SUPPLIER_IMPORT_TOO_MANY_ROWS' })
    const started = Date.now()

    expect(await mutate('validateSupplierImport', { jobId })).toMatchObject({ job: { totalRows: 5000, summary: { toCreate: 5000 } } })
    console.info(`validar 5.000 filas: ${Date.now() - started} ms`)
    const rows = await rowsOf(jobId)
    const edit = Date.now()

    await mutate('updateSupplierImportRows', { jobId, patches: [{ id: rows[2].id, action: 'SKIP' }] })
    console.info(`editar 1 de 5.000: ${Date.now() - edit} ms`)
    expect(await mutate('discardSupplierImport', { jobId })).toMatchObject({ job: { status: 'CANCELLED' } })
    expect((await query('supplierImportRows', { jobId })).total).toBe(0)
  })

  it('lo que cambia entre confirmar y procesar: archivado no se toca ni se restaura; confirmar revalida', async () => {
    const jobId = await draft([{ rowNumber: 2, docType: 'NIT', docNumber: nit(10), phone: '3150000000' }])

    await mutate('updateSupplierImportRows', { jobId, patches: [{ id: (await rowsOf(jobId))[2].id, action: 'UPDATE' }] })
    await confirm(jobId)
    const { id } = await supplier(nit(10))

    await parties().Mutation.archiveThirdParty(null, { id }, context())
    expect(await processor().run(jobId)).toMatchObject({ status: 'COMPLETED_WITH_ERRORS', failedRows: 1 })
    expect(await supplier(nit(10), 'ARCHIVED')).toMatchObject({ phone: null })
    expect(await mutate('retrySupplierImport', { jobId })).toMatchObject({ success: false, code: 'SUPPLIER_IMPORT_NOTHING_TO_RETRY' })
    expect(await mutate('retrySupplierImport', { jobId })).toMatchObject({ success: false, code: 'SUPPLIER_IMPORT_NOTHING_TO_RETRY' })
    expect(await supplier(nit(10))).toBeNull()
    await parties().Mutation.restoreThirdParty(null, { id }, context())
    expect(await mutate('retrySupplierImport', { jobId })).toMatchObject({ success: true, job: { status: 'QUEUED', processedRows: 0, failedRows: 0 } })
    expect(await processor().run(jobId)).toMatchObject({ status: 'COMPLETED' })
    expect(await supplier(nit(10))).toMatchObject({ phone: '3150000000' })

    const late = await draft([fresh(2, 80), fresh(3, 81)])

    await parties().Mutation.createThirdParty(null, { input: { kind: 'JURIDICA', docType: 'NIT', docNumber: nit(80), name: 'Antes de confirmar', isSupplier: true, isCustomer: false } }, context())
    expect(await mutate('confirmSupplierImport', { jobId: late })).toMatchObject({ job: { summary: { toCreate: 1, existingRows: 1 } } })
  })

  it('un reintento interrumpido por una caída no vuelve a ser borrador: conserva lo guardado y se puede reintentar', async () => {
    const jobId = await draft([fresh(2, 90), fresh(3, 91)])

    await confirm(jobId)
    let turns = 0

    await processor({ log: () => undefined, pause: async () => { if (++turns === 1) throw new Error('disco lleno') } }).run(jobId)
    await raw('SupplierImportJob').update({ status: 'VALIDATING', updatedAt: new Date(0) }, { where: { id: jobId }, silent: true })
    for (const name of ['validateSupplierImport', 'discardSupplierImport']) expect(await mutate(name, { jobId })).toMatchObject({ success: false, code: 'SUPPLIER_IMPORT_NOT_EDITABLE' })
    const { SequelizeSupplierImportRepository } = require('../infrastructure/repositories/sequelize-supplier-import.repository')

    // Sin reiniciar el servidor, el reintento interrumpido también se puede retomar una vez vencido.
    await raw('SupplierImportJob').update({ status: 'VALIDATING', updatedAt: new Date() }, { where: { id: jobId }, silent: true })
    expect(await mutate('retrySupplierImport', { jobId })).toMatchObject({ success: false, code: 'SUPPLIER_IMPORT_BUSY' })
    await new SequelizeSupplierImportRepository(STORE).pendingJobs()
    expect(await jobOf(jobId)).toMatchObject({ status: 'FAILED', processedRows: 2, failedRows: 1 })
    expect(await mutate('retrySupplierImport', { jobId })).toMatchObject({ success: true, job: { status: 'QUEUED', processedRows: 1 } })
    expect(await processor().run(jobId)).toMatchObject({ status: 'COMPLETED', processedRows: 2, report: { created: 2 } })
  })

  it('una validación abandonada no bloquea volver a cargar el archivo, y un reintento vencido se retoma sin reiniciar', async () => {
    const jobId = await draft([fresh(2, 97)])
    const stale = async (id: string, updatedAt: Date) => { await raw('SupplierImportJob').update({ status: 'VALIDATING', updatedAt }, { where: { id }, silent: true }) }

    await stale(jobId, new Date())
    expect(await mutate('appendSupplierImportRows', { jobId, rows: [fresh(2, 97)] })).toMatchObject({ success: false, code: 'SUPPLIER_IMPORT_BUSY' })
    await stale(jobId, new Date(0))
    expect(await mutate('appendSupplierImportRows', { jobId, rows: [fresh(2, 97)] })).toMatchObject({ success: true, job: { status: 'PENDING' } })
    await mutate('validateSupplierImport', { jobId })
    await confirm(jobId)
    await raw('SupplierImportRow').update({ state: 'FAILED' }, { where: { jobId } })
    await stale(jobId, new Date(0))
    expect(await mutate('retrySupplierImport', { jobId })).toMatchObject({ success: true, job: { status: 'QUEUED' } })
    expect(await processor().run(jobId)).toMatchObject({ status: 'COMPLETED' })
  })

  it('cada fila deja latido: una importación lenta no se toma por abandonada', async () => {
    const jobId = await draft([fresh(2, 98), fresh(3, 99)])

    await confirm(jobId)
    const seen: Array<Date | null> = []

    await processor({
      pause: async () => {
        const row = await raw('SupplierImportJob').findOne({ attributes: ['updatedAt'], where: { id: jobId }, raw: true }) as unknown as { updatedAt: string }

        seen.push(new Date(row.updatedAt))
        await raw('SupplierImportJob').update({ status: 'PROCESSING', updatedAt: new Date(0) }, { where: { id: jobId }, silent: true })
      }
    }).run(jobId)
    // Antes de cada pausa la fila renovó el latido, aunque el anterior estuviera vencido.
    expect(seen.map(at => Number(at) > Date.now() - 60_000)).toEqual([true, true])
  })

  it('dos personas sobre la misma fila: quien guarda con datos viejos no pisa al otro', async () => {
    const jobId = await draft([fresh(2, 95)])
    const { SequelizeSupplierImportRepository } = require('../infrastructure/repositories/sequelize-supplier-import.repository')
    const { rowFingerprint } = require('../application/supplier-import.service')
    const store = new SequelizeSupplierImportRepository(STORE)
    const [record] = await store.rowsAfter(jobId, 0, 10)
    const read = new Map([[record.id, rowFingerprint(record)]])
    const named = (name: string) => [{ ...record, raw: { ...record.raw, name } }]

    expect(await store.saveRows(jobId, named('Primera'), ['PENDING'], read)).toBe(true)
    expect(await store.saveRows(jobId, named('Segunda'), ['PENDING'], read)).toBe(false)
    expect((await store.rowsAfter(jobId, 0, 10))[0].raw.name).toBe('Primera')
  })

  it('cambiar el documento olvida la decisión tomada para el anterior, y una carga incompleta no se confirma', async () => {
    const jobId = await draft([{ rowNumber: 2, docType: 'NIT', docNumber: '800197268', name: 'Otra', phone: '3000000001' }])
    const { id } = (await rowsOf(jobId))[2]

    await mutate('updateSupplierImportRows', { jobId, patches: [{ id, action: 'UPDATE' }] })
    await mutate('updateSupplierImportRows', { jobId, patches: [{ id, cells: [{ field: 'docNumber', value: '900373115' }] }] })
    expect((await rowsOf(jobId))[2]).toMatchObject({ kind: 'EXISTING', state: 'SKIPPED', action: 'SKIP' })

    const { job } = await mutate('createSupplierImport', { idempotencyKey: 'simp-incompleta', fileName: 'x.csv' })

    await mutate('appendSupplierImportRows', { jobId: job.id, rows: [fresh(2, 96)] })
    expect(await mutate('confirmSupplierImport', { jobId: job.id })).toMatchObject({ success: false, code: 'SUPPLIER_IMPORT_NOT_REVIEWED' })
  })

  it('el CSV de filas fallidas se vuelve a importar tal cual', () => {
    const { failedRowsCsv } = require('../application/import-files')
    const { sanitizeRaw } = require('../domain/evaluate-row')
    const cells = sanitizeRaw({ docType: 'NIT', docNumber: '900373115', name: '=Uno', phone: '+57 300 123 4567' })
    const [, line] = String(failedRowsCsv([{ raw: cells, error: 'x' }])).split('\r\n')
    const [docType, docNumber, name, , , , phone] = line.split(';')

    expect(line).toContain('\'+57 300 123 4567')
    expect(sanitizeRaw({ docType, docNumber, name, phone })).toEqual(cells)
  })

  it('usar una fila repetida omite las demás de ese documento', async () => {
    const jobId = await draft([fresh(2, 65), fresh(3, 65), fresh(4, 65), fresh(5, 66)])

    await mutate('updateSupplierImportRows', { jobId, patches: [{ id: (await rowsOf(jobId))[3].id, action: 'CREATE' }] })
    expect(await states(jobId)).toEqual({ 2: 'SKIPPED', 3: 'READY', 4: 'SKIPPED', 5: 'READY' })
  })

  it('permisos: solo crear no actualiza, y otro comercio no ve el trabajo', async () => {
    const jobId = await draft([fresh(2, 70), { rowNumber: 3, docType: 'NIT', docNumber: '800197268', phone: '3010000000' }])

    await mutate('updateSupplierImportRows', { jobId, patches: [{ id: (await rowsOf(jobId))[3].id, action: 'UPDATE' }] })
    expect(await mutate('confirmSupplierImport', { jobId }, context({ suppliers: ['create'] }))).toMatchObject({ success: false, code: 'SUPPLIER_IMPORT_FORBIDDEN', message: expect.stringContaining('actualizar proveedores') })
    expect(await jobOf(jobId)).toMatchObject({ status: 'PENDING', confirmedAt: null })
    for (const name of ['confirmSupplierImport', 'cancelSupplierImport', 'retrySupplierImport', 'discardSupplierImport']) expect(await mutate(name, { jobId }, context(FULL, OTHER))).toMatchObject({ success: false, code: 'SUPPLIER_IMPORT_NOT_FOUND' })
    expect(await query('supplierImport', { id: jobId }, context(FULL, OTHER))).toMatchObject({ success: false, job: null })
  })

  it('plantilla: Excel con listas y sin filas de más; reporte descargable', async () => {
    const file = await query('supplierImportTemplate', { format: 'XLSX' })
    const buffer = Buffer.from(file.contentBase64, 'base64')
    const book = XLSX.read(buffer, { type: 'buffer' })

    expect(book.SheetNames).toEqual(['Proveedores', 'Opciones', 'Instrucciones'])
    expect(XLSX.utils.sheet_to_json<string[]>(book.Sheets.Proveedores, { header: 1 })[0].slice(0, 3)).toEqual(['Tipo de documento *', 'Número de documento *', 'Nombre o razón social *'])
    const sheet = XLSX.CFB.find(XLSX.CFB.read(buffer, { type: 'buffer' }), '/xl/worksheets/sheet1.xml')
    const xml = Buffer.from(sheet!.content as Uint8Array).toString('utf8')
    const options = XLSX.utils.sheet_to_json<string[]>(book.Sheets.Opciones, { header: 1 })

    expect(xml).toContain('<dataValidations count="9">')
    expect(xml).toContain(`<formula1>Opciones!$A$2:$A$${options.length}</formula1>`)
    expect(book.Sheets.Proveedores.K2.f).toContain('MATCH(J2,Opciones!$A$2')
    // Lo que se elige en la lista se reconoce sin preguntar.
    const chosen = ['Barranquilla, ', 'Bogotá, D.C.', 'Medellin, '].map(start => options.find(([name]) => name.startsWith(start))!)
    const jobId = await draft(chosen.map(([municipality, department], index) => fresh(index + 2, 9900 + index, { municipality, department })))

    expect(Object.values(await rowsOf(jobId)).map(row => [row.state, row.municipalityPending])).toEqual(chosen.map(() => ['READY', null]))
    expect(Buffer.from((await query('supplierImportTemplate', { format: 'CSV' })).contentBase64, 'base64').toString('utf8')).toMatch(/^\ufeffTipo de documento \*;Número/)
    const { items } = await query('supplierImports', { limit: 100 })
    const report = await query('supplierImportReportFile', { jobId: items.at(-1).id })

    expect(Buffer.from(report.contentBase64, 'base64').toString('utf8')).toContain('Creados;2')
  })
})
