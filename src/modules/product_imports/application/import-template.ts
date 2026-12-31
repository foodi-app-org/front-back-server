import type { ImportTemplateData } from './product-import.service'

/**
 * Plantilla de importación: contenido lógico (hojas como filas de texto), sin identificadores ni cuentas contables.
 * Todo dato del comercio que se exporta pasa por `neutralize`.
 */
export const TEMPLATE_COLUMNS = [
  { key: 'name', header: 'Nombre', required: true, width: 36, help: 'Nombre del producto tal como lo verás al vender. Obligatorio.' },
  { key: 'barcode', header: 'Código de barras', required: false, width: 22, help: 'Texto, con sus ceros iniciales. Si ya existe en tu catálogo, antes de importar eliges si cambias su precio y sus existencias.' },
  { key: 'sku', header: 'Código interno (SKU)', required: false, width: 20, help: 'Tu referencia interna. Vacía: se genera sola al crear el producto.' },
  { key: 'category', header: 'Categoría', required: false, width: 24, help: 'Elige una de la hoja «Opciones» o escribe una nueva: te preguntaremos si quieres crearla.' },
  { key: 'salePrice', header: 'Precio de venta', required: false, width: 18, help: 'Precio al público, solo números. Ejemplo: 3500 o 3500,50.' },
  { key: 'unitCost', header: 'Costo', required: false, width: 18, help: 'Lo que te cuesta cada unidad. Necesario para ingresar existencias y calcular la ganancia.' },
  { key: 'quantity', header: 'Cantidad', required: false, width: 12, help: 'Unidades que tienes o que entran. Número entero.' },
  { key: 'supplier', header: 'Proveedor', required: false, width: 28, help: 'Nombre o NIT de un proveedor ya registrado (hoja «Opciones»).' },
  { key: 'supplierSku', header: 'Referencia del proveedor', required: false, width: 24, help: 'Código con el que tu proveedor identifica el producto.' },
  { key: 'taxCode', header: 'Impuesto', required: false, width: 26, help: 'Impuesto de VENTA: solo si el producto tiene un impuesto distinto al de su categoría o al del comercio (hoja «Opciones»).' },
  { key: 'purchaseTaxCode', header: 'IVA de compra', required: false, width: 22, help: 'Solo si la fila entra como compra con factura: el impuesto que cobra el proveedor en esa línea (hoja «Opciones»). Sin IVA: elige «Excluido de IVA», «IVA exento (0%)» o «No gravado». No se toma del impuesto de venta.' },
  { key: 'costIncludesTax', header: 'Costo incluye IVA', required: false, width: 18, help: 'Sí si el costo unitario ya incluye el IVA de compra; No (o vacío) si es antes de IVA.' },
  { key: 'supplyType', header: 'Preparado o comprado', required: false, width: 22, help: 'Preparado: lo haces tú (almuerzos, postres). Comprado: se lo compras a un proveedor. Vacío: lo eliges después.' }
] as const

export const REQUIRED_MARK = ' *'
export const BARCODE_COLUMN = TEMPLATE_COLUMNS.findIndex(column => column.key === 'barcode')

/** Protección contra inyección de fórmulas: un valor que la hoja de cálculo ejecutaría se exporta como texto. */
export const neutralize = (value: string): string => (/^[=+\-@\t\r]/.test(value) ? `'${value}` : value)

export interface TemplateWorkbook {
  products: string[][]
  options: string[][]
  instructions: string[][]
  widths: number[]
}

export function buildTemplate (data: ImportTemplateData, taxes: ReadonlyArray<{ label: string }>): TemplateWorkbook {
  const categories = data.categories.map(neutralize)
  const suppliers = data.suppliers.map(neutralize)
  const taxLabels = taxes.map(tax => neutralize(tax.label))
  const example: Record<typeof TEMPLATE_COLUMNS[number]['key'], string> = {
    name: 'Gaseosa cola 400 ml', barcode: '7701234567890', sku: '', category: categories[0] ?? 'Bebidas', salePrice: '3500', unitCost: '2100', quantity: '24',
    supplier: suppliers[0] ?? '', supplierSku: '', taxCode: '', purchaseTaxCode: '', costIncludesTax: '', supplyType: 'Comprado'
  }
  const length = Math.max(categories.length, suppliers.length, taxLabels.length)

  return {
    // Sin fila de ejemplo: se importaría como un producto real. El ejemplo va en «Instrucciones».
    products: [TEMPLATE_COLUMNS.map(column => `${column.header}${column.required ? REQUIRED_MARK : ''}`)],
    options: [
      ['Categorías', 'Proveedores', 'Impuestos'],
      ...Array.from({ length }, (_, index) => [categories[index] ?? '', suppliers[index] ?? '', taxLabels[index] ?? ''])
    ],
    instructions: [
      ['Cómo llenar la plantilla'],
      [`1. Escribe un producto por fila en la hoja «Productos». Las columnas marcadas con${REQUIRED_MARK} son obligatorias; las demás son opcionales.`],
      ['2. Empieza en la fila 2. Más abajo tienes un ejemplo de cada columna.'],
      ['3. No cambies los títulos de las columnas ni su orden.'],
      ['4. La hoja «Opciones» trae tus categorías, proveedores e impuestos vigentes. Puedes escribir una categoría nueva.'],
      ['5. Al subir el archivo verás un resumen y decidirás qué crear o actualizar. Nada cambia en tu catálogo hasta que confirmes.'],
      [''],
      ['Columna', 'Qué escribir', 'Ejemplo'],
      ...TEMPLATE_COLUMNS.map(column => [`${column.header}${column.required ? REQUIRED_MARK : ''}`, column.help, example[column.key]])
    ],
    widths: TEMPLATE_COLUMNS.map(column => column.width)
  }
}

export const csvCell = (value: string): string => (/[";\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value)

/** CSV equivalente a la hoja «Productos»: UTF-8 con BOM y `;` (el separador que abre bien una hoja de cálculo en español). */
export const templateCsv = (workbook: TemplateWorkbook): string =>
  `﻿${workbook.products.map(row => row.map(csvCell).join(';')).join('\r\n')}\r\n`
