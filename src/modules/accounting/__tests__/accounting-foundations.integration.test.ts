/** @jest-environment node */
import { createHash } from 'node:crypto'

import { performanceIndexName } from '@shared/infrastructure/db/sequelize/migrations/performance-index'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import {
 credit, debit, type EntryDraft
} from '../domain/journal'

const store = 'purchase-foundations'
const owner = { id: 'purchase-foundations-owner' }
const sandbox = createTenantSandbox(store, owner)
const load = () => {
  const { SequelizeCashRepository } = require('../../cash_management/infrastructure/repositories/sequelize-cash.repository') as typeof import('../../cash_management/infrastructure/repositories/sequelize-cash.repository')
  const { SequelizeStockRepository } = require('../../stock/infrastructure/repositories/sequelize.controller.repository') as typeof import('../../stock/infrastructure/repositories/sequelize.controller.repository')

  return {
    repo: new SequelizeCashRepository(store),
    stockRepo: new SequelizeStockRepository(sandbox.db.tenant),
    ledger: require('../application/ledger') as typeof import('../application/ledger'),
    mappings: require('../application/accounting-mappings') as typeof import('../application/accounting-mappings'),
    accountingMigration: require('../infrastructure/db/sequelize/migrations/ddl/20261201172000-journal-line-third-party') as typeof import('../infrastructure/db/sequelize/migrations/ddl/20261201172000-journal-line-third-party'),
    stockMigration: require('../../stock/infrastructure/db/sequelize/migrations/ddl/20261201172100-stock-history-cost') as typeof import('../../stock/infrastructure/db/sequelize/migrations/ddl/20261201172100-stock-history-cost')
  }
}
let services: ReturnType<typeof load>

beforeAll(async () => {
  await sandbox.setup()
  services = load()
}, 120_000)
afterAll(() => sandbox.teardown())

it('amplía un tenant existente dos veces, preserva asientos y kardex y respeta cuentas ocupadas', async () => {
  const { repo, stockRepo, ledger, mappings, accountingMigration, stockMigration } = services
  const legacyDraft: EntryDraft = {
    sourceType: 'SALE_PAYMENT', sourceId: 'legacy-sale-payment', accountingDate: '2026-12-01',
    description: 'Cobro anterior a la migración', createdBy: owner.id,
    lines: [debit('COLLECTION_CASH', 4567n), credit('SALES_REVENUE', 4567n)]
  }
  const legacyHash = createHash('sha256').update(JSON.stringify({
    sourceType: legacyDraft.sourceType, sourceId: legacyDraft.sourceId, accountingDate: legacyDraft.accountingDate,
    lines: [['COLLECTION_CASH', '4567', '0'], ['SALES_REVENUE', '0', '4567']]
  })).digest('hex')
  const [legacy, inventoryAccount] = await repo.transaction(async tx => {
    const lines = tx.table('journal_entry_lines')
    const history = tx.table('stock_history')

    await tx.exec(`ALTER TABLE ${lines} DROP COLUMN "thirdPartyId"`)
    // Un comercio anterior a esas columnas tampoco tiene su índice (SQLite no deja quitar una columna indexada).
    await tx.exec(`DROP INDEX IF EXISTS "${performanceIndexName(sandbox.db.tenant, 'shx', 'source')}"`)
    for (const column of ['unitCostMinor', 'valueDeltaMinor', 'sourceDocType', 'sourceDocId']) {
      await tx.exec(`ALTER TABLE ${history} DROP COLUMN "${column}"`)
    }
    await tx.exec(`DELETE FROM ${tx.table('accounting_mappings')} WHERE "concept" IN ('INVENTORY','COST_OF_SALES')`)
    const [inventory] = await tx.query<{ id: string }>(`SELECT "id" FROM ${tx.table('accounting_accounts')} WHERE "systemKey"='INVENTORY'`)

    await mappings.updateAccountingMapping(tx, store, owner.id, { concept: 'CASH_SAFE', accountId: inventory.id, reason: 'Mapa anterior' })
    const posted = await ledger.postEntry(tx, store, legacyDraft)

    await tx.exec(`DELETE FROM ${tx.table('accounting_mappings')} WHERE "concept"='UNCLASSIFIED_CHARGES'`)

    return [posted, inventory.id] as const
  })

  await stockRepo.createStockHistory({ pId: 'legacy-product', delta: 3, type: 'RESTOCK' })

  const qi = sandbox.db.connect().getQueryInterface()

  for (let attempt = 0; attempt < 2; attempt++) {
    await accountingMigration.up(qi, sandbox.db.tenant)
    await stockMigration.up(qi, sandbox.db.tenant)
  }

  await repo.transaction(async tx => {
    const lockMapping = await tx.query(`SELECT "concept" FROM ${tx.table('accounting_mappings')}
      WHERE "concept"='UNCLASSIFIED_CHARGES'`)

    expect(lockMapping).toEqual([{ concept: 'UNCLASSIFIED_CHARGES' }])
    expect(await ledger.postEntry(tx, store, legacyDraft)).toMatchObject({ id: legacy.id, replayed: true })
    const [entry] = await tx.query<{ requestHash: string }>(`SELECT "requestHash" FROM ${tx.table('journal_entries')} WHERE "id"=:id`, { id: legacy.id })

    expect(entry.requestHash).toBe(legacyHash)
    const lines = await tx.query<{ thirdPartyId: string | null }>(`SELECT "thirdPartyId" FROM ${tx.table('journal_entry_lines')} WHERE "entryId"=:id`, { id: legacy.id })

    expect(lines).toEqual([{ thirdPartyId: null }, { thirdPartyId: null }])
    const history = await tx.query(`SELECT "delta","unitCostMinor","valueDeltaMinor","sourceDocType","sourceDocId"
      FROM ${tx.table('stock_history')} WHERE "pId"='legacy-product'`)

    expect(history).toEqual([{ delta: 3, unitCostMinor: null, valueDeltaMinor: null, sourceDocType: null, sourceDocId: null }])
    const accounts = await tx.query(`SELECT m."concept",a."systemKey" FROM ${tx.table('accounting_mappings')} m
      JOIN ${tx.table('accounting_accounts')} a ON a."id"=m."accountId"
      WHERE m."concept" IN ('CASH_SAFE','INVENTORY','COST_OF_SALES') ORDER BY m."concept"`)

    expect(accounts).toEqual([{ concept: 'CASH_SAFE', systemKey: 'INVENTORY' }, { concept: 'COST_OF_SALES', systemKey: 'COGS' }])
  })
  await expect(repo.transaction(tx => mappings.updateAccountingMapping(tx, store, owner.id, {
    concept: 'INVENTORY', accountId: inventoryAccount, reason: 'Cuenta ocupada'
  }))).rejects.toMatchObject({ code: 'ACCOUNTING_ACCOUNT_IN_USE' })
})

it('persiste tercero, detecta un reintento con otro tercero y lo conserva en el reverso', async () => {
  const { repo, ledger } = services
  const thirdPartyId = 'supplier-1'
  const draft: EntryDraft = {
    sourceType: 'SUPPLIER_INVOICE', sourceId: 'invoice-1', accountingDate: '2026-12-01',
    description: 'Documento de prueba', createdBy: owner.id,
    lines: [debit('OPERATING_EXPENSES', 10001n), credit('ACCOUNTS_PAYABLE', 10001n, { thirdPartyId })]
  }
  const entry = await repo.transaction(tx => ledger.postEntry(tx, store, draft))

  await expect(repo.transaction(tx => ledger.postEntry(tx, store, draft))).resolves.toMatchObject({ id: entry.id, replayed: true })
  await expect(repo.transaction(tx => ledger.postEntry(tx, store, {
    ...draft, lines: [draft.lines[0], { ...draft.lines[1], thirdPartyId: 'supplier-2' }]
  }))).rejects.toMatchObject({ code: 'ACCOUNTING_IDEMPOTENCY_CONFLICT' })

  await repo.transaction(async tx => {
    const reverse = await ledger.reverseEntry(tx, store, {
      originalSourceType: draft.sourceType, originalSourceId: draft.sourceId, sourceId: 'invoice-reversal-1',
      accountingDate: draft.accountingDate, description: 'Reverso de prueba', createdBy: owner.id
    })

    expect(reverse).not.toBeNull()
    const [line] = await tx.query<{ thirdPartyId: string, debitMinor: string | number }>(
      `SELECT "thirdPartyId","debitMinor" FROM ${tx.table('journal_entry_lines')} WHERE "entryId"=:id AND "lineNo"=2`, { id: reverse?.id })

    expect(line.thirdPartyId).toBe(thirdPartyId)
    expect(BigInt(line.debitMinor)).toBe(10001n)
  })
})
