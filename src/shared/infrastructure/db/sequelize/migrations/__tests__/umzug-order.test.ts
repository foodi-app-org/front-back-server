/** @jest-environment node */
const mockGlob = jest.fn()

jest.mock('fast-glob', () => ({ __esModule: true, default: (pattern: string, options: unknown) => mockGlob(pattern, options) }))

import {
 getMigrationPaths, MigrationType, sortMigrationPaths
} from '../umzug.config'

const M = (mod: string, folder: string, name: string) => `/src/modules/${mod}/infrastructure/db/sequelize/migrations/${folder}/${name}.ts`

describe('orden de migraciones: por timestamp del basename, no por readdir', () => {
  it('DDL y DML se ordenan por basename aunque el glob devuelva orden de hash (ext4); DDL antes que DML', async () => {
    mockGlob.mockImplementation(async (pattern: string) => pattern.includes('/migrations/ddl/')
      ? [M('status_order', 'ddl', '20261201171000-fk'), M('cash_management', 'ddl', '20261201150000-cash'), M('status_order', 'ddl', '20261201165000-freeze'), M('status_order', 'ddl', '20261201170000-pcoderef')]
      : [M('stock', 'dml', '20261201210000-opening'), M('status_order', 'dml', '20260201000000-backfill')])
    expect((await getMigrationPaths(MigrationType.All)).map(p => p.split('/').pop())).toEqual([
      '20261201150000-cash.ts', '20261201165000-freeze.ts', '20261201170000-pcoderef.ts', '20261201171000-fk.ts',
      '20260201000000-backfill.ts', '20261201210000-opening.ts'
    ])
  })

  it('public: cada pase ordenado; public/ddl antes que public/dml', async () => {
    mockGlob.mockImplementation(async (pattern: string) => pattern.includes('/public/ddl/')
      ? [M('a', 'public/ddl', '2'), M('b', 'public/ddl', '1')]
      : [M('a', 'public/dml', '0')])
    expect((await getMigrationPaths(MigrationType.PUBLIC)).map(p => p.split('/').pop())).toEqual(['1.ts', '2.ts', '0.ts'])
  })

  it('a igual basename desempata por ruta (determinista)', () => {
    expect(sortMigrationPaths(['/z/x/1-a.ts', '/a/x/1-a.ts'])).toEqual(['/a/x/1-a.ts', '/z/x/1-a.ts'])
  })
})

 it('crea el snapshot vendido antes del carrito que lo referencia sin renombrar migraciones', () => {
   const sold = '/products/20250921030525-products-store-sold.ts'
   const cart = '/shopping/20250811234105-shopping-cart-store.ts'

   expect(sortMigrationPaths([cart, sold])).toEqual([sold, cart])
 })
