# SPEC — Cumplimiento tributario y financiero de Venty POS

Fecha: 2026-12-01 · Rama auditada: `feat/tax-engine` (back, pkg-hook, pkg-components, admin, `exact-cart-totals` 16.0.0 local).
Fuentes: `docs/audits/AUDIT-BRIEF.md`; informes `docs/audits/research/01` a `06`; `SPEC-IMPUESTOS.md`; `TAREAS.md`; verificación en navegador del orquestador (2026-12-01, local).
Checklist: `docs/checklists/POS-TAX-FINANCIAL-READINESS.md` · Veredicto: `docs/audits/POS-PRODUCTION-READINESS.md`.

Este documento **no declara cumplimiento legal**. Las reglas marcadas PENDIENTE DE VALIDACIÓN LEGAL requieren contador o abogado (§42).

Convención de ids: se conservan los de los informes (ONB, PRF, PRD, MUL, MON, DSC, PAY, DEP, TIP, TBL, REF, CON, ACC, INV, RPT, DIAN, DAT, ARC, SEC, UX) y los de `TAREAS.md` (TAX-*, SEC-01, D-01, T-01). Si dos ids describen el mismo defecto se citan juntos (`TBL-9/CON-7`).

---

## 1. Resumen ejecutivo

- El motor fiscal (`exact-cart-totals` 16, cálculo por línea, snapshot inmutable, `sale_tax_lines`, asiento versionado, reversión en devoluciones, reporte `/finance/taxes`) **funciona de extremo a extremo para INC 8 % incluido**: venta T-51033020 de $899 → base 832,41, INC 66,59, asiento Dr 1345 899 / Cr 4135 832,41 / Cr 2495 66,59; reporte y panel de mesa cuadran (verificado en navegador). Los casos 1, 2, 3, 6 y 7 cuadran al centavo (informe 03).
- **Bloqueos P0 (4 consolidados):**
  1. Sin documento equivalente electrónico tiquete POS ni factura electrónica (DIAN-1/DIAN-2/DAT-7/ACC-5). Obligatorio para todos desde el 1-jul-2024 (Res. 227/2025, art. 1.5.1.3.3.1).
  2. Sin numeración autorizada (DIAN-3, ONB-10).
  3. Sin notas de ajuste (DIAN-4).
  4. `exact-cart-totals@16.0.0` no existe en npm; `npm ci` falla con ETARGET en back, pkg-hook y admin (DEP-1..4, ARC-8).
- **P1 relevantes:** doble cobro de pedidos pendientes (TBL-9/CON-7), checkout bloqueado con bolsa (DSC-3), productos sin clasificar heredan IVA 19 % en silencio (PRD-19), sin responsabilidades RUT ni franquicia (ONB-6/7/8), multiactividad (MUL-1/2), reportes por día UTC (RPT-5/6), KPI de ingreso con impuesto (ACC-1), sin compras, costo ni IVA descontable (INV-1/ACC-8, ACC-6/INV-8), cambios fiscales de producto sin permiso ni auditoría (SEC-4, DAT-9), propina no capturable en el POS (TIP-1), motor sin commit (DEP-5).
- **Conteo consolidado tras deduplicar:** P0 4 · P1 29 · P2 57 · P3 45 (135). Método en §2.
- **Veredicto:** ninguna modalidad es APTA para emitir el documento fiscal. Las mejor cubiertas (restaurante INC, bar, servicios) quedan, a lo sumo, APTA CON RESTRICCIONES como POS operativo junto a un facturador externo, sujeto a validación legal y a resolver DEP.

## 2. Estado actual

| Área | Estado | Evidencia principal |
|---|---|---|
| Motor de cálculo | CUMPLE (casos 1-3, 6, 7, 15/15 tests) | Informe 03 |
| Snapshot y desglose | CUMPLE | DAT-5, DAT-6, DAT-10; TAX-2.3 |
| Contabilidad de ingresos y caja | CUMPLE (categoría 3 de 4) | Informe 05: diario cuadra 86.130.700 = 86.130.700 |
| Devoluciones con impuesto | CUMPLE PARCIALMENTE (sin nota fiscal) | REF-2, REF-12, DIAN-4 |
| Perfil fiscal | CUMPLE PARCIALMENTE | ONB-6/7/8/13/15 |
| Clasificación de productos | CUMPLE PARCIALMENTE | PRD-19, MUL-1/2 |
| Pagos | CUMPLE PARCIALMENTE (un pago por venta) | PAY-3, PAY-6 |
| Compras, costo, inventario valorizado | NO IMPLEMENTADO | INV-1..12 |
| Reportes | CUMPLE PARCIALMENTE | RPT-3/5/6/11 |
| Documento fiscal DIAN | NO IMPLEMENTADO | DIAN-1..5 |
| Build reproducible | NO CUMPLE | DEP-1..5 |

Método de conteo: se toman las filas con estado distinto de CUMPLE/OK/N/A de los 6 informes; se fusionan las que describen el mismo defecto y se asigna la gravedad mayor. Fusiones principales: DIAN-1/DIAN-2/DAT-7/ACC-5 (+DIAN-10); DIAN-3/ONB-10; DEP-1..4/ARC-8; ONB-7/DIAN-6 (la parte de DV de DIAN-6 es falso positivo: ONB-2 verifica el DV en servidor); ONB-15/PRF-13; DIAN-5/SEC-9; DAT-9/SEC-6/PRF-9; SEC-4/UX-13/PRF-10; ACC-6/INV-8; INV-1/ACC-8/INV-4; ACC-11/PAY-6; INV-3/INV-11; ACC-4/INV-10; RPT-5/RPT-6; ONB-13/PRF-7/PRF-8/DAT-1; PRF-11/TBL-2; PRD-3/PRD-5/DSC-11; PRD-10/DSC-10; MUL-3/MUL-4; DSC-5/DSC-6; TIP-7/ACC-10; TIP-12/REF-14; TBL-4/CON-18; TBL-5/CON-17; RPT-1/RPT-12/DIAN-9/ARC-2/DAT-14; RPT-3/RPT-7; DAT-5/DIAN-8; TBL-8/CON-14; TBL-10/ARC-7/UX-12; CON-12/ARC-11; MON-8/PAY-2. Recalificaciones: TIP-1 P2→P1 (impide el caso 9 de extremo a extremo); UX-9 P3→P1 (el ticket con NIT y desglose puede confundirse con el documento fiscal mientras no exista el DEE).

## 3. Alcance

Incluido: secciones 3 a 23 del brief sobre los repos `front-back-server`, `front-admin-storev2`, `pkg-hook`, `pkg-components` y `exact-cart-totals`. Venta a consumidor final en Colombia (COP).
Excluido: transmisión real a la DIAN, publicación de paquetes, despliegue, migraciones destructivas, multimoneda, retenciones practicadas por el comercio como agente retenedor, nómina.

## 4. Actividades soportadas

(Informe 02, tabla de actividades; «soportada» = el default del perfil produce el impuesto esperado sin clasificar producto a producto.)

| Actividad | CIIU | Default | Nota |
|---|---|---|---|
| Restaurante responsable de INC | 5611 | INC_8 | Verificado E2E ($899) |
| Cafetería | 5613 | INC_8 | Ver MUL-2 para empacados |
| Bar | 5630 | INC_8 | Restaurante y bar integral al 8 % (art. 512-12) |
| Ropa | 4771 | IVA_19 | Días sin IVA fuera de alcance |
| Ferretería | 4752 | IVA_19 | Sin granel (PRD-8) |

## 5. Actividades parciales

| Actividad | Restricción | Ids |
|---|---|---|
| Restaurante no responsable de INC | Configurar `taxDefaultCode=NO_GRAVADO` a mano; el sistema no captura la responsabilidad RUT | ONB-7 |
| Restaurante en franquicia | Configurar `taxDefaultCode=IVA_19` a mano | ONB-8 |
| Discoteca | Cover/entrada como producto INC_8 (art. 512-11); PENDIENTE DE VALIDACIÓN LEGAL | PRD-7 |
| Heladería | Sin CIIU 1053; usar 5613/5619 | ONB-5, MUL-2 |
| Supermercado / minimercado | Exige clasificar todo el catálogo; sin granel; checkout bloqueado con bolsa | PRD-19, PRD-8, DSC-3 |
| Tienda de barrio | Bien si es no responsable de IVA; si es responsable, igual que supermercado | PRD-19 |
| Farmacia, tecnología | Exige clasificar excluidos | PRD-19 |
| Peluquería, barbería, salón | IVA_19 correcto; sin tipo servicio | PRD-7 |

## 6. Actividades no soportadas

| Actividad | Motivo | Ids |
|---|---|---|
| Panadería | CIIU 1081 → IVA_19; consumo en sitio vs. para llevar (art. 426) | MUL-2, ONB-5 |
| Fruver | Default IVA_19 erróneo; sin venta por peso | PRD-8, PRD-19 |
| Veterinaria (7500), repuestos (4530), mayorista (46xx), hotel (5511), servicios profesionales (69xx-70xx) | CIIU fuera del catálogo (36 códigos) | ONB-5 |
| Hotel | Además: alojamiento + restaurante = multiactividad | MUL-1 |
| Comercio mixto | Solo se usa el CIIU principal | MUL-1..5 |
| Productor/importador de ultraprocesados | Sin IBUA/ICUI ni rol en la cadena | ONB-9, PRF-5 |
| Venta a crédito / mayorista con retenciones | Sin CxC ni retenciones | ACC-15, PAY-7 |

## 7. Marco normativo

Resumen de informe 01 (fuentes oficiales DIAN; fecha de corte 2026-12-01):
- IVA: arts. 420, 421, 424, 426 (restaurante excluido de IVA, franquicia gravada), 437 par. 3 (no responsables), 447 y 454 (base y descuentos), 468 y 468-1 (19 % y 5 %), 477 (exentos), 484 (devoluciones con tarifa histórica en el período de la devolución). VALIDADO-OFICIAL.
- INC: arts. 512-1, 512-9 (base = precio total de consumo; propina fuera; domicilio dentro, Oficio 904106/2022), 512-11, 512-12, 512-13 (no responsables solo personas naturales < 3.500 UVT), 512-15 (bolsas, $73 en 2026). SIMPLE: arts. 907, 908, 915 (el restaurante SIMPLE **sí** discrimina INC 8 %).
- IBUA (513-1..5) e ICUI (513-6..13): responsables productor/importador; el minorista **no** los recauda.
- Documento equivalente electrónico tiquete POS: Res. DIAN 227/2025 (compila la 165/2023), obligatorio para todos desde 1-jul-2024; contenido mínimo art. 1.5.1.3.2.4; notas de ajuste art. 1.5.1.3.2.7; contingencia 48 h. ET 616-1 par. 2 (tope 5 UVT, en tensión con la Res. 227).
- Redondeo: DUR 1625 art. 1.3.1.1.1 (IVA aproximable a $10, facultativo); tolerancia del validador ±$5 en IVA; half-even (NTC 3711).
- Ley 1480 art. 26: precio exhibido con impuestos incluidos. Ley 1935/2018: propina voluntaria, sugerida ≤ 10 % (texto oficial PENDIENTE).
- UVT 2026: $52.374. Reformas en trámite (PL 477/2026, PL 454/2026) sin efecto jurídico al corte.

## 8. Matriz tributaria

| Tributo | Aplica al POS | Código DIAN | Estado legal (01) | Soporte en Venty |
|---|---|---|---|---|
| IVA 19 % | Comercio; restaurante en franquicia | 01 | VALIDADO | `IVA_19` (franquicia: manual, ONB-8) |
| IVA 5 % | Bienes art. 468-1 | 01 | VALIDADO | `IVA_5`; clasificación por partida a cargo del comercio |
| IVA exento 0 % | Bienes art. 477 | 01 (0 %) | VALIDADO; reventa por minorista PENDIENTE | `IVA_EXENTO`, distinto de excluido (PRD-14) |
| Excluido | Art. 424; restaurante bajo 426 | — | VALIDADO | `IVA_EXCLUIDO` |
| No responsable de IVA | Persona natural < 3.500 UVT | — | VALIDADO | Régimen `NO_RESPONSABLE_IVA` → IVA pasa a `NO_GRAVADO`; INC se mantiene (decisión implementada) |
| INC 8 % restaurante/bar | Sí | 04 | VALIDADO | `INC_8`, verificado E2E |
| INC no responsable | Persona natural, 1 establecimiento | — | VALIDADO | Manual `NO_GRAVADO` (ONB-7) |
| INC bolsas | Sí, responsable de IVA | 22 | VALIDADO (PDF $73 por confirmar) | `INC_BOLSA` PER_UNIT; front no la excluye del descuento (DSC-3); no se separa en contabilidad (ACC-7) |
| IBUA / ICUI | No (minorista) | 34 / 35 | VALIDADO | No se recauda: correcto para minorista; productor no soportado (ONB-9) |
| Licores/cigarrillos departamental | No (minorista) | 02/08/32 | PENDIENTE | No se recauda |
| ICA | Periódico, no va al consumidor | 03 | PENDIENTE | No existe provisión (ONB-12) |
| ReteICA / Retefuente / ReteIVA | Lo sufre el comercio | 07 / 06 / 05 | ReteIVA VALIDADO; resto PENDIENTE | No modelado (PAY-7) |
| SIMPLE | Régimen | — | VALIDADO | Mezclado con responsabilidad de IVA en un campo (ONB-6) |
| GMF | Gasto bancario | — | VALIDADO | No modelado (fuera del POS) |

## 9. Requisitos funcionales

- RF-1 Calcular por línea IVA/INC/bolsa con precio incluido o excluido y vigencias (existe).
- RF-2 Resolver el impuesto: producto → categoría → contexto → tienda → responsabilidad RUT → actividad (CIIU) (parcial; faltan categoría, contexto y RUT).
- RF-3 Congelar snapshot por línea y por tarifa al cobrar (existe).
- RF-4 Emitir documento equivalente POS electrónico o factura electrónica por venta, con numeración autorizada, CUDE/CUFE, QR y XML (falta).
- RF-5 Emitir nota de ajuste por devolución o anulación referenciando el CUDE (falta).
- RF-6 Capturar el perfil RUT: régimen de renta, responsabilidades, franquicia, rol en la cadena, obligación de facturar, resolución (falta).
- RF-7 Propina voluntaria editable, sugerida ≤ 10 %, fuera de base (falta captura, TIP-1).
- RF-8 Pagos mixtos con redondeo solo en el tramo de efectivo (falta, PAY-3).
- RF-9 Compras con IVA descontable/no descontable, costo promedio y costo de ventas (falta).
- RF-10 Reporte auxiliar de impuestos conciliado con 2408/2495 y separado por bolsa (parcial, RPT-11).
- RF-11 Auditoría de todo cambio fiscal (tienda, perfil legal, producto) con actor (parcial).

## 10. Requisitos no funcionales

- RNF-1 Exactitud: enteros minor (BigInt) en el motor; cero `parseFloat`/`toFixed` en rutas de dinero (MON-3).
- RNF-2 Inmutabilidad: ventas, snapshot y asientos nunca se editan ni recalculan.
- RNF-3 Idempotencia: venta, pago, devolución, asiento y documento fiscal por clave única.
- RNF-4 Atomicidad: venta, desglose, pago y asiento en una transacción (CON-13 OK); documento fiscal vía outbox.
- RNF-5 Aislamiento tenant: el tenant sale de la sesión (SEC-1 OK).
- RNF-6 Reproducibilidad del build: dependencias publicadas y lock coherente (DEP).
- RNF-7 Paridad Postgres/SQLite probada (T-01, CON-18).
- RNF-8 Zona horaria America/Bogota en todo corte por día (RPT-5).

## 11. Reglas de negocio

1. El back es la autoridad; el front solo previsualiza (ARC-6 OK).
2. Precio exhibido incluye impuestos por defecto (Ley 1480 art. 26).
3. `taxEnabled=false` por defecto: nada cambia hasta activarlo (decisión implementada).
4. Restaurante (CIIU 56) → `INC_8`, incluso con régimen `NO_RESPONSABLE_IVA`, porque esa no responsabilidad es de IVA (decisión implementada). La no responsabilidad de INC (art. 512-13) se expresará con la responsabilidad RUT (ONB-7); hoy es manual.
5. Franquicia → IVA 19 % (art. 426 par.).
6. Persona jurídica nunca es no responsable de IVA ni de INC (arts. 437 par. 3 y 512-13). Hoy no se valida (ONB-14).
7. Base = neto tras descuentos incondicionados (art. 454). Descuento condicionado no reduce base (DSC-4, no modelado). En INC: PENDIENTE DE VALIDACIÓN LEGAL.
8. La propina nunca es base (art. 512-9); en IVA (franquicia): PENDIENTE.
9. Domicilio propio gravado con el impuesto por defecto de la tienda, siempre incluido; terceros nunca (TAX-H5, implementado; Oficio 904106/2022).
10. Devolución con la tarifa del snapshot y en el período en que ocurre (art. 484).
11. IBUA/ICUI no se cobran como tributo por el minorista.
12. Redondeo de efectivo solo hacia abajo, con consentimiento, sin tocar base ni impuesto y nunca a 0.
13. El CIIU sugiere; no sustituye la responsabilidad RUT ni la clasificación del producto.
14. ICA, retenciones, renta, SIMPLE y GMF nunca se cobran al consumidor.

## 12. Fórmulas

Verificadas en informe 03 (`tax.ts:47-60`, `cart-totals.ts:131-157`, `money.ts:7-62`). `r` = tasa en millonésimas (19 % = 190.000); montos en minor (centavos, BigInt).

- Bruto de línea: `g = precio × q` (+ extras de la línea, que heredan su impuesto).
- Descuento global: reparto proporcional por **mayor residuo** sobre la base descontable (excluye cortesías e impuesto PER_UNIT incluido); primero producto, luego extras.
- Neto de línea: `N = g − descuento asignado`.
- Incluido: `base = round(N × 10⁶ / (10⁶ + r))`; `impuesto = N − base` (el total de la línea nunca se desvía del precio exhibido).
- Excluido: `impuesto = round(N × r / 10⁶)`; total = `N + impuesto`.
- Por unidad (bolsa): `impuesto = amountPerUnit × q`, no descontable.
- Resumen por tarifa: suma de líneas por `(code, kind, rate)` → `sale_tax_lines`.
- Devolución: proporción acumulada telescópica del `taxMinor` del snapshot (`refund-math.ts:54-78`): la suma de parciales = devolución total, sin residuos.
- Ejemplo verificado (caso 7): líneas netas 9.720/10.710/9.450/9.000/9.000 → impuestos 720/1.710/450/0/0; base 45.000; total 47.880.

## 13. Política de redondeo

- **Fiscal:** half-up a 2 decimales **por línea**. Diferencias medidas frente a un cálculo por documento: 3×1.000 IVA19 en 1 línea (q=3) vs. 3 líneas → 0,01; 7×990 → 0,02. Dentro de la tolerancia DIAN (±$5 IVA, ±2,00 montos). El validador DIAN usa half-even: documentar en el XML y reportar diferencias en `PayableRoundingAmount` (MON-6).
- **Residuos:** deterministas en totales (caso 7 invertido = idéntico). El desempate del reparto depende del orden de entrada en el motor y de `lineId` en devoluciones (MON-7, P3): unificar desempate por `shoppingCartId`.
- **Entradas:** NaN, Infinity, negativos, notación inválida → rechazo. `"0.001"` con `half-up` se acepta y queda en 0 (MON-9): usar `reject` para precios.
- **Efectivo:** unidad $50 (`unitMinor=5000`), regla DOWN con consentimiento por venta; diferencia a Dr 5395 (`CASH_ROUNDING`), ingreso e impuesto por el neto completo (PAY-9); devolución lo revierte. El motor devuelve payable 0 para $1/$30/$49; el back lo bloquea (`CASH_ROUNDING_TO_ZERO`) y el front también (PAY-11). Pérdida acotada a $49,99 por venta sin tope por turno (PAY-12). El front rechaza la política DOWN que el back admite (PAY-13). Respaldo legal del redondeo del total: PENDIENTE (01 §5.5).
- **Aproximación del IVA a $10:** facultativa (DUR 1.3.1.1.1); descartada en `TAREAS.md`.
- **Visual:** solo formateo (`numberFormat`); nunca afecta el cálculo (MON-4).

## 14. Arquitectura propuesta

Principio: reutilizar antes de crear. Un solo motor (`exact-cart-totals`) y un solo resolvedor puro.

Se reutiliza:
- `exact-cart-totals` 16: cálculo, `computePersistedSaleTotals`. Mover allí `resolveLineTax` y `activityFromCiiu` puros para eliminar la réplica de pkg-hook y admin (ARC-1).
- Catálogo fiscal en código con vigencias (`taxes/domain/tax-catalog.ts`): suficiente mientras los cambios sean por ley (DAT-3). Añadir `family` y `dianCode` congelados al snapshot (DAT-5).
- Snapshot: `product_models_sold.tax*`, `status_orders.taxEngineVersion/taxIncludedTotal/taxAddedTotal/taxDelivery*`, `sale_tax_lines`.
- `public.economic_activities` + `store_economic_activities` (`isPrimary`): base del default por actividad; añadir `economic_activities.taxActivity` en BD (sustituye la regla "división 56" en código) y `eaId` en categoría/línea (MUL-3/5).
- `app_configurations` + `app_configuration_events`: preferencias fiscales y su auditoría (ya existen); el patrón se replica para producto.
- `journal_entries` / ledger con hash, `reversalOf`, conceptos → cuentas por tenant: toda nueva operación (liquidación de tarjetas, compras, costo, pago de propinas) entra como concepto + regla de asiento.
- `sale_refunds` / `sale_refund_items` con tax split; `sale_cancellation_operations.fiscalDocumentReference/fiscalStatus` (hoy `NOT_EVALUATED`): se conectan al documento fiscal.
- Kardex (`stock_history`/`inventory_reservations`): se añade costo, no se reemplaza.

Entidades nuevas (justificación):
- **Perfil RUT versionado** — `store_tax_profile_versions(idStore, incomeRegime, isFranchise, supplyRole[], invoicingObligation, effectiveFrom, effectiveTo, actorId, reason)` + `store_tax_responsibilities(idStore, rutCode, validFrom, validTo)`. Motivo: hoy un campo mezcla renta e IVA (ONB-6), no hay responsabilidades (ONB-7), franquicia (ONB-8) ni vigencia (ONB-13, PRF-8); `app_configuration_events` registra cambios pero no permite consultar "qué regía en la fecha X" sin reprocesar eventos, y `store_legal_profiles` se sobrescribe.
- **`fiscal_documents`** (+ `fiscal_numbering_ranges`, `fiscal_outbox`) — motivo: no hay dónde guardar consecutivo, CUDE/CUFE, XML, QR, estado y respuesta del proveedor; la venta no puede cargar ese ciclo de vida (§19) y el consecutivo exige asignación atómica sin huecos (DIAN-1..5). Se integra por puerto `FiscalDocumentPort` con adaptador del proveedor tecnológico.
- **Compras** — `suppliers` (o maestro de terceros unificado, INV-2), `purchases`, `purchase_lines(taxCode, base, tax, deductible)`. Motivo: sin compras no hay IVA descontable (caso 15), CxP coherente (ACC-16) ni costo. Reemplaza el schema muerto `bills.gql`/`suppliers.gql`.
- **Costos** — `unitCostMinor` en movimientos de RESTOCK y en `product_models_sold`; costo promedio ponderado en el producto; `recipes` para restaurante (INV-9). Motivo: sin costo congelado no hay costo de ventas reproducible (INV-11).
- **`product_tax_events`** — mismo esquema que `app_configuration_events` (anterior, nuevo, actor, correlationId) pero clave por producto. Motivo: `app_configuration_events` se indexa por componente de configuración, no por entidad de catálogo (DAT-9).

No se crean `tax_rates` en BD (catálogo en código, aceptable) ni `store_tax_profiles` paralela a `app_configurations` para las preferencias.

## 15. Entidades

| Entidad | Existe | Cambio |
|---|---|---|
| `products.taxCode/priceIncludesTax` | Sí | + `taxClassificationStatus`, `itemType`, `unitOfMeasure`, `eaId` (P2) |
| `category_products` | Sí | + `taxCode`, `eaId` (MUL-5) |
| `product_extra` | Sí | + `taxCode` nullable (PRD-3) |
| `product_models_sold` | Sí | + `family`, `dianCode`, `eaId`, `unitCostMinor` |
| `sale_tax_lines` | Sí | + `eaId`; FK física (DAT-13); índice en modelo (DAT-12) |
| `orders_statuses.tip/valueDelivery/change` | Sí (INTEGER) | DECIMAL(14,2) o minor BIGINT (MON-8) |
| `sale_payments` | Sí | N pagos por venta (PAY-3); referencia de autorización (PAY-5) |
| `store_tax_profile_versions`, `store_tax_responsibilities` | No | Nuevas |
| `fiscal_documents`, `fiscal_numbering_ranges`, `fiscal_outbox` | No | Nuevas |
| `purchases`, `purchase_lines`, `suppliers` | No | Nuevas |
| `recipes` | No | Nueva |
| `product_tax_events` | No | Nueva |

## 16. Flujos

Venta (actual + propuesto):
1. Front arma carrito y previsualiza con el motor.
2. Back, en una transacción: bloquea productos por `pId`, lee precio del catálogo, carga el perfil (pasar `tx`, ARC-11), resuelve impuesto por línea, calcula con el motor, compara con `totalProductsPrice` en centavos, persiste venta + snapshot + `sale_tax_lines` + pago(s) + asiento.
3. Propuesto: en la misma transacción, reserva consecutivo y crea `fiscal_documents` en `PENDING` + fila en `fiscal_outbox`.
4. Post-commit: el worker transmite al proveedor; el ticket imprime CUDE/QR cuando existe, o leyenda de contingencia.

Devolución: solicitud → reparto base/impuesto desde snapshot → efectivo `COMPLETED` o externa `PENDING_EXTERNAL` → asiento Dr 4175 + Dr 2408/2495 al confirmar → (propuesto) nota de ajuste vía outbox. Propuesto: pasivo 2810 al aprobar una externa (ACC-13).

Cambio fiscal: dueño cambia preferencia/perfil → evento con actor → rige para ventas nuevas (o desde `effectiveFrom`) → mesas abiertas se revalidan en `settle` (TBL-2).

## 17. Ciclo de vida de la venta

```mermaid
stateDiagram-v2
  [*] --> Carrito
  Carrito --> MesaAbierta: addItems (reserva stock)
  Carrito --> PedidoPendiente: lista de espera (reserva)
  MesaAbierta --> Concluida: settle (consume reserva, revalida precio e impuesto)
  PedidoPendiente --> Concluida: complete (bloquea fila, 1 sola vez — TBL-9)
  Carrito --> Concluida: registerSalesStore
  MesaAbierta --> Cancelada: cancel (libera)
  PedidoPendiente --> Cancelada: cancel/remove (libera)
  Concluida --> ParcialmenteDevuelta: devolución SELECTED
  ParcialmenteDevuelta --> ParcialmenteDevuelta: devolución sucesiva
  Concluida --> TotalmenteDevuelta: FULL_REMAINING / cancelación pagada
  ParcialmenteDevuelta --> TotalmenteDevuelta
  Concluida --> [*]
```
`idStatus` sigue en CONCLUIDA (operativo); `settlement.state` refleja lo financiero (REF-13). Una venta concluida nunca se borra ni se edita; la mutación legacy `changePPStateOrder` debe retirarse (REF-1).

## 18. Ciclo de vida de la devolución

```mermaid
stateDiagram-v2
  [*] --> Solicitada
  Solicitada --> Completada: efectivo (REFUND_CASH en sesión activa)
  Solicitada --> PendienteExterna: tarjeta/transferencia
  PendienteExterna --> Completada: confirmExternal (4 ojos, idempotente)
  PendienteExterna --> Retirada: withdraw
  Completada --> [*]
  Retirada --> [*]
```
Asiento y reversión de impuesto al pasar a Completada con `accountingDate = confirmedAt` (REF-8). Propuesto: nota de ajuste al pasar a Completada (o al aprobar, según decida el contador, REF-3) y pasivo 2810 en PendienteExterna. Historial de transiciones en `sale_refund_events` (REF-7).

## 19. Ciclo de vida del documento fiscal (propuesto)

```mermaid
stateDiagram-v2
  [*] --> Pendiente: venta confirmada (consecutivo asignado en la tx)
  Pendiente --> Enviado: worker transmite al proveedor
  Enviado --> Aceptado: CUDE validado por la DIAN
  Enviado --> Rechazado: error de validación
  Rechazado --> Pendiente: corrección de datos (mismo consecutivo si la norma lo permite; si no, nuevo + anulación)
  Pendiente --> Contingencia: proveedor o DIAN caídos
  Contingencia --> Enviado: transmisión ≤ 48 h
  Aceptado --> Ajustado: nota de ajuste (devolución/anulación)
  Aceptado --> [*]
```
Reglas: idempotencia por `(idStore, saleId, type)` y por consecutivo; reintento con backoff; webhook duplicado no cambia el estado final; el número anulado no se reutiliza; no hay nota de ajuste sobre nota de ajuste.

## 20. Resolución de reglas

`resolveLineTax(product, storeProfile, date)` (puro):
1. `product.taxCode` (confirmado) → 2. `category.taxCode` (propuesto) → 3. regla por contexto EN_SITIO/PARA_LLEVAR/DOMICILIO (propuesto, MUL-2) → 4. `taxDefaultCode` de la tienda → 5. actividad (`taxActivity` o CIIU principal; propuesto: CIIU de la línea vía `eaId`) + responsabilidades RUT → 6. sin default → `TaxResolutionError` (venta rechazada).
Ajustes: no responsable de IVA convierte códigos IVA en `NO_GRAVADO`; no responsable de INC (propuesto) convierte INC en `NO_GRAVADO`; franquicia con CIIU 56 → `IVA_19`. Tasa por fecha civil de Bogotá (`rateAt`). Código sin tasa vigente → rechazo (PRD-18: añadir aviso previo).

## 21. Jerarquía

Producto > categoría > contexto > tienda (`taxDefaultCode`) > actividad (CIIU línea > CIIU principal) > régimen/responsabilidades. Hoy existen 1, 4 y 5 (solo principal). El régimen es un modificador, no un nivel. Los extras heredan de la línea salvo `product_extra.taxCode` explícito (propuesto).

## 22. GraphQL

- Montos nuevos de impuesto como scalar `Money` (string decimal); migración gradual de los Float (ARC-3, D-01).
- Inputs de venta sin campos fiscales (SEC-2 OK); retirar `ProPrice`, `totalExtra` e `idStore` de los args (SEC-1/2).
- Añadir `tip: String` a `registerSalesStore` (TIP-1) y `payments: [SalePaymentInput!]` (PAY-3).
- Nuevas: `updateStoreLegalProfile` (dueño, con evento), `taxProfileImpact`, `unclassifiedProducts`, `fiscalDocument(saleId)`.
- Retirar `src/api/lib` (`bills.gql`, `Iva.gql`, `getAllSalesStore*` legados, `changePPStateOrder`) y corregir `"main"` (DIAN-9/ARC-2/RPT-12).

## 23. Caché

`taxCategories` pasa de `cache-first` a `cache-and-network` con refresco al enfocar o diario; `storeTaxProfile` se invalida al cambiar la configuración (ARC-4). El panel de mesa se rotula "estimado" (UX-12).

## 24. Suscripciones

Publicación post-commit en memoria; se pierde si el proceso cae (TBL-8/CON-14). Propuesto: outbox para eventos de venta, mesa, devolución (`SALE_REFUNDED`, REF-11) y cambio de perfil fiscal; el cliente refetch al reconectar. Ningún monto viaja solo por suscripción: el cliente consulta.

## 25. Seguridad

- Tenant desde la sesión (SEC-1 OK); deny by default.
- Configuración fiscal solo propietario (SEC-3 OK). `taxCode` de producto: hoy cualquiera con `products:update` (SEC-4) → permiso `products:tax` o propietario.
- Auditoría de producto y perfil legal (DAT-9).
- Permisos de caja desactivados por defecto (SEC-01 de TAREAS) → activar antes de multiusuario.
- Credenciales del proveedor DIAN en vault/KMS por tenant, nunca en `app_configurations` (SEC-8); `.env` versionado en el back debe salir de git.

## 26. Concurrencia

Correcto: doble clic, reintento, timeout, mesa (agregar, cobrar, unir, trasladar), devolución concurrente, confirmación externa duplicada, fallo parcial (CON-1..13). Defectos: doble `complete` de pedido pendiente (TBL-9/CON-7, P1); UNIQUE `pCodeRef` omitido con warning en tenants con duplicados (TBL-5/CON-17); todos los tests en SQLite (TBL-4/CON-18). Propuesto: consecutivo fiscal con `SELECT … FOR UPDATE` dentro de la tx; perfil leído con el `tx` de la venta.

## 27. Contabilidad

Categoría 3 de 4 (informe 05). Asientos por concepto → cuenta configurable por tenant (semilla PUC). Venta v1: Cr 4135 base + Cr 2408/2495 impuesto; propina Cr 2380; domicilio propio Cr 4235, terceros Cr 2335; redondeo Dr 5395. Pendiente: liquidación de tarjetas (Dr 1110 + Dr 5305 / Cr 1345; ReteIVA a 1355), compras y CxP, costo de ventas (Dr 6135 / Cr 1435), pago de propinas (Dr 2380), pasivo de devoluciones pendientes (2810), 4175 con `normalSide=DEBIT`, `TAX_PAYABLE_BAG`, tercero en líneas (ACC-18), apertura y replay, cierre de período, P&G. Cuentas 2495 (INC), 2815/2380 (propina) PENDIENTES de contador.

## 28. Facturación electrónica

Roles (06): Venty genera el documento, numera, guarda CUDE/XML/estado, emite notas y opera contingencia; el **proveedor tecnológico** firma, transmite y custodia; el **comercio** se habilita, pide resolución, elige proveedor y declara. Diseño: módulo `fiscal_documents` con `FiscalDocumentPort` (emitir, ajustar, consultar estado) y adaptador por proveedor; `sale_tax_lines` ya alimenta TaxTotal (01/04/22) (DIAN-8). Requisitos del art. 1.5.1.3.2.4: denominación, NIT, discriminación por tributo y tarifa, consecutivo autorizado, fechas de generación/expedición, CUDE-SHA384, QR, firma, software. Adquirente consumidor final `222222222222` o identificado (DIAN-7). Tope de 5 UVT del tiquete POS: PENDIENTE (§42). Mientras no exista: el ticket se rotula "documento no fiscal" (UX-9) y el comercio usa un facturador externo.

## 29. Onboarding

Alta atómica (tienda + perfil legal en una transacción, ONB-14). Captura: persona, NIT+DV (OK), razón social y nombre comercial (ONB-4), CIIU principal y secundarios desde catálogo completo (ONB-5), régimen de renta, responsabilidades RUT, franquicia, rol en la cadena, obligación de facturar y resolución. Validaciones cruzadas: jurídica ⇒ responsable; activar impuestos exige perfil completo, confirmar el default y revisar productos sin clasificar (PRF-3, PRD-19). El CIIU solo sugiere.

## 30. UX

Confirmación con antes/después para `taxEnabled`, `taxActivity` y `taxDefaultCode` (UX-2); vista previa de impacto global (PRF-12); aviso de `vat` legado (UX-6); desglose por tarifa expandible en el cobro (UX-7); "Propina voluntaria" en ticket (TIP-11); "Auxiliar de impuestos generados — no sustituye la declaración" en `/finance/taxes` (UX-11, RPT-11); panel de mesa "estimado" (UX-12); ticket "documento no fiscal" (UX-9); sección Impuesto del producto deshabilitada sin permiso (UX-13).

## 31. Compatibilidad

- Ventas sin `taxEngineVersion` se verifican, contabilizan y devuelven con la regla antigua (sin reversión de impuesto); nunca se recalculan.
- Motor 16 sin `tax` en ninguna línea = salida idéntica a 15.1 (test de no regresión).
- Una sola copia del motor por bundle (ARC-8); retirar alias del admin tras TAX-PUB.
- `vat` legado: informativo; no cobra.

## 32. Migraciones

Todas aditivas, por tenant, idempotentes (`describe` antes de `addColumn`), envueltas en transacción en PG (DAT-12). Sin backfill de impuestos históricos. Migración de comercios existentes:
1. **Diagnóstico por tenant** (solo lectura): perfil legal ausente o `regime=null`; persona jurídica + `NO_RESPONSABLE_IVA`; productos sin `taxCode` y conteo por CIIU; `vat` legado > 0; duplicados de `pCodeRef` (UNIQUE omitido); kardex descuadrado (stock ≠ Σ delta); 1345 sin liquidar; ventas sin versión.
2. **Respaldo** del schema del tenant antes de cada migración.
3. **Simulación**: `taxProfileImpact` muestra qué código tomaría cada producto y el efecto en precio incluido/excluido; no escribe.
4. **Backfill seguro**: solo datos de configuración y catálogo (perfil RUT inicial = régimen actual, marcado `SUGGESTED`); nunca ventas ni asientos.
5. **Activación por tenant**: `taxEnabled` queda false hasta que el dueño confirme el perfil y revise productos.
6. **Despliegue progresivo**: tenants piloto → lote → todos.
7. **Validación**: venta de prueba por tenant; `taxReport` = movimiento de 2408/2495.
8. **Rollback**: `taxEnabled=false` (ventas nuevas sin impuesto); columnas aditivas se quedan; las ventas emitidas conservan su snapshot.
9. **Conciliación**: diario vs. ventas vs. pagos por tenant (como en local: 144.457 = Σ netTotal).
10. **Kardex**: asiento de apertura de stock (`RESTOCK initial`) antes de valorizar (INV-12).
11. DUR 1474 (30-dic-2025 a 28-ene-2026): revisar si hubo tarifas alteradas (01 §5.11).

## 33. Repositorios

| Repo | Responsabilidad |
|---|---|
| `exact-cart-totals` | Cálculo puro; recibir `resolveLineTax`/`activityFromCiiu` (ARC-1) |
| `front-back-server` | Autoridad: resolución, snapshot, contabilidad, reportes, documento fiscal |
| `pkg-hook` | Previsualización con el motor; sin réplica fiscal; corrección DSC-3 |
| `pkg-components` | Presentación (checkout, desglose) |
| `front-admin-storev2` | Configuración, producto, reportes, finanzas |

## 34. Despliegue

Orden: 1) commit y tag del motor 16 (DEP-5) → 2) publicar `exact-cart-totals@16.0.0` y `npm-pkg-hook` (TAX-PUB) → 3) regenerar locks y quitar alias → 4) `npm ci` limpio en CI de los 4 repos → 5) back (migraciones al arranque, `server.ts`) → 6) admin. Publicar y desplegar requieren autorización del propietario.

## 35. Rollback

Back: versión anterior + columnas aditivas intactas; ventas v1 se siguen leyendo con su snapshot (la versión anterior debe tolerar columnas extra). Paquetes: no despublicar; publicar parche. Configuración: `taxEnabled=false` por tenant. Documento fiscal: deshabilitar el worker deja los documentos en `Pendiente` (contingencia ≤ 48 h); nunca borrar consecutivos.

## 36. Pruebas

- Unitarias del motor (15/15 verdes) + casos 1-18 como fixtures con valores del brief.
- Propiedades con semilla reproducible (brief §26): base+impuesto=total; desglose=consolidado; descuento ≤ elegible; devolución ≤ saldo; devolución total = exacta; pagos no alteran impuestos; residuos deterministas e independientes del orden; idempotencia; asientos balanceados; aislamiento tenant; GraphQL = Excel = ticket = reportes.
- Integración back en SQLite **y Postgres** (T-01, CON-18).
- Contrato compartido front/back con la misma tabla de resolución (ARC-1).
- E2E (Playwright) por modalidad: restaurante INC, franquicia, no responsable, supermercado con bolsa, mixto.
- Caos fiscal: proveedor 503, webhook duplicado, reintento (caso 18).

## 37. Casos de uso (sección 24 del brief)

Recalificación según el brief. Los informes 03 y 04 no tenían el enunciado: sus casos 8, 9, 10, 11 y 17 se reinterpretan aquí con lo que sí verificaron.

| # | Estado | Evidencia / motivo |
|---|---|---|
| 1 | CUMPLE | 03: 100000.00/19000.00 |
| 2 | CUMPLE | 03: 100000.00/5000.00 |
| 3 | CUMPLE | 03 + navegador: $899 → 832,41/66,59, asiento y reporte cuadran |
| 4 | CUMPLE PARCIALMENTE | Cálculo correcto con `taxDefaultCode=IVA_19` manual; sin `isFranchise` (ONB-8). E2E NO VERIFICADO |
| 5 | CUMPLE PARCIALMENTE | `NO_GRAVADO` manual (no "exento"); sin responsabilidad RUT (ONB-7). NO VERIFICADO E2E |
| 6 | CUMPLE | 03: 50.000/3.200/53.200; bases por tarifa diferenciadas. Riesgo MON-14 si una línea va sin snapshot |
| 7 | CUMPLE | 03: 5.320/45.000/2.880/47.880, también con orden inverso. INC con descuento: PENDIENTE legal |
| 8 | CUMPLE PARCIALMENTE · cifras NO VERIFICADO | Mecanismo verificado por 04 (reparto desde snapshot, tests `manage-sale-refunds.tax.test.ts` verdes, asiento Dr 4175 + Dr 2408) y DSC-12; no se ejecutó con 9.000/1.710/10.710/37.170. Sin nota de ajuste (DIAN-4): "conservar documentos y registrar ajustes" solo contable |
| 9 | NO CUMPLE (E2E) | Motor y asiento correctos (TIP-3/4, PAY-14; 03 probó propina 5.000 fuera de base), pero `registerSalesStore` no acepta `tip` (TIP-1). Cifras 118.000/100.000 NO VERIFICADO |
| 10 | NO IMPLEMENTADO | Sin comisión ni liquidación (PAY-6, ACC-11; `CARD_FEES` sin uso). El IVA generado no se altera porque la comisión no existe en el sistema (NO VERIFICADO). Legal: la liquidación 116.000 omite ReteIVA (01) |
| 11 | NO IMPLEMENTADO | Un solo pago por venta (PAY-3). "No duplicar impuestos" no aplica hasta tener pagos mixtos. (Lo que 03 llamó caso 11 son pruebas de efectivo → caso 12) |
| 12 | CUMPLE PARCIALMENTE | 03: nunca 0 en back/front, impuesto intacto (5395); motor devuelve 0 si se llama directo (PAY-11); fracción `0.001`→0 (MON-9); front rechaza DOWN (PAY-13); respaldo legal PENDIENTE |
| 13 | PENDIENTE DE VALIDACIÓN LEGAL | (a) IVA por producto OK; (b) INC por default OK; (c) mixto sin contexto por línea (MUL-2) |
| 14 | CUMPLE (minorista) / NO IMPLEMENTADO (productor) | El catálogo no tiene IBUA/ICUI: el minorista no los recauda; productor sin soporte (ONB-9) |
| 15 | NO IMPLEMENTADO | Sin compras ni IVA descontable (INV-1/ACC-8/INV-4) |
| 16 | CUMPLE PARCIALMENTE | Vigencias por fecha de Bogotá y snapshot (04 TBL-1, REF-2); cambio de perfil no programable (PRF-8); `settle` no revalida `taxCode` (TBL-2). Escenario completo NO VERIFICADO |
| 17 | CUMPLE PARCIALMENTE · escenario NO VERIFICADO | Devolución imputada por `confirmedAt` en diario y `taxReport` (REF-8, test `sale-refund-cancel…:166`); pero `sales.byDay` usa día UTC (RPT-5/6), devolución externa pendiente sin asiento (ACC-13), kardex descuadrado (INV-12), sin cierre de período (ACC-20). (Lo que 04 llamó caso 17 es el mecanismo del caso 8) |
| 18 | NO IMPLEMENTADO | Sin documento fiscal (DIAN-1..5); pagos y ventas sí idempotentes (CON-1/2) |

## 38. Casos extremos

Verificados: carrito con entradas inválidas (rechazo), montos grandes exactos hasta ~9·10¹³, descuento > elegible (tope silencioso, DSC-8), descuento 100 % con bolsa (bolsa no descontable en motor), cortesía (impuesto 0), redondeo a 0 bloqueado, manipulación de total en GraphQL (rechazo, ARC-6), envío de `tax` en input (no existe), doble clic y reintento.
No verificados / defectuosos: carrito vacío; cantidad decimal (INTEGER, PRD-8); bolsa en front (DSC-3); doble `complete` (TBL-9); cambio de `taxCode` con mesa abierta (TBL-2); propina con centavos (MON-8); tenant con `pCodeRef` duplicados (TBL-5); código con `validTo` vencido (PRD-18, rechazo); país ≠ CO (ONB-1); Postgres (CON-18).

## 39. Criterios de aceptación

- Casos 1-18 del brief con su estado objetivo: CUMPLE, o NO APLICA justificado, o PENDIENTE legal documentado.
- Propiedades del §36 con ≥ 10.000 semillas sin fallos.
- `npm ci` limpio en los 4 repos; una sola versión del motor (`npm ls`).
- Cero P0 y cero P1 abiertos sin excepción firmada.
- Cada venta concluida tiene asiento (salvo $0), `sale_tax_lines` (si v1) y, cuando exista, documento fiscal Aceptado o en Contingencia ≤ 48 h.
- `taxReport` del período = movimiento neto 2408 + 2495.
- Tests de concurrencia en Postgres verdes.

## 40. Riesgos

| Riesgo | Prob. | Impacto | Mitigación |
|---|---|---|---|
| Operar sin DEE electrónico | Alta | Sanción (arts. 657, 684-2 ET) | Facturador externo + rótulo no fiscal; fase 8 |
| Build no reproducible | Alta | No se puede desplegar | DEP-5 + TAX-PUB |
| Doble cobro en pedidos pendientes | Media | Doble venta e impuesto | TBL-9 |
| Catálogo heredando IVA 19 % | Alta en retail | Sobredeclaración / sobrecobro | PRD-19 |
| Empleado cambia `taxCode` | Media | Subdeclaración sin rastro | SEC-4 + DAT-9 |
| Reportes por día UTC | Alta en restaurantes | Descuadre de período | RPT-5/6 |
| `taxReport` usado como declaración | Media | Declaración incompleta | RPT-11 + rótulo |
| Reforma tributaria 2027-2028 | Media | Cambio de tarifas | Vigencias en catálogo; despliegue planificado |
| Certificado de firma filtrado | Baja | Suplantación fiscal | Vault/KMS (SEC-8) |

## 41. Dependencias

Externas: proveedor tecnológico DIAN (contrato, ambiente de habilitación, credenciales), resolución de numeración por comercio, contador (decisiones §42), autorización de publicación npm. Internas: SEC-01 (roles) antes de SEC-4 por rol; DEP antes de cualquier distribución; perfil RUT (fase 4) antes de documento fiscal (fase 8); compras (fase 7) antes de IVA descontable y costo.

## 42. Validaciones legales pendientes y decisiones para contador o abogado

De 01 §5 y §6, más las surgidas en la consolidación:
1. INC y descuentos incondicionados/condicionados (art. 512-9 vs. 454).
2. Cortesías y autoconsumo bajo INC; base del retiro en IVA (art. 458 no leído) — afecta DSC-10/PRD-10.
3. Comercio mixto: qué líneas llevan IVA o INC; bebidas industriales vendidas por restaurante (caso 13, MUL-2).
4. Tope de 5 UVT del tiquete POS (art. 616-1 par. 2) vs. "independientemente del valor" (Res. 227): ¿bloquear, advertir u obligar factura sobre $261.870 antes de impuestos?
5. Redondeo del total en efectivo: legalidad, quién asume y cómo se contabiliza (doctrina SIC).
6. Propina en franquicias con IVA.
7. Retenciones con tarjeta (retefuente, reteICA por municipio) y liquidación de la pasarela (caso 10).
8. Minorista que revende bienes exentos (art. 477): exento o excluido; devolución.
9. Cuentas PUC: INC (2495 por defecto), propina (2380 vs. 2815), bolsas, impuestos saludables en el costo.
10. Grupo NIIF del tenant.
11. Ventas bajo el DL 1474 (30-dic-2025 a 28-ene-2026).
12. Reformas en trámite (PL 477/2026, PL 454/2026).
13. Tasas departamentales de licores y cigarrillos.
14. Viabilidad de operar con Venty como POS operativo y emitir el DEE en un facturador externo: misma venta, mismos valores, entrega al adquirente; y si las personas naturales no responsables de IVA e INC están exceptuadas de facturar (no verificado en 01).
15. Momento de la nota de ajuste en devoluciones externas pendientes (REF-3).
16. Tratamiento del 4175 como contra-ingreso y del pasivo 2810.
17. Lecturas oficiales pendientes: Ley 1935/2018, Circular DIAN 000005/2025 ($73), resolutivos C-435/2023, C-006/2026, C-020/2026, C-503/2023, DUR 1625 retenciones, Decretos 2420/2015 y 2483/2019, Leyes 223/1995 y 1816/2016.

## 43. Criterios de distribución

Una modalidad solo se distribuye cuando:
1. DEP resuelto: motor commiteado, publicado, locks regenerados, `npm ci` limpio.
2. Cero P0 abiertos para esa modalidad; mientras DIAN-1..4 sigan abiertos, solo se distribuye como **POS operativo** con facturador externo, rótulo "documento no fiscal" y validación del punto 14 de §42 firmada por contador.
3. Cero P1 abiertos que afecten la modalidad (lista en `POS-PRODUCTION-READINESS.md`).
4. Casos del brief aplicables a la modalidad en CUMPLE.
5. Tests de concurrencia en Postgres verdes.
6. Migración del tenant: diagnóstico limpio, respaldo, simulación revisada, activación confirmada por el dueño.
7. SEC-01 activo si hay más de un usuario.
8. Decisiones de §42 aplicables a la modalidad, cerradas por escrito.
