import { stockSourceColumns } from './index'

describe('stockSourceColumns (2.4)', () => {
  it('guarda tipo e identificador del documento de origen', () => {
    expect(stockSourceColumns({ type: 'SALE', id: 'T-60981564' })).toEqual({ sourceDocType: 'SALE', sourceDocId: 'T-60981564' })
    expect(stockSourceColumns({ type: ' REFUND ', id: ' 3f0c ' })).toEqual({ sourceDocType: 'REFUND', sourceDocId: '3f0c' })
  })

  it('sin origen, o con tipo o identificador vacío: NULL en ambas columnas', () => {
    const none = { sourceDocType: null, sourceDocId: null }

    expect(stockSourceColumns(null)).toEqual(none)
    expect(stockSourceColumns(undefined)).toEqual(none)
    expect(stockSourceColumns({ type: 'SALE', id: '  ' })).toEqual(none)
    expect(stockSourceColumns({ type: '', id: 'x' })).toEqual(none)
  })

  it('un identificador que no cabe no se trunca: queda sin origen', () => {
    expect(stockSourceColumns({ type: 'SALE', id: 'x'.repeat(36) }).sourceDocId).toHaveLength(36)
    expect(stockSourceColumns({ type: 'SALE', id: 'x'.repeat(37) })).toEqual({ sourceDocType: null, sourceDocId: null })
    expect(stockSourceColumns({ type: 'T'.repeat(41), id: 'x' })).toEqual({ sourceDocType: null, sourceDocId: null })
  })
})
