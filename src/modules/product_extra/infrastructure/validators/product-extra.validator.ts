import Joi from 'joi'

import { PRODUCT_MONEY_MAX } from '../../../products/infrastructure/validators/product.validator'

/** Mismos límites que el precio del producto; los decimales de más se redondean a centavos. */
const extraPriceSchema = Joi.number().precision(2).min(0).max(PRODUCT_MONEY_MAX)

/** Edición: solo se valida lo que llega; ausente = sin cambios. */
export const productExtraEditSchema = Joi.object({
  extraName: Joi.string().trim().min(2).max(255).messages({
    'string.base': 'El nombre del complemento no es válido.',
    'string.empty': 'El nombre del complemento es obligatorio.',
    'string.min': 'El nombre del complemento debe tener al menos 2 caracteres.',
    'string.max': 'El nombre del complemento admite máximo 255 caracteres.'
  }),
  extraPrice: extraPriceSchema.messages({
    'number.base': 'El precio del complemento no es válido.',
    'number.min': 'El precio del complemento no puede ser negativo.',
    'number.max': 'El precio del complemento supera el máximo permitido.'
  }),
  stock: Joi.number().integer().min(0).messages({
    'number.base': 'La existencia del complemento no es válida.',
    'number.integer': 'La existencia del complemento debe ser un número entero.',
    'number.min': 'La existencia del complemento no puede ser negativa.'
  })
})

/**
 * Joi schema for validating ProductExtra
 */
export const productExtraSchema = Joi.object({
  // Clave del alta (UUID): se guarda como `exPid`, así repetir el envío no duplica el complemento ni su existencia.
  createKey: Joi.string().guid({ version: ['uuidv4'] }).allow(null, '').optional(),
  extraPrice: extraPriceSchema.messages({
      'number.min': 'El precio no puede ser negativo.',
      'number.max': 'El precio supera el máximo permitido.',
      'number.base': 'extraPrice must be a number',
      'any.required': 'extraPrice is required'
    }).allow(null, 0),

  exState: Joi.number()
    .allow(null, 1)
    .messages({
      'number.base': 'exState must be a number',
      'any.required': 'exState is required'
    }),

  extraName: Joi.string()
    .trim()
    .min(2)
    .max(255)
    .required()
    .messages({
      'string.base': 'extraName must be a string',
      'string.empty': 'extraName is required',
      'string.min': 'extraName must be at least 2 characters long',
      'string.max': 'extraName must be at most 255 characters long'
    }),
  idStore: Joi.string()
    .required()
    .messages({
      'string.base': 'idStore must be a string',
      'string.empty': 'idStore is required',
      'any.required': 'idStore is required'
    }),
  pId: Joi.string()
    .required()
    .messages({
      'string.base': 'pId must be a string',
      'string.empty': 'pId is required',
      'any.required': 'pId is required'
    }),
  manageStock: Joi.boolean()
    .allow(null)
    .messages({
      'boolean.base': 'manageStock must be a boolean'
    }),
  stock: Joi.number()
    .integer()
    .min(0)
    .allow(null)
    .messages({
      'number.base': 'stock must be a number',
      'number.integer': 'stock must be an integer',
      'number.min': 'stock must be at least 0'
    })
})
