import { crc16, readQr } from '../domain/emv-qr'

/** Vector publicado de CRC-16/CCITT-FALSE; el resto son códigos armados aquí, no de un comercio real. */
const sealed = (body: string): string => `${body}6304${crc16(`${body}6304`)}`
const BASE = '0002010102115303170' + '5802CO' + '5906TIENDA' + '6006BOGOTA'

describe('lectura del QR de cobro', () => {
  it('CRC de referencia', () => { expect(crc16('123456789')).toBe('29B1') })
  it('lee el beneficiario sin cambiar nada', () => { expect(readQr(sealed(BASE))).toMatchObject({ standard: 'EMVCO', merchantName: 'TIENDA', city: 'BOGOTA', problem: null }) })
  it.each([
    ['vacío', ' ', 'EMPTY'], ['largo', 'x'.repeat(513), 'TOO_LONG'], ['CRC ajeno', `${BASE}63040000`, 'DAMAGED'], ['cortado', sealed(BASE).slice(0, -6), 'DAMAGED'],
    ['con valor', sealed(BASE.replace('5802CO', '540450005802CO')), 'FIXED_AMOUNT'], ['de un solo cobro', sealed(BASE.replace('010211', '010212')), 'FIXED_AMOUNT'],
    ['otro país', sealed(BASE.replace('5802CO', '5802US')), 'FOREIGN'], ['otra moneda', sealed(BASE.replace('5303170', '5303840')), 'FOREIGN'], ['etiqueta repetida', sealed(`${BASE}5802CO`), 'DAMAGED']
  ])('rechaza: %s', (_, value, problem) => { expect(readQr(value).problem).toBe(problem) })
  it('un código que no es EMVCo se advierte, no se rechaza', () => { expect(readQr('https://ejemplo.test/c/1')).toMatchObject({ standard: null, problem: null }) })
})
