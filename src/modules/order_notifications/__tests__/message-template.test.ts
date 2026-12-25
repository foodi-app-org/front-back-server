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
})
