import Joi from 'joi'

import { END_TIME_PATTERN, START_TIME_PATTERN } from '../../domain/schedule-time'

/**
 * Joi schema to validate ITstoreSchedule input
 */
export const storeScheduleSchema = Joi.object({
  schId: Joi.string().uuid().optional(),
  id: Joi.string().optional(),
  idStore: Joi.string().required().messages({
    'any.required': 'idStore is required',
    'string.base': 'idStore must be a string'
  }),
  schDay: Joi.number().integer().min(0).max(6).required().messages({
    'any.required': 'schDay is required',
    'number.base': 'schDay must be a number between 0 and 6'
  }),
  schHoSta: Joi.string()
    .pattern(START_TIME_PATTERN)
    .required()
    .messages({
      'any.required': 'schHoSta is required',
      'string.pattern.base': 'schHoSta must be in HH:mm or HH:mm:ss format'
    }),
  schHoEnd: Joi.string()
    .pattern(END_TIME_PATTERN)
    .required()
    .messages({
      'any.required': 'schHoEnd is required',
      'string.pattern.base': 'schHoEnd must be in HH:mm, HH:mm:ss or 24:00 format'
    }),
  schState: Joi.number().valid(0, 1).required().messages({
    'any.required': 'schState is required'
  })
})
