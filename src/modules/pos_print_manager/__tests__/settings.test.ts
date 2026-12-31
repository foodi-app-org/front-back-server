/** @jest-environment node */
import {
 mkdirSync, rmSync, writeFileSync
} from 'node:fs'
import { dirname } from 'node:path'
import { GraphQLError } from 'graphql'

import { PrintManager } from '../application/manager'
import { PrinterSettingsService } from '../application/settings'
import {
 defaultProfile, Device, PrintError
} from '../domain/types'
import { ConfigStore } from '../infrastructure/config-store'
import { printManagerResolvers as r } from '../interfaces/graphql/resolvers/print-manager.resolver'
import { clearActivePrintManager, setActivePrintManager } from '../main/runtime'
import {
 cups, FakeDriver, fakeDriver, silent, testConfig
} from './support'

let driver: FakeDriver, manager: PrintManager, store: ConfigStore, svc: PrinterSettingsService

beforeEach(async () => {
  driver = fakeDriver([
    cups('Xprinter_USB_Printer_Port', 'Xprinter', { isDefault: true }),
    cups('Cocina', 'POS-80'),
    cups('Pausada', 'POS-58', { state: 'stopped', reasons: ['paused'] }),
    cups('Office', 'HP LaserJet')
  ], { fail: d => d.name === 'Pausada' ? new PrintError(502, 'DRIVER_FAILED', 'x') : undefined })
  const cfg = testConfig()

  store = new ConfigStore(cfg.configFile, silent)
  await store.load()
  manager = new PrintManager([driver], cfg, silent, store)
  svc = new PrinterSettingsService(manager, store, 8000)
})

describe('PrinterSettingsService', () => {
  it('overview: devices with state, profile, provenance and the printer used by default', async () => {
    const o = await svc.overview()

    expect(o).toMatchObject({ available: true, port: 8000, effectivePrinter: 'Xprinter_USB_Printer_Port', roles: [], driverErrors: [] })
    const x = o.devices.find(d => d.name === 'Xprinter_USB_Printer_Port')!

    expect(x).toMatchObject({ protocol: 'escpos', state: 'ready', isSystemDefault: true, eligible: true, listed: true, configuredKeys: [] })
    expect(x.provenance).toContainEqual({ key: 'widthDots', source: 'default' })
    expect(o.devices.find(d => d.name === 'Pausada')).toMatchObject({ state: 'stopped', reasons: ['paused'] })
    expect(o.devices.find(d => d.name === 'Office')).toMatchObject({ protocol: 'office', eligible: false })
  })
  it('save merges profile keys, sets alias and reports configured keys', async () => {
    const d = await svc.save({ name: 'Cocina', alias: ' Cocina caliente ', profile: { widthDots: 576, drawer: true, cut: null } })

    expect(d).toMatchObject({ alias: 'Cocina caliente', profile: { widthDots: 576, drawer: true }, configuredKeys: ['widthDots', 'drawer'] })
    expect(d.provenance).toContainEqual({ key: 'widthDots', source: 'configured' })
    const again = await svc.save({ name: 'Cocina', profile: { codePage: 'cp858' } })

    expect(again.profile).toMatchObject({ widthDots: 576, codePage: 'cp858', codePageId: 19 })
  })
  it('resetKeys restore detected values; empty alias removes the entry', async () => {
    await svc.save({ name: 'Cocina', alias: 'C', profile: { widthDots: 512, codePage: 'cp1252' } })
    const d = await svc.save({ name: 'Cocina', alias: '', resetKeys: ['widthDots', 'codePage'] })

    expect(d.alias).toBeUndefined()
    expect(d.profile).toMatchObject({ widthDots: 576, codePage: 'cp850', codePageId: 2 })
    expect(store.get().devices.Cocina).toBeUndefined()
  })
  it('rejects unknown printers, keys and invalid values without touching config', async () => {
    await expect(svc.save({ name: 'Nope' })).rejects.toMatchObject({ code: 'PRINTER_NOT_FOUND' })
    await expect(svc.save({ name: 'Cocina', resetKeys: ['unicodeFont'] })).rejects.toMatchObject({ code: 'INVALID_CONFIG' })
    await expect(svc.save({ name: 'Cocina', profile: { widthDots: 99999 } })).rejects.toBeDefined()
    expect(store.get().devices).toEqual({})
  })
  it('default printer and roles: only compatible printers; null clears', async () => {
    expect((await svc.setDefault('Cocina')).effectivePrinter).toBe('Cocina')
    await expect(svc.setDefault('Office')).rejects.toMatchObject({ code: 'PRINTER_NOT_ELIGIBLE' })
    expect((await svc.setDefault(null)).defaultPrinter).toBeUndefined()
    const o = await svc.assignRole('kitchen', 'Cocina')

    expect(o.roles).toEqual([{ role: 'kitchen', printer: 'Cocina' }])
    expect(o.devices.find(d => d.name === 'Cocina')!.roles).toEqual(['kitchen'])
    await expect(svc.assignRole('admin', 'Cocina')).rejects.toMatchObject({ code: 'INVALID_ROLE' })
    expect((await svc.assignRole('kitchen', null)).roles).toEqual([])
  })
  it('test print reports success and explicit failures (never throws)', async () => {
    expect(await svc.testPrint('Cocina')).toMatchObject({ success: true, uncertain: false })
    expect(driver.jobs[0].bytes.includes(Buffer.from('PRUEBA POS'))).toBe(true)
    expect(await svc.testPrint('Pausada')).toMatchObject({ success: false, code: 'PRINTER_STOPPED' })
    expect(await svc.testPrint('Nope')).toMatchObject({ success: false, code: 'PRINTER_NOT_FOUND' })
  })
  it('reset and refresh', async () => {
    await svc.save({ name: 'Cocina', profile: { widthDots: 512 } })
    const o = await svc.reset('Cocina')

    expect(o.devices.find(d => d.name === 'Cocina')!.configuredKeys).toEqual([])
    const before = driver.listCalls

    await svc.refresh()
    expect(driver.listCalls).toBe(before + 1)
  })
  it('refresh is throttled: concurrent refreshes share one OS discovery', async () => {
    await svc.overview()
    const before = driver.listCalls

    await Promise.all(Array.from({ length: 10 }, () => svc.refresh()))
    expect(driver.listCalls).toBe(before + 1)
  })
  it('roles: only wired roles; the virtual printer only while it is the default', async () => {
    for (const role of ['bar', 'dispatch', 'cash-close', 'refund']) await expect(svc.assignRole(role, 'Cocina')).rejects.toMatchObject({ code: 'INVALID_ROLE' })
    expect((await svc.assignRole('receipt', 'Cocina')).roles).toEqual([{ role: 'receipt', printer: 'Cocina' }])
    const virtual: Device = { name: 'Virtual', target: 'virtual', transport: 'virtual', protocol: 'escpos', description: '', profile: defaultProfile, state: 'ready' }
    const vManager = new PrintManager([fakeDriver([cups('Cocina', 'POS-80'), virtual])], testConfig(), silent, store)
    const v = new PrinterSettingsService(vManager, store)

    await expect(v.assignRole('kitchen', 'Virtual')).rejects.toMatchObject({ code: 'PRINTER_ROLE_VIRTUAL' })
    expect(store.get().roles.kitchen).toBeUndefined()
    await v.setDefault('Virtual')
    expect((await v.assignRole('kitchen', 'Virtual')).roles).toContainEqual({ role: 'kitchen', printer: 'Virtual' })
    // Changing the default would unlist the virtual printer and break its role.
    await expect(v.setDefault('Cocina')).rejects.toMatchObject({ code: 'PRINTER_ROLE_VIRTUAL' })
    await v.assignRole('kitchen', null)
    expect((await v.setDefault('Cocina')).defaultPrinter).toBe('Cocina')
  })
  it('roles inherited from an older config.json never block; any schema role can be cleared', async () => {
    const virtual: Device = { name: 'Virtual', target: 'virtual', transport: 'virtual', protocol: 'escpos', description: '', profile: defaultProfile, state: 'ready' }
    const v = new PrinterSettingsService(new PrintManager([fakeDriver([cups('Cocina', 'POS-80'), virtual])], testConfig(), silent, store), store)

    await store.update(c => { c.defaultPrinter = 'Virtual'; c.roles.bar = 'Virtual'

 return c })
    expect((await v.setDefault('Cocina')).defaultPrinter).toBe('Cocina')
    expect((await v.assignRole('bar', null)).roles).toEqual([])
    await expect(v.assignRole('admin', null)).rejects.toMatchObject({ code: 'INVALID_ROLE' })
  })
  it('concurrent setDefault/assignRole cannot leave a role on an unlisted virtual printer', async () => {
    const virtual: Device = { name: 'Virtual', target: 'virtual', transport: 'virtual', protocol: 'escpos', description: '', profile: defaultProfile, state: 'ready' }
    const v = new PrinterSettingsService(new PrintManager([fakeDriver([cups('Cocina', 'POS-80'), virtual])], testConfig(), silent, store), store)

    await v.setDefault('Virtual')
    const results = await Promise.allSettled([v.assignRole('receipt', 'Virtual'), v.setDefault('Cocina')])

    expect(results.filter(r => r.status === 'rejected').map(r => (r as PromiseRejectedResult).reason.code)).toEqual(['PRINTER_ROLE_VIRTUAL'])
    const { roles, defaultPrinter } = store.get()

    if (roles.receipt === 'Virtual') expect(defaultPrinter).toBe('Virtual')
  })
})

describe('GraphQL resolvers', () => {
  afterEach(() => clearActivePrintManager(manager))
  it('printerOverview: unavailable when the print manager is not running here', async () => {
    expect(await r.Query.printerOverview()).toMatchObject({ available: false, devices: [] })
    await expect(r.Mutation.refreshPrinters()).rejects.toMatchObject({ extensions: { code: 'PRINT_MANAGER_UNAVAILABLE' } })
  })
  it('uses the in-process manager and maps PrintError codes', async () => {
    setActivePrintManager(manager, 8000, store)
    expect((await r.Query.printerOverview()).devices).toHaveLength(4)
    const d = await r.Mutation.savePrinterSettings(null, { input: { name: 'Cocina', profile: { qr: 'raster' } } })

    expect(d.profile.qr).toBe('raster')
    const err = await r.Mutation.setDefaultPrinter(null, { name: 'Office' }).catch(e => e)

    expect(err).toBeInstanceOf(GraphQLError)
    expect(err.extensions.code).toBe('PRINTER_NOT_ELIGIBLE')
    expect(await r.Mutation.printTestTicket(null, { name: 'Cocina' })).toMatchObject({ success: true })
  })
})

describe('roles route real documents (adapter)', () => {
  afterEach(() => clearActivePrintManager(manager))
  const sale = (totals: unknown) => ({ date: 'x', store: { storeName: 'S', NitStore: '1' }, client: null, products: [{ cantProducts: 1, comments: '', products: { pName: 'Arepa', ProPrice: 5000, dataExtra: [], dataOptional: [] } }], totals, info: { pCodeRef: 'R1' } })

  it('kitchen orders go to the kitchen printer, receipts to the default; never redirected', async () => {
    const { EscposNetworkPrinterAdapter } = await import('../../pos_print_core/infrastructure/adapters/escpos-usb-printer.adapter')

    setActivePrintManager(manager, 8000, store)
    await svc.assignRole('kitchen', 'Cocina')
    const adapter = new EscposNetworkPrinterAdapter()

    expect(await adapter.print(sale(null), { width: 32, role: 'kitchen' })).toBe(true)
    expect(await adapter.print(sale({ grandTotalAfterGlobalDiscount: 5000 }), { width: 32, role: 'receipt' })).toBe(true)
    expect(driver.jobs.map(j => j.device.name)).toEqual(['Cocina', 'Xprinter_USB_Printer_Port'])
    // Assigned printer disconnected → explicit failure, not another printer.
    await store.update(c => { c.roles.kitchen = 'Desconectada'

 return c })
    expect(await adapter.print(sale(null), { width: 32, role: 'kitchen' })).toBe(false)
    expect(driver.jobs).toHaveLength(2)
  })
  it('says why it did not print: no printer, assigned one missing, or the driver error', async () => {
    const { EscposNetworkPrinterAdapter } = await import('../../pos_print_core/infrastructure/adapters/escpos-usb-printer.adapter')
    const reasonWith = async (drivers: ReturnType<typeof fakeDriver>[], role: 'receipt' | 'kitchen' = 'receipt'): Promise<unknown> => {
      const m = new PrintManager(drivers, testConfig(), silent, store)

      setActivePrintManager(m, 8000, store)
      const onFailure = jest.fn()

      try {
        expect(await new EscposNetworkPrinterAdapter().print(sale({ grandTotalAfterGlobalDiscount: 5000 }), { width: 32, role, onFailure })).toBe(false)
      } finally { clearActivePrintManager(m) }
      expect(onFailure).toHaveBeenCalledTimes(1)

      return onFailure.mock.calls[0][0]
    }
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined)

    expect(await reasonWith([fakeDriver([])])).toBe('NO_PRINTER')
    await store.update(c => { c.roles.kitchen = 'Desconectada'

 return c })
    expect(await reasonWith([fakeDriver([cups('Caja', '', { isDefault: true })])], 'kitchen')).toBe('PRINTER_UNAVAILABLE')
    const failing = (error: Error) => ({ ...fakeDriver([cups('Caja', '', { isDefault: true })]), submit: async () => { throw error } })

    expect(await reasonWith([failing(new PrintError(503, 'PRINTER_OFFLINE', 'offline'))])).toBe('PRINTER_UNAVAILABLE')
    expect(await reasonWith([failing(new PrintError(504, 'DRIVER_TIMEOUT', 'timeout', true))])).toBe('UNCERTAIN')
    expect(await reasonWith([failing(new Error('raw'))])).toBe('UNKNOWN')
    log.mockRestore()
  })
  it('caps the line width to the destination printer (58 mm kitchen printer in an 80 mm store)', async () => {
    const { EscposNetworkPrinterAdapter } = await import('../../pos_print_core/infrastructure/adapters/escpos-usb-printer.adapter')

    await store.update(c => { c.roles.kitchen = 'Cocina'; c.devices.Cocina = { profile: { widthDots: 384 } }; c.devices.Xprinter_USB_Printer_Port = { profile: { widthDots: 576 } }

 return c })
    setActivePrintManager(manager, 8000, store)
    const adapter = new EscposNetworkPrinterAdapter()

    expect(await adapter.print(sale(null), { width: 48, role: 'kitchen' })).toBe(true)
    expect(await adapter.print(sale({ grandTotalAfterGlobalDiscount: 5000 }), { width: 48, role: 'receipt' })).toBe(true)
    const [kitchen, receipt] = driver.jobs

    expect(kitchen.device.name).toBe('Cocina')
    expect(kitchen.bytes.includes(Buffer.from('-'.repeat(32)))).toBe(true)
    expect(kitchen.bytes.includes(Buffer.from('-'.repeat(33)))).toBe(false)
    // 80 mm printer keeps the store width.
    expect(receipt.bytes.includes(Buffer.from('-'.repeat(48)))).toBe(true)
  })
  it('caps an unidentified printer at 32 columns even in an 80 mm store', async () => {
    const { EscposNetworkPrinterAdapter } = await import('../../pos_print_core/infrastructure/adapters/escpos-usb-printer.adapter')
    const d = fakeDriver([cups('Xprinter_USB_Printer_Port', '', { isDefault: true }), cups('Cocina58', 'POS-58'), cups('Barra', '')])
    const m = new PrintManager([d], testConfig(), silent, store)

    await store.update(c => { c.roles.kitchen = 'Cocina58'; c.devices.Barra = { profile: { widthDots: 384 } }

 return c })
    setActivePrintManager(m, 8000, store)
    const adapter = new EscposNetworkPrinterAdapter()

    expect(await adapter.print(sale({ grandTotalAfterGlobalDiscount: 5000 }), { width: 48, role: 'receipt' })).toBe(true)
    expect(await adapter.print(sale(null), { width: 48, role: 'kitchen' })).toBe(true)
    expect(await adapter.print(sale(null), { width: 48, printer: 'Barra' })).toBe(true)
    const widest = (bytes: Buffer): number => Math.max(...(bytes.toString('latin1').match(/-+/g) ?? []).map(x => x.length))

    expect(d.jobs.map(j => [j.device.name, widest(j.bytes)])).toEqual([['Xprinter_USB_Printer_Port', 32], ['Cocina58', 32], ['Barra', 32]])
    const printed = d.jobs[0].bytes.toString('latin1')

    expect(printed).toMatch(/PRODUCTOS +IMPORTE/)
    expect(printed).toMatch(/1 x Arepa +\$5\.000,00/)
    expect(printed).toMatch(/TOTAL +\$5\.000/)
    clearActivePrintManager(m)
  })
  it('clearQueue cancels the OS queue of the printer, invalidates discovery and rejects unknown printers', async () => {
    await svc.overview()
    const calls = driver.listCalls

    await svc.clearQueue('Pausada')
    expect(driver.cleared).toEqual(['Pausada'])
    expect(driver.listCalls).toBeGreaterThan(calls)
    await expect(svc.clearQueue('Nope')).rejects.toMatchObject({ code: 'PRINTER_NOT_FOUND' })
    expect(driver.cleared).toEqual(['Pausada'])
  })
  it('removePrinter deletes it from the OS and clears default, roles and alias that pointed to it', async () => {
    await svc.save({ name: 'Cocina', alias: 'Cocina caliente' })
    await svc.setDefault('Cocina')
    await svc.assignRole('kitchen', 'Cocina')
    const o = await svc.removePrinter('Cocina')

    expect(driver.removed).toEqual(['Cocina'])
    expect(store.get()).toMatchObject({ roles: {}, devices: {} })
    expect(store.get().defaultPrinter).toBeUndefined()
    expect(o.roles).toEqual([])
    await expect(svc.removePrinter('Nope')).rejects.toMatchObject({ code: 'PRINTER_NOT_FOUND' })
    expect(driver.removed).toEqual(['Cocina'])
  })
  it('a Bonjour copy is not removable: flagged in the overview and rejected with an explanation', async () => {
    const d = fakeDriver([cups('Local'), { ...cups('Local_Mac_mini'), transient: true }])
    const m = new PrintManager([{ ...d, name: 'cups' } as FakeDriver], testConfig(), silent, store)
    const service = new PrinterSettingsService(m, store, 8000)
    const o = await service.overview()

    expect(o.devices.map(x => [x.name, x.removable])).toEqual([['Local', true], ['Local_Mac_mini', false]])
    await expect(service.removePrinter('Local_Mac_mini')).rejects.toMatchObject({ code: 'PRINTER_REMOVE_TRANSIENT' })
  })
  it('hide/show: only network copies, persisted in config.json, out of the listing and of default/roles, nothing deleted', async () => {
    const d = fakeDriver([cups('Local', 'Xprinter', { isDefault: true }), { ...cups('Local_Mac_mini', 'Xprinter'), transient: true }])
    const m = new PrintManager([{ ...d, name: 'cups' } as FakeDriver], testConfig(), silent, store)
    const service = new PrinterSettingsService(m, store, 8000)

    await service.setDefault('Local_Mac_mini')
    await service.assignRole('kitchen', 'Local_Mac_mini')
    await expect(service.setHidden('Local', true)).rejects.toMatchObject({ code: 'PRINTER_HIDE_UNSUPPORTED' })
    await expect(service.setHidden('Nope', true)).rejects.toMatchObject({ code: 'PRINTER_NOT_FOUND' })
    const hidden = await service.setHidden('Local_Mac_mini', true)

    expect(hidden.devices.find(x => x.name === 'Local_Mac_mini')).toMatchObject({ hidden: true, listed: false, transient: true })
    expect(hidden.effectivePrinter).toBe('Local')
    expect(store.get()).toMatchObject({ hidden: ['Local_Mac_mini'], roles: {} })
    expect(store.get().defaultPrinter).toBeUndefined()
    expect(d.removed).toEqual([])
    const shown = await service.setHidden('Local_Mac_mini', false)

    expect(shown.devices.find(x => x.name === 'Local_Mac_mini')).toMatchObject({ hidden: false })
    expect(store.get().hidden).toBeUndefined()
  })
  it('clearQueue is refused for printers without an OS queue and through GraphQL keeps the error code', async () => {
    const tcp = fakeDriver([{ ...cups('Red'), transport: 'tcp' }]) as Partial<FakeDriver> & { name: string; list: () => Promise<Device[]>; submit: FakeDriver['submit'] }

    delete tcp.clearQueue
    delete tcp.removePrinter
    const cfg = testConfig()
    const m = new PrintManager([tcp as FakeDriver], cfg, silent, store)

    await expect(new PrinterSettingsService(m, store, 8000).clearQueue('Red')).rejects.toMatchObject({ code: 'QUEUE_CLEAR_UNSUPPORTED' })
    await expect(new PrinterSettingsService(m, store, 8000).removePrinter('Red')).rejects.toMatchObject({ code: 'PRINTER_REMOVE_UNSUPPORTED' })
    setActivePrintManager(manager, 8000, store)
    await expect(r.Mutation.clearPrinterQueue({}, { name: 'Nope' })).rejects.toMatchObject({ extensions: { code: 'PRINTER_NOT_FOUND' } })
    clearActivePrintManager(manager)
  })
  describe('print manager in another process (roles from config.json)', () => {
    const env = process.env.PRINT_MANAGER_CONFIG_DIR

    beforeEach(() => { process.env.PRINT_MANAGER_CONFIG_DIR = dirname(store.file) })
    afterEach(() => { if (env === undefined) delete process.env.PRINT_MANAGER_CONFIG_DIR; else process.env.PRINT_MANAGER_CONFIG_DIR = env })
    it('uses the published role and fails explicitly when config.json is unreadable', async () => {
      const { EscposNetworkPrinterAdapter } = await import('../../pos_print_core/infrastructure/adapters/escpos-usb-printer.adapter')

      await store.update(c => { c.roles.kitchen = 'Cocina'

 return c })
      setActivePrintManager(manager, 8000) // no in-process store
      const adapter = new EscposNetworkPrinterAdapter()

      expect(await adapter.print(sale(null), { width: 32, role: 'kitchen' })).toBe(true)
      expect(driver.jobs.map(j => j.device.name)).toEqual(['Cocina'])
      writeFileSync(store.file, '{ corrupt')
      expect(await adapter.print(sale(null), { width: 32, role: 'kitchen' })).toBe(false)
      // Unreadable (not missing) config.json: explicit failure too.
      rmSync(store.file); mkdirSync(store.file)
      expect(await adapter.print(sale(null), { width: 32, role: 'kitchen' })).toBe(false)
      expect(driver.jobs).toHaveLength(1)
      // No config.json at all: nothing assigned, the default printer is used.
      rmSync(store.file, { recursive: true })
      expect(await adapter.print(sale(null), { width: 32, role: 'kitchen' })).toBe(true)
      expect(driver.jobs.map(j => j.device.name)).toEqual(['Cocina', 'Xprinter_USB_Printer_Port'])
    })
  })
})
