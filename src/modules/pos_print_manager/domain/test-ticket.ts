/** Short ticket that exercises alignment, emphasis, Spanish characters, feed and cut. */
export const testTicket = (printer: unknown): unknown => ({
  printer, textSpecial: false,
  payload: [
    { type: 'justify', payload: 'justifyCenter' }, { type: 'setEmphasis', payload: true }, { type: 'text', payload: 'PRUEBA POS\n' },
    { type: 'setEmphasis', payload: false }, { type: 'text', payload: 'Prueba de impresión / Printer test\nÁÉÍÓÚ áéíóú Ññ Üü ¿? ¡!\n' },
    { type: 'feed', payload: 3 }, { type: 'cut' }
  ]
})
