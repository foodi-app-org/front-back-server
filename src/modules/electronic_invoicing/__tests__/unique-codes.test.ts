/** @jest-environment node */
import {
 cude, cuds, cufe, eventCude
} from '../domain/unique-codes'

/** Vectores publicados por la DIAN en los anexos técnicos FE 1.9, DEE 1.0 y DS 1.1. No se editan. */
describe('códigos únicos: vectores oficiales', () => {
  it('CUFE', () => {
    expect(cufe({
      number: '323200000129', issueDate: '2019-01-16', issueTime: '10:53:10-05:00', lineTotal: '1500000.00', vat: '285000.00', consumption: '0.00', ica: '0.00',
      total: '1785000.00', issuerId: '700085371', counterpartyId: '800199436', environment: 'PRODUCTION'
    }, '693ff6f2a553c3646a063436fd4dd9ded0311471')).toBe('8bb918b19ba22a694f1da11c643b5e9de39adf60311cf179179e9b33381030bcd4c3c3f156c506ed5908f9276f5bd9b4')
  })
  it('CUDE', () => {
    expect(cude({
      number: '8110007871', issueDate: '2019-02-20', issueTime: '16:46:55-05:00', lineTotal: '235.28', vat: '19.00', consumption: '0.00', ica: '8.28',
      total: '262.56', issuerId: '900373076', counterpartyId: '8355990', environment: 'TEST'
    }, '12345')).toBe('955327eb55f8bdf16d069358a063d87e1577a292cb088ec186ed60bbc38e750b7b3980659b278ead789b95f9c51a9ef7')
  })
  it('CUDS', () => {
    expect(cuds({
      number: '0000000001', issueDate: '2020-10-24', issueTime: '14:04:35-05:00', lineTotal: '15000.00', vat: '19.00', consumption: '0.00', ica: '0.00',
      total: '16350.00', counterpartyId: '900373076', issuerId: '8355990', environment: 'PRODUCTION'
    }, '12345')).toBe('bf4bb6920d5054ac065ddb7e6df0398e63e3ba2ff29cb341edd7d46ee8f2ea1802f84aaca91a19a24623e5e3baff3a71')
  })
  it('CUDE de evento', () => {
    expect(eventCude({
      id: '1', issueDate: '2019-04-30', issueTime: '19:48:50-05:00', senderId: '99998888', receiverId: '800197268', responseCode: '030',
      referencedNumber: 'FE123', referencedTypeCode: '01'
    }, '11111')).toBe('0d91ba25b01f5e7dbda870a11b274501d3a62a73e91932c473c86c93f12a142a2ac45876efcde3e679024a01c0be41f9')
  })
  it('rechaza importes y horas con otro formato', () => {
    const input = { number: '1', issueDate: '2026-01-01', issueTime: '10:00:00-05:00', lineTotal: '1.00', vat: '0.00', consumption: '0.00', ica: '0.00', total: '1.00', issuerId: '1', counterpartyId: '2', environment: 'TEST' as const }

    expect(() => cude({ ...input, total: '1' }, 'x')).toThrow()
    expect(() => cude({ ...input, issueTime: '10:00:00' }, 'x')).toThrow()
    expect(() => cude(input, '')).toThrow()
  })
})
