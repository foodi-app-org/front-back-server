import {
 defaultTemplate, MAX_TEMPLATE_LENGTH, renderTemplate, stageLabel, TemplateError, validateTemplate
} from '../domain/message-template'

const values = { nombre_cliente: 'Ana', codigo_pedido: 'T-1', nombre_comercio: 'Café', nombre_etapa: 'EN PROCESO' }

describe('plantillas de aviso', () => {
  it('sustituye las variables y presenta la etapa en minúsculas', () => {
    expect(renderTemplate('Hola, {nombre_cliente}. #{codigo_pedido} en {nombre_comercio}: {nombre_etapa}', values)).toBe('Hola, Ana. #T-1 en Café: En proceso')
  })

  it.each([
    ['Hola, {nombre_cliente}. Tu pedido', 'Hola. Tu pedido'],
    ['¡Hola, {nombre_cliente}! Tu pedido', '¡Hola! Tu pedido'],
    ['{nombre_cliente}, tu pedido', 'Tu pedido'],
    ['Pedido de {nombre_cliente}', 'Pedido de']
  ])('sin nombre: %s', (template, expected) => {
    expect(renderTemplate(template, { ...values, nombre_cliente: null })).toBe(expected)
  })

  it('no interpreta un valor como plantilla ni conserva formato o caracteres ocultos', () => {
    expect(renderTemplate('{nombre_cliente}', { ...values, nombre_cliente: '*{total}*\n\u202Ex' })).toBe('{total} x')
  })

  it('conserva emojis compuestos y saltos de línea', () => {
    expect(validateTemplate('Listo 👨‍🍳\r\nGracias ❤️')).toBe('Listo 👨‍🍳\nGracias ❤️')
  })

  it.each([
    ['   ', 'TEMPLATE_EMPTY'],
    ['x'.repeat(MAX_TEMPLATE_LENGTH + 1), 'TEMPLATE_TOO_LONG'],
    ['Hola {telefono}', 'TEMPLATE_UNKNOWN_VARIABLE'],
    ['Hola {}', 'TEMPLATE_UNKNOWN_VARIABLE'],
    ['Hola {__proto__}', 'TEMPLATE_UNKNOWN_VARIABLE']
  ])('rechaza %#', (template, code) => {
    expect(() => validateTemplate(template)).toThrow(TemplateError)
    try { validateTemplate(template) } catch (error) { expect((error as TemplateError).code).toBe(code) }
  })

  it.each(['ESPERA', 'ACEPTADA', 'EN PROCESO', 'LISTOS', 'EN CAMINO'])('el mensaje sugerido de %s es válido', name => {
    expect(validateTemplate(defaultTemplate(name))).toBe(defaultTemplate(name))
  })

  it('una etapa propia usa el mensaje genérico', () => {
    expect(defaultTemplate('EN CAMINO')).toContain('{nombre_etapa}')
    expect(stageLabel('EN CAMINO')).toBe('En camino')
  })

  const greeting = (name: string) => renderTemplate('Hola, {nombre_cliente}.', { ...values, nombre_cliente: name })

  it.each([
    'https://evil.com', 'Premio en evil.com', 'www.premio', 'evil.zip/x', 'EVIL.COM', 'Evil.Ru', 'evil\u200B.com', 'evil．com', 'evil。com', 'ana@correo.es', 'x.co', 'caché.com'
  ])('un nombre con enlace se trata como ausente: %s', name => { expect(greeting(name)).toBe('Hola.') })

  it.each(['Ana M. Rojas', 'J. Pérez', 'J.Pérez', 'J.perez', 'MA.FERNANDA', 'Ma.Fernanda', 'Ma. del Carmen', 'Dr.Gómez', 'Comercial S.A.S', 'O\'Neil', 'José-María', 'Local 5'])(
    'un nombre legítimo se conserva: %s', name => { expect(greeting(name)).toBe(`Hola, ${name}.`) })

  it.each(['\u3164', '\u00AD\u061C', '...', '😀', '\u2800', '\u{E0041}'])('un nombre sin letras ni números es ausente: %j', name => { expect(greeting(name)).toBe('Hola.') })

  it('quita los caracteres invisibles del nombre y de la plantilla', () => {
    expect(greeting('A\u061Cn\u00ADa\u200C\u200D\u{E0061}')).toBe('Hola, Ana.')
    expect(validateTemplate('Lis\u00ADto\u061C\u200C\u3164\u{E0061}\u{E007F}')).toBe('Listo')
  })

  it('la plantilla conserva banderas con etiquetas y emojis con U+200D', () => {
    const flag = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}'

    expect(validateTemplate(`${flag} 🏳️‍🌈 👩🏽‍🍳 1️⃣`)).toBe(`${flag} 🏳️‍🌈 👩🏽‍🍳 1️⃣`)
  })

  it.each(['PENDIENTE POR CONFIRMAR', 'LISTA DE ESPERA', 'PREPARADO', 'EMPACADO', 'NO CONFIRMADO', 'SIN PREPARAR', 'POR ACEPTAR', 'SIN CONFIRMAR', 'NO LISTO', 'ESPERA DE PAGO', 'LISTADO', 'PROCESADO'])(
    '«%s» no afirma algo falso: usa el genérico', name => { expect(defaultTemplate(name)).toContain('ha cambiado de estado a {nombre_etapa}') })

  it.each([
    ['ESPERA', 'Hemos recibido'], ['PENDIENTE', 'Hemos recibido'], ['ACEPTADA', 'ha sido confirmado'], ['CONFIRMADO', 'ha sido confirmado'], ['EN PROCESO', 'Estamos preparando'],
    ['EN PREPARACIÓN', 'Estamos preparando'], ['LISTOS', 'está listo'], ['Listo para recoger', 'está listo']
  ])('«%s» propone «%s»', (name, text) => { expect(defaultTemplate(name)).toContain(text) })
})
