# Preparación para producción por modalidad — Venty POS

Fecha: 2026-12-01 · Rama: `feat/tax-engine` · SPEC: `docs/specs/POS-TAX-FINANCIAL-COMPLIANCE.md` · Checklist: `docs/checklists/POS-TAX-FINANCIAL-READINESS.md`.
Hallazgos: `docs/audits/research/01`…`06` (R01…R06).

**Este documento no declara cumplimiento legal.** Los veredictos son técnicos y dependen de las validaciones del contador o abogado (SPEC §42).

## 0. Bloqueos transversales (aplican a todas las modalidades)

1. **Documento fiscal (P0):** no hay documento equivalente electrónico tiquete POS, factura electrónica, numeración autorizada ni notas de ajuste (DIAN-1..4, ACC-5). Es obligatorio para todos desde el 1-jul-2024 (Res. DIAN 227/2025, art. 1.5.1.3.3.1). **Ninguna modalidad es APTA para emitir el documento fiscal.**
2. **Build (P0):** `exact-cart-totals@16.0.0` no está publicado y `npm ci` falla con ETARGET en back, pkg-hook y admin (DEP-1..4). El motor 16 no está commiteado (DEP-5). **Hasta cerrar R1.01–R1.03, ninguna modalidad se puede desplegar**, así que hoy todas son NO APTA en la práctica. Los veredictos de abajo suponen DEP resuelto.
3. **¿Es viable APTA CON RESTRICCIONES con un facturador externo?** La obligación recae sobre el documento: que cada venta tenga su documento equivalente electrónico, validado por la DIAN y entregado al adquirente. No exige que el POS operativo lo genere. En principio, entonces, Venty puede usarse para la operación (cobro, caja, inventario, contabilidad interna) si cada venta se emite también en un facturador o proveedor habilitado. Esto exige:
   - mismos valores e impuestos por tributo y tarifa;
   - ticket de Venty rotulado como no fiscal (R2.09);
   - notas de ajuste emitidas en el facturador para cada devolución;
   - conciliación diaria (R8.10).

   Es **PENDIENTE DE VALIDACIÓN LEGAL** (SPEC §42.14). El riesgo es la doble digitación: documento ≠ venta. Si el contador no lo valida, todas las modalidades quedan NO APTA hasta la fase 8.
4. **Posible excepción (no verificada):** las personas naturales no responsables de IVA ni de INC podrían no estar obligadas a facturar (DUR 1625, no leído en R01). Si el contador lo confirma, para ellas el DEE dejaría de ser bloqueo. Hoy se trata como PENDIENTE.
5. **P1 transversales a corregir antes de cualquier piloto** (siguiente lote): TBL-9/CON-7, SEC-4/DAT-9, RPT-5/6, ACC-1, UX-9, TIP-1 (restaurantes).

## 1. Criterios de veredicto

El texto literal de la sección 32 del enunciado no está en `AUDIT-BRIEF.md`. Se aplican estos criterios, derivados del brief y de SPEC §43:

- **APTA PARA PRODUCCIÓN:** cero P0/P1 que afecten la modalidad, casos del brief aplicables en CUMPLE y documento fiscal operativo. Ninguna lo alcanza.
- **APTA CON RESTRICCIONES:** cálculo, snapshot, contabilidad y reporte correctos para la modalidad, verificados o derivados de casos ejecutados. Los P1 tienen un mitigante operativo explícito. Se usa como POS operativo con facturador externo, si es legalmente viable (§0.3).
- **NO APTA:** el default produce un impuesto equivocado sin intervención masiva, falta un dato imprescindible (CIIU, unidad, contexto) o hay un P1 sin mitigante.
- **PENDIENTE DE VALIDACIÓN:** el veredicto depende de una decisión legal no tomada.

## 2. Veredicto por modalidad

| Modalidad | Veredicto | Justificación (ids) | Pruebas que lo respaldan | Restricciones de uso |
|---|---|---|---|---|
| Restaurante responsable de INC (incluye SIMPLE) | **APTA CON RESTRICCIONES** | INC 8 % por defecto del CIIU 56 (PRF-2); snapshot, asiento y reporte correctos (DAT-5/6, ACC-7). SIMPLE también discrimina INC (R01 R12). Abiertos: TIP-1, TBL-9, RPT-5/6, cortesías (PRD-10, PENDIENTE), sin recetas ni costo (INV-9) | Navegador: T-51033020 $899 → 832,41/66,59; asiento Dr 1345 / Cr 4135 / Cr 2495; `/finance/taxes` y panel de mesa cuadran. R03: casos 3, 6, 7. R04: 93 tests de mesa, devolución y concurrencia | Facturador externo; no usar lista de espera con varios cajeros hasta R2.02; propina fuera del sistema hasta R2.03; cortes por día desde el diario o `taxReport`, no desde `sales.byDay` |
| Restaurante no responsable de INC (persona natural < 3.500 UVT) | **APTA CON RESTRICCIONES** (PENDIENTE DE VALIDACIÓN sobre la obligación de facturar) | Sin responsabilidad RUT: hay que configurar `taxDefaultCode=NO_GRAVADO` a mano (ONB-7). Con `NO_RESPONSABLE_IVA` el sistema mantiene INC 8 % (decisión: esa no responsabilidad es de IVA). Persona jurídica + no responsable no se valida (ONB-14) | R03: el cálculo con tasa 0 cuadra (líneas excluidas del caso 6). E2E NO VERIFICADO | Configuración manual revisada por contador; confirmar que no queda INC; R2.10 antes de abrir el registro |
| Restaurante en franquicia | **APTA CON RESTRICCIONES** | IVA 19 % por configuración manual `taxDefaultCode=IVA_19`; sin `isFranchise` (ONB-8). Propina en base de IVA: PENDIENTE legal (R01 R18). Sin IVA descontable (INV-1/ACC-8): el reporte es solo generado (RPT-11) | R03 caso 1 (IVA 19 % incluido) y caso 7; E2E de franquicia NO VERIFICADO | Configuración manual; declaración de IVA con descontables fuera del sistema; facturador externo |
| Supermercado / minimercado | **NO APTA** | El catálogo sin clasificar hereda IVA 19 % en silencio (PRD-19). Checkout bloqueado con bolsa (DSC-3). Sin granel (PRD-8), sin IVA descontable (INV-1/ACC-8), kardex descuadrado (INV-12), sin costo ni margen (INV-3/8) | R03: el motor excluye la bolsa del descuento y el front no (deducido por lectura). R05: 23/23 productos con kardex descuadrado | Pasa a APTA CON RESTRICCIONES con R2.01 + R4.01 + clasificación completa del catálogo firmada por contador + R7.01 |
| Tienda de barrio | **APTA CON RESTRICCIONES** si es no responsable de IVA · **NO APTA** si es responsable | No responsable: el default es `NO_GRAVADO` (PRF-2), correcto. Responsable: igual que supermercado (PRD-19). Bolsas: el responsable del INC de bolsas es el responsable de IVA (art. 512-15); no se verificó que el sistema impida cobrarlas a un no responsable. Sin granel (PRD-8) | R02 (tabla de actividades); R03 caso 5 equivalente (tasa 0) | No crear un producto bolsa con `INC_BOLSA` si es no responsable; venta por unidad; validar obligación de facturar (§0.4) |
| Comercio mixto (supermercado + restaurante + panadería…) | **NO APTA** | Solo usa el CIIU principal (MUL-1); sin contexto por línea (MUL-2) ni categoría fiscal (MUL-5); caso 13c PENDIENTE legal | R02 MUL-1 (simulación 4711 + 5611/5613/1081 → todo IVA 19 %) | Requiere R5.01–R5.03 y la decisión legal del caso 13 |
| Servicios (peluquería, barbería, salón) | **APTA CON RESTRICCIONES** | CIIU 9602 → IVA 19 % (correcto para servicios gravados). Sin tipo servicio (PRD-7). Productos de reventa con otra tarifa: hay que clasificarlos | R03 caso 1 | Facturador externo; clasificar productos de reventa; servicios profesionales (69xx-70xx) fuera, sin CIIU (ONB-5) |
| Hotel | **NO APTA** | CIIU 5511 no está en el catálogo (ONB-5); alojamiento + restaurante es multiactividad (MUL-1); sin anticipos (ACC-14) ni CxC (ACC-15) | R02 (tabla de actividades) | Requiere R4.05, R5.02, R7.08 |
| Bar / discoteca | **APTA CON RESTRICCIONES** | CIIU 5630 → INC 8 % (arts. 512-11 y 512-12). El cover entra en la base (512-11): se modela como producto INC_8; sin tipo servicio (PRD-7). Licores: el impuesto departamental es costo, no se recauda (PENDIENTE de lectura, R01) | Igual que restaurante: navegador ($899 INC) y R03 caso 3 | Igual que restaurante; cover como producto con `INC_8`; validar el tratamiento del cover con el contador |
| Panadería | **NO APTA** | CIIU 1081 (industria) → IVA 19 % por defecto. El art. 426 trata como servicio con INC el expendio de panaderías para consumo en sitio o para llevar. Sin contexto en sitio / para llevar (MUL-2); productos excluidos vendidos sin transformación quedan fuera de la base del INC (512-9) | R02 (tabla de actividades: NO CUMPLE) | Requiere la decisión del contador (caso 13), R5.03 y la reclasificación del catálogo |
| (Adicional) Fruver | **NO APTA** | El default IVA 19 % es erróneo para frescos excluidos; sin venta por peso (PRD-8) | R02 | Mitigable con `taxDefaultCode=IVA_EXCLUIDO` y venta por unidad; sigue sin granel |
| (Adicional) Productor de ultraprocesados | **NO APTA** | Sin IBUA/ICUI (ONB-9, PRF-5) | R01 R13/R14 | — |

## 3. Respuestas a las 24 preguntas finales (sección 33)

El texto literal de la sección 33 no se conserva en `AUDIT-BRIEF.md`. Las 24 preguntas se reconstruyen a partir de las prioridades y secciones del brief, una por área, para responderlas de forma explícita. Si el enunciado original difiere, hay que reasignar las respuestas.

Abreviaturas de modalidad: RI = restaurante INC · RN = restaurante no responsable · FR = franquicia · SU = supermercado · TB = tienda de barrio · MX = mixto · SV = servicios · HO = hotel · BD = bar/discoteca · PA = panadería.

| # | Pregunta | Respuesta | Pruebas / evidencia | Veredicto por modalidad |
|---|---|---|---|---|
| 1 | ¿Venty cumple hoy la normativa tributaria colombiana para vender a consumidor final? | **No se declara cumplimiento.** Falta el documento equivalente electrónico, obligatorio para todos | DIAN-1..4; R01 R15 | Todas: no, por sí solas. RI, RN, FR, TB (no responsable), SV, BD: solo como POS operativo con facturador externo (PENDIENTE legal) |
| 2 | ¿Emite factura electrónica o documento equivalente POS con CUDE, numeración y QR? | **No** | grep sin cufe/cude/resolución (R06); `billing.invoices` `PENDING_NO_MODEL` | Todas: NO APTA para emitir |
| 3 | ¿Calcula bien IVA 19 %, IVA 5 %, INC 8 %, exento, excluido y bolsa? | **Sí, en el motor** (casos 1, 2, 3, 6 y 7 al centavo). El fallo está en la clasificación (PRD-19) y en el front con bolsa (DSC-3) | R03: tabla de casos; navegador $899 | RI/BD/SV/FR: sí. SU/TB: cálculo sí, clasificación no. MX/PA/HO: no por resolución |
| 4 | ¿Resuelve el impuesto correcto según actividad, régimen y producto? | **Parcial.** Jerarquía producto → tienda → CIIU principal. Sin responsabilidades RUT, franquicia, categoría ni contexto | PRF-2, ONB-6/7/8, MUL-1/2/5 | RI: sí. RN/FR: manual. MX/PA/HO: no |
| 5 | ¿Las ventas emitidas son inmutables y no se recalculan con tarifas nuevas? | **Sí** | DAT-10, DSC-13, REF-2; `computePersistedSaleTotals` | Todas: cumple |
| 6 | ¿Los descuentos reducen la base solo cuando son incondicionados y se reparten sin residuos? | **Parcial.** Reparto por mayor residuo correcto (caso 7). No distingue condicionados (DSC-4). INC con descuento: PENDIENTE legal | R03 caso 7 y 7-inv | Todas: cumple el incondicionado; condicionado: no |
| 7 | ¿La propina es voluntaria, queda fuera de la base y no es ingreso propio? | **Motor y contabilidad sí; captura no**: `registerSalesStore` no acepta `tip` | TIP-1, TIP-3/4, PAY-14; R03 propina 5.000 fuera de base | RI/RN/BD: restricción (R2.03). FR: base IVA PENDIENTE |
| 8 | ¿El domicilio propio se grava y el de terceros no? | **Sí** (TAX-H5) | TIP-8/9; `delivery-tax.ts:17-38` | RI/BD/FR: cumple; devolución del domicilio: no (TIP-12) |
| 9 | ¿Las devoluciones parciales revierten base e impuesto con la tarifa original y en el período correcto? | **Sí contablemente**; sin nota de ajuste. Cifras del caso 8: NO VERIFICADO | REF-2/4/8/12; `manage-sale-refunds.tax.test.ts`; DIAN-4 | Todas: restricción (nota en el facturador externo) |
| 10 | ¿Una devolución en el mes siguiente deja intacto el período anterior? | **Diario y `taxReport` sí; `sales.byDay` no** (UTC); sin cierre de período | REF-8; RPT-5/6; ACC-20 | Todas: restricción hasta R3.01 |
| 11 | ¿Los pagos mixtos y la comisión de pasarela están soportados sin alterar impuestos? | **No**: un pago por venta (PAY-3); comisión y liquidación inexistentes (PAY-6/ACC-11) | R03; R05 (1345 = 27.558 sin liquidar) | Todas: restricción operativa (un medio por venta; liquidación fuera del sistema) |
| 12 | ¿El redondeo de efectivo es seguro y no altera impuestos? | **Sí técnicamente** (DOWN, $50, consentimiento, 5395, nunca 0 en back/front). Respaldo legal PENDIENTE | R03 caso 12; PAY-9/11; R01 caso 12 | Todas: cumple técnico; legal pendiente |
| 13 | ¿Se puede vender la misma mercancía en contextos fiscales distintos? | **No** (MUL-2) | R02 MUL-2; R01 caso 13 | MX/PA: NO APTA; RI/BD: no aplica (todo es servicio) |
| 14 | ¿Evita recaudar impuestos saludables o departamentales que no le corresponden al minorista? | **Sí**: no existen en el catálogo. Productor: no soportado | R01 R13/R14; PRF-5 | Minoristas: cumple. Productores: NO APTA |
| 15 | ¿Registra compras, IVA descontable y utilidad bruta? | **No** | INV-1/3/4/8, ACC-4/6/8 | Todas: contabilidad de costos fuera del sistema |
| 16 | ¿La contabilidad es de partida doble, balanceada, inmutable e idempotente? | **Sí para ingresos y caja** (categoría 3 de 4). Sin costo, compras ni cierre | R05: 86.130.700 = 86.130.700; ACC-19; `ledger.ts` | Todas: auxiliar confiable de ingresos e impuestos generados |
| 17 | ¿Los reportes cuadran con la contabilidad y entre formatos? | **Parcial**: `taxReport` = 2495 (66,59). `byDay` en UTC; detalle sin devoluciones; KPI de ingreso con impuesto | RPT-3/5/7/11, ACC-1 | Todas: restricción hasta R3.01–R3.03 |
| 18 | ¿El reporte de impuestos sirve para declarar (300/310)? | **No**: es auxiliar (sin descontables, ventas previas al motor, bolsas mezcladas ni período fiscal) | RPT-11 | Todas: auxiliar del contador |
| 19 | ¿La concurrencia está controlada (doble clic, mesas, devoluciones, pedidos pendientes)? | **Sí, salvo pedidos pendientes** (TBL-9/CON-7), y solo probado en SQLite | R04: 13 suites/93 tests; test temporal de doble `complete` | RI/BD: restricción en lista de espera; todas: falta PG |
| 20 | ¿Hay aislamiento multi-tenant y el cliente no puede manipular impuestos ni totales? | **Sí** | SEC-1/2/3, ARC-6 | Todas: cumple |
| 21 | ¿Los cambios fiscales están restringidos y auditados? | **Configuración de tienda sí; producto y perfil legal no** | SEC-3; SEC-4, DAT-9, ONB-15 | Todas: restricción hasta R2.07/R2.08 |
| 22 | ¿Front y back usan una sola regla y un solo motor? | **Parcial**: un motor, pero hay réplica de la resolución (ARC-1), cálculos float paralelos (MON-1/3) y dos copias del motor en una instalación limpia (DEP-4) | R03 MON-1/3, DEP-4; R06 ARC-1 | Todas: riesgo de vista previa ≠ cobro (el back rechaza) |
| 23 | ¿Se pueden migrar los comercios existentes sin inventar impuestos históricos? | **Sí por diseño**: columnas nullable, sin backfill, `taxEnabled=false`. Faltan el diagnóstico por tenant, la simulación y el kardex de apertura | SPEC §32; INV-12; TBL-5 | Todas: tras R10.01 |
| 24 | ¿Se puede distribuir hoy? | **No**: DEP (build) y DIAN son P0. Tras DEP y el siguiente lote: piloto como POS operativo con facturador externo, si el contador lo valida | DEP-1..5; SPEC §43 | RI, RN, FR, TB-no responsable, SV, BD: piloto con restricciones. SU, MX, HO, PA: NO APTA |

## 4. Condiciones mínimas para el primer piloto (restaurante INC)

1. R1.01–R1.03 (build y versión del motor), con autorización.
2. Siguiente lote (checklist): R2.01–R2.11, R3.01, R3.02, R4.01.
3. R8.10: procedimiento con facturador externo validado por el contador (SPEC §42.14).
4. R10.01: diagnóstico del tenant limpio; `taxEnabled` activado por el dueño con default confirmado.
5. SEC-01 activo si hay más de un usuario.
6. Conciliación diaria Venty ↔ facturador durante 30 días (R10.04).
