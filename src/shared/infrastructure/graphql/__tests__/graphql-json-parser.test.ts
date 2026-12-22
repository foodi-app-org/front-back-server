/** @jest-environment node */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'

import { graphqlJsonParser } from '../graphql-json-parser'

/** Un lote del asistente de importación: 500 filas con datos típicos de un catálogo real. */
const batch = (rows: number): string => JSON.stringify({
  query: 'mutation($j: ID!, $r: [ProductImportRowInput!]!) { appendProductImportRows(jobId: $j, rows: $r) { success } }',
  variables: {
    j: 'job',
    r: Array.from({ length: rows }, (_, i) => ({
      rowNumber: i + 2, name: `Arroz Diana Premium bolsa x 500 g referencia ${i}`, barcode: `7702001${String(i).padStart(6, '0')}`,
      sku: `ARR-${String(i).padStart(5, '0')}`, category: 'Granos y abarrotes', salePrice: '4590', unitCost: '3400', quantity: 24,
      supplier: 'Distribuidora Andina de Alimentos SAS', supplierSku: `DA-${i}`, taxCode: 'IVA 5%', purchaseTaxCode: 'IVA 5%', costIncludesTax: 'No'
    }))
  }
})
const post = async (parser: express.RequestHandler, body: string): Promise<{ status: number, rows?: number }> => {
  const app = express()

  app.post('/graphql', parser, (req, res) => { res.json({ rows: req.body.variables.r.length }) })
  const server = http.createServer(app).listen(0)

  try {
    const { port } = server.address() as AddressInfo
    const response = await fetch(`http://127.0.0.1:${port}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })

    return { status: response.status, rows: response.ok ? (await response.json()).rows : undefined }
  } finally {
    server.close()
  }
}

describe('graphqlJsonParser', () => {
  it('acepta un lote completo del asistente de importación (500 filas, > 100 KB)', async () => {
    const body = batch(500)

    expect(Buffer.byteLength(body)).toBeGreaterThan(100 * 1024)
    expect(await post(graphqlJsonParser(), body)).toEqual({ status: 200, rows: 500 })
  })

  it('el parser por defecto de express rechaza ese mismo lote (causa del defecto)', async () => {
    expect((await post(express.json(), batch(500))).status).toBe(413)
  })

  it('sigue rechazando cuerpos desproporcionados', async () => {
    expect((await post(graphqlJsonParser(), batch(12_000))).status).toBe(413)
  })
})
