import express, { type RequestHandler } from 'express'

/**
 * Límite del cuerpo JSON de /graphql. El valor por defecto de express (100 KB) rechazaba con 413 los lotes del
 * asistente de importación (500 filas por llamada ≈ 120–180 KB con datos típicos). 2 MB cubre filas largas sin
 * abrir la puerta a cuerpos arbitrarios; las subidas de archivos van por multipart con su propio límite.
 */
export const GRAPHQL_JSON_LIMIT = '2mb'

export const graphqlJsonParser = (): RequestHandler => express.json({ limit: GRAPHQL_JSON_LIMIT })
