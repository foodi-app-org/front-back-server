import { DataTypes, Sequelize } from 'sequelize'

import { buildClientSearchCondition } from './search-term'

/** Ejecuta la condición real contra SQLite en memoria (motor del modo Local First). */
describe('buildClientSearchCondition en SQLite', () => {
  const sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
  const Client = sequelize.define('clients', {
    cliId: { type: DataTypes.STRING, primaryKey: true },
    clientName: DataTypes.STRING,
    clientLastName: DataTypes.STRING,
    ccClient: DataTypes.STRING,
    clientNumber: DataTypes.STRING,
    email: DataTypes.STRING
  }, { freezeTableName: true, timestamps: false })
  const search = async (term: string): Promise<string[]> => {
    const rows = await Client.findAll({ where: buildClientSearchCondition(term, 'sqlite'), raw: true, order: [['cliId', 'ASC']] })

    return rows.map(row => String((row as unknown as { cliId: string }).cliId))
  }

  beforeAll(async () => {
    await sequelize.sync()
    await Client.bulkCreate([
      { cliId: 'a', clientName: 'Diana', clientLastName: 'Rojas', ccClient: '1001', clientNumber: '3001112233', email: 'diana@correo.co' },
      { cliId: 'b', clientName: 'Luis', clientLastName: null, ccClient: null, clientNumber: null, email: null },
      { cliId: 'c', clientName: '50%_off', clientLastName: 'Promo', ccClient: 'X-9', clientNumber: null, email: null }
    ])
  })

  afterAll(async () => { await sequelize.close() })

  it('busca parcial y sin distinguir mayúsculas por nombre', async () => {
    expect(await search('diana')).toEqual(['a'])
    expect(await search('DIA')).toEqual(['a'])
  })

  it('busca por apellido, documento, teléfono, correo y nombre completo', async () => {
    expect(await search('rojas')).toEqual(['a'])
    expect(await search('1001')).toEqual(['a'])
    expect(await search('111')).toEqual(['a'])
    expect(await search('correo.co')).toEqual(['a'])
    expect(await search('diana rojas')).toEqual(['a'])
  })

  it('tolera campos nulos y trata % y _ como texto literal', async () => {
    expect(await search('luis')).toEqual(['b'])
    expect(await search('%')).toEqual(['c'])
    expect(await search('_')).toEqual(['c'])
    expect(await search('\' OR 1=1 --')).toEqual([])
  })
})
