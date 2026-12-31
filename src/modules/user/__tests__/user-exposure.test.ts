import fs from 'fs'
import path from 'path'

/** El hash de la clave no sale por GraphQL y no se pueden consultar cuentas ajenas por correo. */
describe('esquema de usuario', () => {
  const schema = fs.readFileSync(path.join(__dirname, '../interfaces/graphql/schema.gql'), 'utf8')

  it('User no expone la clave', () => {
    expect(/type User \{[^}]*\bpassword\b/.test(schema)).toBe(false)
  })
  it('no existe la búsqueda de cuentas por correo', () => {
    expect(schema).not.toMatch(/getUserByEmail/)
  })
})
