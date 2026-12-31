import {
 buildLines, categoryOf, EXPENSE_CATEGORIES, expenseEntry, ExpenseError, type ExpenseInput,expensePaymentEntry
} from './expense'

const base = (extra: Partial<ExpenseInput> = {}): ExpenseInput => ({ docKind: 'ELECTRONIC_INVOICE', issueDate: '2026-12-01', paymentMode: 'BANK', lines: [{ categoryKey: 'RENT', description: 'Arriendo', amount: '1000.00' }], ...extra })
const code = (run: () => unknown): string | null => { try { run() } catch (error) { return error instanceof ExpenseError ? error.code : String(error) }

 return null }
const sum = (lines: Array<{ debitMinor: bigint, creditMinor: bigint }>) => [lines.reduce((t, l) => t + l.debitMinor, 0n), lines.reduce((t, l) => t + l.creditMinor, 0n)]

describe('gastos: dominio', () => {
  it('categorías únicas con concepto propio', () => {
    expect(new Set(EXPENSE_CATEGORIES.map(category => category.key)).size).toBe(EXPENSE_CATEGORIES.length)
    expect(categoryOf('RENT').concept).toBe('EXPENSE_RENT')
    expect(code(() => categoryOf('X'))).toBe('EXPENSE_CATEGORY_INVALID')
  })

  it('totales exactos en centavos y reparto del IVA entre descontable y no recuperable', () => {
    const { lines, totals } = buildLines(base({ lines: [
      { categoryKey: 'RENT', description: 'a', amount: '100.10', taxAmount: '19.02', taxTreatment: 'DEDUCTIBLE' },
      { categoryKey: 'FEES', description: 'b', amount: '0.01', taxAmount: '0.01' }
    ] }))

    expect(lines.map(line => [line.deductibleMinor, line.nonRecoverableMinor])).toEqual([[1902n, 0n], [0n, 1n]])
    expect(totals).toEqual({ subtotalMinor: 10011n, taxMinor: 1903n, deductibleMinor: 1902n, nonRecoverableMinor: 1n, totalMinor: 11914n })
  })

  it('rechaza valores inválidos, IVA descontable sin documento y demasiadas líneas', () => {
    expect(code(() => buildLines(base({ lines: [] })))).toBe('EXPENSE_LINES_REQUIRED')
    expect(code(() => buildLines(base({ lines: [{ categoryKey: 'RENT', description: 'a', amount: '-1' }] })))).toBe('EXPENSE_AMOUNT_INVALID')
    expect(code(() => buildLines(base({ lines: [{ categoryKey: 'RENT', description: 'a', amount: '1.005' }] })))).toBe('EXPENSE_AMOUNT_INVALID')
    expect(code(() => buildLines(base({ lines: [{ categoryKey: 'RENT', description: ' ', amount: '1' }] })))).toBe('EXPENSE_DESCRIPTION_INVALID')
    expect(code(() => buildLines(base({ docKind: 'NO_DOCUMENT', lines: [{ categoryKey: 'RENT', description: 'a', amount: '1', taxAmount: '0.19', taxTreatment: 'DEDUCTIBLE' }] })))).toBe('EXPENSE_DOC_NOT_SUPPORTING')
    expect(code(() => buildLines(base({ docKind: 'POS_TICKET', lines: [{ categoryKey: 'RENT', description: 'a', amount: '1', taxAmount: '0.19', taxTreatment: 'DEDUCTIBLE' }] })))).toBe('EXPENSE_DOC_NOT_SUPPORTING')
    expect(code(() => buildLines(base({ lines: Array.from({ length: 51 }, () => ({ categoryKey: 'RENT', description: 'a', amount: '1' })) })))).toBe('EXPENSE_LINES_TOO_MANY')
  })

  it('asientos balanceados por forma de pago; efectivo solo reclasifica lo que no es 5195', () => {
    const { lines, totals } = buildLines(base({ lines: [
      { categoryKey: 'RENT', description: 'a', amount: '1000', taxAmount: '190', taxTreatment: 'DEDUCTIBLE' },
      { categoryKey: 'OTHER', description: 'b', amount: '50' }
    ] }))
    const facts = { expenseId: 'e', number: 1, accountingDate: '2026-12-01', createdBy: 'u', thirdPartyId: 't', supplierName: 'P', lines, totalMinor: totals.totalMinor, deductibleMinor: totals.deductibleMinor }

    for (const mode of ['BANK', 'CREDIT'] as const) {
      const entry = expenseEntry({ ...facts, mode })!
      const [debits, credits] = sum(entry.lines)

      expect([debits, credits]).toEqual([totals.totalMinor, totals.totalMinor])
    }
    const cash = expenseEntry({ ...facts, mode: 'CASH' })!

    expect(cash.lines.map(line => [line.concept, line.debitMinor, line.creditMinor])).toEqual([['EXPENSE_RENT', 100000n, 0n], ['TAX_RECEIVABLE_VAT', 19000n, 0n], ['OPERATING_EXPENSES', 0n, 119000n]])
    const onlyOther = buildLines(base({ lines: [{ categoryKey: 'OTHER', description: 'b', amount: '50' }] }))

    expect(expenseEntry({ ...facts, mode: 'CASH', lines: onlyOther.lines, totalMinor: onlyOther.totals.totalMinor, deductibleMinor: 0n })).toBeNull()
  })

  it('pago: banco Dr 2205 / Cr banco; efectivo Dr 2205 / Cr anticipos sin tercero', () => {
    const pay = (method: 'BANK' | 'CASH') => expensePaymentEntry({ paymentId: 'p', number: 1, expenseNumber: 3, accountingDate: '2026-12-01', createdBy: 'u', thirdPartyId: 't', method, amountMinor: 500n })

    expect(pay('BANK').lines.map(line => [line.concept, line.debitMinor, line.creditMinor])).toEqual([['ACCOUNTS_PAYABLE', 500n, 0n], ['BANK_ACCOUNT', 0n, 500n]])
    expect(pay('CASH').lines[1]).toMatchObject({ concept: 'SUPPLIER_ADVANCES', creditMinor: 500n })
    expect(pay('CASH').lines[1].thirdPartyId).toBeUndefined()
  })
})
