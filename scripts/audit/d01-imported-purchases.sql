-- D-01 · Diagnóstico de SOLO LECTURA: facturas de compra registradas por la importación masiva ANTES de la corrección.
-- Antes de D-01 el importador enviaba las líneas SIN código de impuesto (taxCode NULL). Después de la corrección toda
-- línea importada lleva un código explícito (también «Excluido de IVA», «IVA exento», «No gravado»).
-- No recalcula impuestos ni asume que un impuesto cero es un error: clasifica para revisión humana con la factura física.
-- Parámetros: {{T}} = prefijo de tablas del comercio (p. ej. "tenant_<idStore>."), :store = idStore.
-- SQL plano (no ORM): es una consulta de diagnóstico ad hoc sobre varias tablas, ejecutada en solo lectura.
SELECT
  i."id"            AS "invoiceId",
  i."number"        AS "number",
  i."docKind"       AS "docKind",
  COALESCE(i."docPrefix", '') || i."docNumber" AS "document",
  i."issueDate"     AS "issueDate",
  i."thirdPartyId"  AS "thirdPartyId",
  i."subtotalMinor" AS "subtotalMinor",
  i."taxMinor"      AS "taxMinor",
  i."totalMinor"    AS "totalMinor",
  i."paidMinor"     AS "paidMinor",
  (SELECT COUNT(l."id") FROM "{{T}}supplier_invoice_lines" l WHERE l."invoiceId" = i."id" AND l."taxCode" IS NULL) AS "linesWithoutTax",
  p."vatResponsible" AS "supplierVatResponsible",
  CASE
    WHEN p."id" IS NULL THEN 'SIN_PERFIL_TRIBUTARIO'
    WHEN p."vatResponsible" = 1 OR p."vatResponsible" = TRUE THEN 'REVISAR_CONTRA_FACTURA'
    ELSE 'PROVEEDOR_NO_RESPONSABLE'
  END AS "classification"
FROM "{{T}}supplier_invoices" i
LEFT JOIN "{{T}}third_party_tax_profiles" p
  ON p."thirdPartyId" = i."thirdPartyId" AND p."idStore" = i."idStore"
 AND p."validFrom" <= i."issueDate" AND (p."validTo" IS NULL OR p."validTo" >= i."issueDate")
WHERE i."idStore" = :store
  AND i."status" = 'POSTED'
  AND i."notes" LIKE 'Importación masiva %'
  AND EXISTS (SELECT 1 FROM "{{T}}supplier_invoice_lines" l WHERE l."invoiceId" = i."id" AND l."taxCode" IS NULL)
ORDER BY i."issueDate", i."number"
