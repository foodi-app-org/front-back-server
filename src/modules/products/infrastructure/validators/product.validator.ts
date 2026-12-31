import { TAX_CODES } from '@modules/taxes/domain/tax-catalog'
import Joi from 'joi'

import { MEASURE_UNITS } from '../../domain/measure-unit'
import { SUPPLY_TYPES } from '../../domain/supply-type'

/** Tope de los montos del producto (igual al `validate.max` del modelo para ProPrice). */
export const PRODUCT_MONEY_MAX = 999999999999.99
/** `pName` es STRING (255). */
export const PRODUCT_NAME_MAX_LENGTH = 255

/**
 * Joi schema for Product validation
 */
export const productSchema = Joi.object({
  pId: Joi.string().allow(null, ''),
  createKey: Joi.string().guid({ version: ['uuidv4'] }).allow(null, '').optional(),
  idStore: Joi.string().allow(null, ''),
  id: Joi.string().allow(null, ''),
  carProId: Joi.string().allow(null, '').optional(),
  sizeId: Joi.string().allow(null, ''),
  colorId: Joi.string().allow(null, ''),
  cId: Joi.string().allow(null, ''),
  dId: Joi.string().allow(null, ''),
  ctId: Joi.string().allow(null, ''),
  fId: Joi.string().allow(null, ''),
  caId: Joi.string().allow(null, ''),
  poPriority: Joi.number().integer().min(0).default(1),
  stock: Joi.number().integer().min(0).default(0),
  manageStock: Joi.boolean().default(true),
  previousStock: Joi.number().integer().min(0).default(0),
  valueDelivery: Joi.number().precision(2).min(0).max(PRODUCT_MONEY_MAX).default(0).allow(null, ''),
  ValueDelivery: Joi.number().precision(2).min(0).max(PRODUCT_MONEY_MAX).default(0).allow(null, ''),
  // Con `pId` la mutación solo alterna el estado de un producto guardado; un alta necesita nombre.
  pName: Joi.when('pId', {
    is: Joi.string().min(1).required(),
    then: Joi.string().max(PRODUCT_NAME_MAX_LENGTH).allow('').optional(),
    otherwise: Joi.string().trim().min(1).max(PRODUCT_NAME_MAX_LENGTH).required().messages({
      'any.required': 'El nombre es obligatorio.', 'string.empty': 'El nombre es obligatorio.', 'string.min': 'El nombre es obligatorio.'
    })
  }),
  tgId: Joi.string().allow(null, ''),
  minStock: Joi.number().integer().min(0).optional(),
  maxStock: Joi.number().integer().min(0).allow(null).optional(),
  pCode: Joi.string().max(100).allow('').optional(),
  ProPrice: Joi.number().precision(2).min(0).max(PRODUCT_MONEY_MAX).default(0.0),
  vat: Joi.number().precision(2).min(0).max(100).default(0.0),
  // null → hereda el default de la tienda (modules/taxes). '' o blancos = null (igual que el cliente).
  taxCode: Joi.alternatives().conditional(Joi.string().trim().valid(''), {
    then: Joi.any().custom(() => null),
    otherwise: Joi.string().trim().valid(...TAX_CODES).allow(null)
  }).optional(),
  priceIncludesTax: Joi.boolean().allow(null).optional(),
  itemType: Joi.string().valid('BIEN', 'SERVICIO').allow(null).optional(),
  supplyType: Joi.string().valid(...SUPPLY_TYPES).allow(null).optional(),
  measureUnit: Joi.string().valid(...MEASURE_UNITS).allow(null).optional(),
  ProDescuento: Joi.number().precision(2).min(0).max(PRODUCT_MONEY_MAX).allow(null, ''),
  ProUniDisponibles: Joi.number().integer().allow(null, ''),
  ProDescription: Joi.string().allow(null, '').optional(),
  pState: Joi.number().valid(1, 0, -1).optional(),
  sTateLogistic: Joi.number().optional(),
  ProProtegido: Joi.number().integer().allow(null, ''),
  ProAssurance: Joi.string().allow(null, ''),
  ProStar: Joi.number().integer().allow(null, ''),
  ProImage: Joi.string().allow(null, ''),
  ProWidth: Joi.number().integer().allow(null, ''),
  ProHeight: Joi.number().allow(null, 0).optional(),
  free: Joi.number().integer().default(0),
  ProLength: Joi.string().default('1').allow(''),
  ProWeight: Joi.string().default('1').allow(''),
  ProQuantity: Joi.number().integer().allow(null, ''),
  ProOutstanding: Joi.number().integer().allow(null, ''),
  ProDelivery: Joi.number().integer().allow(null, ''),
  ProVoltaje: Joi.string().allow(null, ''),
  ProBarCode: Joi.string().min(1).max(50).allow(null, ''),
  createdAt: Joi.date().default(Date.now),
  updatedAt: Joi.date().default(Date.now)
})

/**
 * Edición: valida solo los campos que el usuario cambia desde el formulario.
 * No aplica valores por defecto (un campo ausente no se toca), descarta los campos
 * que el cliente no puede fijar y deja pasar el resto, que el caso de uso filtra.
 */
export const productEditSchema = Joi.object({
  pName: Joi.string().trim().min(1).max(PRODUCT_NAME_MAX_LENGTH),
  ProPrice: productSchema.extract('ProPrice'),
  ProDescuento: productSchema.extract('ProDescuento'),
  ValueDelivery: productSchema.extract('ValueDelivery'),
  ProBarCode: productSchema.extract('ProBarCode'),
  pCode: productSchema.extract('pCode'),
  minStock: productSchema.extract('minStock'),
  maxStock: productSchema.extract('maxStock'),
  supplyType: productSchema.extract('supplyType'),
  measureUnit: productSchema.extract('measureUnit'),
  vat: productSchema.extract('vat'),
  pState: productSchema.extract('pState'),
  // Nunca editables desde el cliente: la tienda sale de la sesión y las fechas las pone el servidor.
  idStore: Joi.any().strip(),
  createdAt: Joi.any().strip(),
  updatedAt: Joi.any().strip()
}).unknown(true)

const FIELD_LABELS: Record<string, string> = {
  pName: 'El nombre',
  ProPrice: 'El precio',
  ProDescuento: 'El precio anterior',
  ValueDelivery: 'El domicilio',
  ProBarCode: 'El código de barras',
  pCode: 'El SKU',
  minStock: 'El stock mínimo',
  maxStock: 'El stock máximo',
  supplyType: 'El tipo de producto',
  measureUnit: 'El tipo de unidad de medida',
  vat: 'El impuesto',
  pState: 'El estado'
}
const reasonFor = (type: string): string => {
  if (type.endsWith('.max')) return 'supera el máximo permitido'
  if (type.endsWith('.min')) return 'es menor al mínimo permitido'
  if (type.endsWith('.integer')) return 'debe ser un número entero'
  if (type.endsWith('.empty')) return 'es obligatorio'

  return 'no es válido'
}

/**
 * Mensaje en español para el primer error de validación de una edición.
 * @param error - Error de Joi.
 * @returns Texto para el usuario.
 */
export const describeProductValidationError = (error: Joi.ValidationError): string => {
  const detail = error.details[0]
  const label = FIELD_LABELS[String(detail?.path?.[0] ?? '')]

  if (!label) return 'Hay un dato del producto que no es válido.'

  return `${label} ${reasonFor(detail.type)}.`
}
