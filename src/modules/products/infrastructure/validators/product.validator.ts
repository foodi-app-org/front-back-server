import Joi from 'joi'

import { TAX_CODES } from '@modules/taxes/domain/tax-catalog'

/**
 * Joi schema for Product validation
 */
export const productSchema = Joi.object({
  pId: Joi.string().allow(null, ''),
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
  valueDelivery: Joi.number().precision(2).min(0).default(0).allow(null, ''),
  ValueDelivery: Joi.number().precision(2).min(0).default(0).allow(null, ''),
  pName: Joi.string().allow('').optional(),
  tgId: Joi.string().allow(null, ''),
  minStock: Joi.number().optional(),
  maxStock: Joi.number().optional(),
  pCode: Joi.string().max(100).allow('').optional(),
  ProPrice: Joi.number().precision(2).max(999999999999.99).default(0.0),
  vat: Joi.number().precision(2).min(0).max(100).default(0.0),
  // null → hereda el default de la tienda (modules/taxes). '' o blancos = null (igual que el cliente).
  taxCode: Joi.alternatives().conditional(Joi.string().trim().valid(''), {
    then: Joi.any().custom(() => null),
    otherwise: Joi.string().trim().valid(...TAX_CODES).allow(null)
  }).optional(),
  priceIncludesTax: Joi.boolean().allow(null).optional(),
  itemType: Joi.string().valid('BIEN', 'SERVICIO').allow(null).optional(),
  ProDescuento: Joi.number().precision(2).allow(null, ''),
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
