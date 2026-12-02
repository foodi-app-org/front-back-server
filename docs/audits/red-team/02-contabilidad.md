# RT-02 — Contabilidad y P&G (red team)

Fecha: 2026-12-01 · Rama `feat/tax-engine` (árbol local con 5 lotes sin commitear) · Solo SQLite · Sin cambios a código productivo.

## 1. Baseline

`npx jest --runInBand --forceExit src/modules/accounting src/modules/reports` → **12 suites, 146 tests, todo verde** (6,4 s).

## 2. Archivos creados

| Archivo | Tipo |
|---|---|
| `src/modules/accounting/__tests__/rt02-reference.integration.test.ts` | Integración SQLite (sandbox real, `registerSalesStore`, cash ops, refunds, resolvers): caso de referencia, replay, mapeos, permisos, reconciliador. 19 tests. |
| `src/modules/accounting/__tests__/support/rt02-reconciler.ts` | Reconciliador independiente (SQL propio, 11 categorías). No importa `accounting-queries` ni `posting-rules`. |
| `src/modules/accounting/domain/rt02-posting-matrix.test.ts` | Matriz pura de reglas con oráculo por **código de cuenta** (no por concepto). 30 tests. |
| `/tmp/rt02-mutate/run.py` (fuera del repo) | Runner de mutantes con backup/restauración y verificación por hash y `git diff`. |

Ejecución: `npx jest --runInBand --forceExit src/modules/accounting/__tests__/rt02-reference.integration.test.ts src/modules/accounting/domain/rt02-posting-matrix.test.ts` → **49 tests: 43 pasan, 6 fallan a propósito** (cada fallo es un hallazgo RT-02-xx; ver §6).

## 3. Matriz de reglas (posting-rules)

Oráculo escrito a mano en centavos y en código PUC por defecto. "Ingreso" = Σ crédito − débito de cuentas INCOME.

| Regla | Cuadre | Cuenta económica / signo | Fecha Bogotá | sourceType / sourceId | Dims / tenant | Duplicados | Resultado |
|---|---|---|---|---|---|---|---|
| Venta IVA19 incluido | ✔ | Dr 1105 / Cr 4135 base, Cr 2408 IVA | ✔ | SALE_PAYMENT / id pago | saleId, sessionId, paymentId | 1 asiento por pago (UNIQUE idStore+sourceType+sourceId) | OK |
| Venta INC8 + INC_BOLSA (tarjeta) | ✔ | Dr 1345 / Cr 4135, Cr 2495 (bolsa incluida) | ✔ | ✔ | ✔ | ✔ | OK |
| Venta excluida + propina | ✔ | Cr 2380 propina (no ingreso); cambio no aparece | ✔ | ✔ | ✔ | ✔ | OK |
| Redondeo a la baja | ✔ | Dr 1105 settled + Dr 5395 | ✔ | ✔ | ✔ | ✔ | OK |
| Cargo legacy sin clasificar | ✔ | Cr 2815 (no ingreso) | ✔ | ✔ | ✔ | ✔ | OK |
| Domicilio clasificado + IVA domicilio | ✔ | Cr 4235 neto de IVA, Cr 2335 terceros | ✔ | ✔ | ✔ | ✔ | OK |
| Cobro mixto (flag interno) | ✔ | un débito por pago, impuestos una vez | ✔ | sourceId = **primer** pago | paymentId por línea | depende del orden → **RT-02-02** | Sospecha |
| Devolución IVA19 total | ✔ | Dr 4175 base + Dr 2408 / Cr 1105 | ✔ (23:30 → mismo día) | REFUND_PAYMENT / id pago | ✔ | ✔ | OK |
| Devolución de cobro redondeado | ✔ | Cr 5395 diferencia | ✔ | ✔ | ✔ | ✔ | OK |
| Cancelación de venta cobrada | — | No hay regla propia: se exige devolución (`REQUIRES_PAID_CANCELLATION`, order-board-policy.ts:30) | — | — | — | — | Por diseño |
| EXPENSE, SUPPLIER_PAYMENT gasto | ✔ | Dr 5195 / Cr 1105 | ✔ | CASH_MOVEMENT / id mov | registerId | ✔ | OK |
| SUPPLIER_PAYMENT anticipo | ✔ | Dr 1330 (activo, no gasto) | ✔ | ✔ | ✔ | ✔ | OK |
| SUPPLIER_PAYMENT sin clase / a 2205 | rechaza | — | — | — | — | — | OK |
| TIP_PAYOUT, DELIVERY_PAYOUT, CASH_DROP, CLOSING_TRANSFER, MANUAL_IN/OUT | ✔ | 2380, 2335, 110510, 110510, 110595 | ✔ | ✔ | ✔ | ✔ | OK |
| Movimiento con importe negativo / EXPENSE IN | no rechaza | invierte gasto | — | — | — | — | **RT-02-04** |
| Apertura TREASURY / OTHER / PREVIOUS | ✔ | 110510 / 110595 / solo diferencia a 5315; nunca ingreso | ✔ | CASH_OPENING / sesión | ✔ | ✔ | OK |
| Cierre faltante / sobrante | ✔ | Dr 5315 / Cr 1105 y viceversa | ✔ | CASH_CLOSING_VARIANCE | ✔ | ✔ | OK |
| Reclasificación 2815 | ✔ | Dr 2815 / Cr 4235, 2335 o 2380 | ✔ | ADJUSTMENT / `reclass:<clave>` | ✔ | replay = mismo asiento | OK |
| Reversión de movimiento | ✔ | espejo, cuentas originales | ✔ | REVERSAL, `UNIQUE(reversalOf)` | ✔ | ✔ | OK (suite existente) |
| Impuesto negativo / familia desconocida / impuesto > neto | rechaza | — | — | — | — | — | OK |

## 4. Caso de referencia (integración real)

Sesión abierta con 200.000 desde tesorería. Ventas por `registerSalesStore` el 30-nov (Bogotá); gasto por `cash.operations.move(SUPPLIER_PAYMENT, OPERATING_EXPENSES)`; devolución por `refunds.request` (efectivo, COMPLETED).

| Cifra | Esperado | Antes de devolución | Después (devolución total IVA) | Fuente verificada |
|---|---:|---:|---:|---|
| Ventas (netTotal) | 277.000 | 277.000 ✔ | — | `orders_statuses` |
| Ingresos propios (4135) | 250.000 → 150.000 neto | 250.000 ✔ | 250.000 − 100.000 (4175) = 150.000 ✔ | diario, GraphQL, exporte |
| IVA por pagar (2408) | 19.000 → 0 | 19.000 ✔ | 0 ✔ | diario, `taxReport` (byFamily + reconciliation.balanced) |
| INC por pagar (2495) | 8.000 | 8.000 ✔ | 8.000 ✔ | diario, `taxReport` |
| Propina (2380, no ingreso) | 10.000 | 10.000 ✔ | 10.000 ✔ | diario |
| Recaudo (cuentas de cobro) | 287.000 → 168.000 | 287.000 ✔ | 168.000 ✔ | diario vs `sale_payments` (reconciliador) |
| Gasto (5195) | 20.000 | 20.000 ✔ | 20.000 ✔ | diario, P&G |
| Diferencia (netProfit) | 230.000 → 130.000 | 230.000 ✔ | 130.000 ✔ | `profitAndLoss` y `financial.profit` |
| Caja 1105 = `expectedBalanceMinor` | 359.000 → 240.000 | ✔ | ✔ | sesión de caja |
| Margen | no disponible | `grossMargin=null`, exporte "No disponible" ✔ | ✔ | GraphQL, exporte |
| Aviso sin costo | sí | nota del exporte ✔; GraphQL solo `costRecorded=false` | ✔ | ver RT-02-01 |

Balance de comprobación completo (antes): 1105 +359.000, 1345 +108.000, 110510 −200.000, 4135 −250.000, 2408 −19.000, 2495 −8.000, 2380 −10.000, 5195 +20.000 → Σ = 0. Después: 1105 +240.000, 4175 +100.000, 2408 0, resto igual.

No entran como ingreso (verificado): IVA, INC, INC_BOLSA (unitario), propina, cambio (70.000 entregados → 60.000 a caja), apertura de caja, anticipo a proveedor (1330), retiros/traslados.

Fecha Bogotá: venta a las 23:30 del 30-nov (04:30Z del 1-dic) → `accountingDate=2026-11-30`; P&G del 1-dic no la ve.

## 5. Reconciliador independiente

`support/rt02-reconciler.ts`, 11 categorías: ventas sin asiento, asientos sin venta, pagos sin venta, impuestos sin documento (snapshot huérfano y línea de impuesto sin saleId), devoluciones sin asiento, movimientos sin origen (asiento sin movimiento, movimiento propio sin asiento, SALE_CASH sin pago), ventas rechazadas (pSState=5) con efecto neto en cuentas de cobro, otro tenant (asiento, línea, cuenta, pago), duplicados (pago debitado en >1 asiento, venta con >1 asiento de cobro, >1 reversión), asientos descuadrados o con <2 líneas, débito de cobro ≠ `settlementAmountMinor`.

- Sobre todo lo generado por el camino real (ventas, devolución, gasto, remapeos, reclasificaciones, replays): **0 anomalías** (solo el asiento legacy sembrado a propósito, que sí detecta como "asiento sin venta").
- Prueba de poder de detección: se sembraron 10 anomalías (solo con INSERT y un UPDATE de estado en el sandbox) y **cada una se detecta en su categoría**.

## 6. Hallazgos

### RT-02-01 · P2 · REPRODUCIDO — El P&G rotula como "Utilidad" una diferencia sin costo
- Archivos: `src/modules/reports/application/data/report-data.helpers.ts:554,556,558`, `report-data.service.ts:272`, `front-admin-storev2/src/container/finance/accounting/ProfitTab.tsx:54,56,58`; `reports/interfaces/graphql/schema.gql:122-136` (sin campo de aviso).
- Entrada/secuencia: caso de referencia (§4), `financial.profit` del 30-nov.
- Esperado (brief): sin costo registrado, la diferencia NO se presenta como utilidad definitiva.
- Obtenido: filas "Utilidad bruta" 250.000 (= ingresos), "Utilidad del periodo" 230.000 y KPI de resumen "Utilidad del periodo" 230.000. La nota y "Margen bruto: No disponible" sí aparecen, pero la etiqueta y el KPI siguen siendo "Utilidad"; la query `profitAndLoss` solo expone `costRecorded`, sin texto de aviso, y cualquier consumidor fuera del admin ve `grossProfit`/`netProfit` como definitivos.
- Diferencia: presentación (las cifras son correctas).
- Causa raíz: `profitAndLossRows` y el resumen no dependen de `costRecorded` para el rótulo.
- Prueba fallida: `rt02-reference.integration.test.ts › RT-02-01`.
- Sugerencia: con `costRecorded=false` rotular "Ingresos menos gastos (sin costo de ventas)" y omitir "Utilidad bruta"; añadir `warning` en el tipo GraphQL.

### RT-02-02 · P2 · SOSPECHA (reproducido en la regla pura; split deshabilitado por `SPLIT_PAYMENTS.enabled=false`)
- Archivo: `src/modules/accounting/domain/posting-rules.ts:81-82,146`.
- Entrada: los mismos dos pagos de una venta en orden `[a,b]` y `[b,a]`.
- Esperado: misma clave de idempotencia (un asiento por venta). Obtenido: `sourceId` = `p-a` vs `p-b`.
- Riesgo: si un reintento o un camino de reproceso reconstruye la lista en otro orden, `postEntry` no ve el asiento anterior y crea un **segundo asiento de cobro** de la misma venta (ingreso e impuestos duplicados). Hoy `recordSplitPayments` usa el orden de inserción; no hay camino reproducido que cambie el orden. El propio código lo marca (H9).
- Prueba fallida: `rt02-posting-matrix.test.ts › RT-02-02`. Bloqueante antes de habilitar el split: clave = saleId o primer pago por orden estable (id/createdAt).

### RT-02-03 · P3 · REPRODUCIDO (unidad, con datos inconsistentes) — Snapshot fiscal inválido se vuelve 0
- `src/modules/accounting/application/record-operations.ts:80-81` (`loadRefundTaxFacts` filtra filas con `taxCode` o `taxAmountMinor` NULL) y `:62` (`loadSaleTaxFacts`: `row.tax ?? '0'`).
- Entrada: refund con `taxEngineVersion=1` y línea `{taxCode:null, taxAmountMinor:1.900.000}` o `{taxCode:'IVA_19', taxAmountMinor:null}`; venta v1 con `tax=NULL`.
- Esperado: error (nada inválido se vuelve 0). Obtenido: se descarta la línea → la devolución va completa a 4175 y el IVA no se revierte (o la venta acredita todo a 4135).
- Alcance: columnas nullable (`20261130150000-refund-tax-split.ts:17,20`, `sale-tax-snapshot.ts:24`); el escritor actual solo deja NULL cuando la línea vendida no tenía snapshot, así que requiere datos inconsistentes. Tampoco se cruza `orders_statuses.taxIncludedTotal/taxAddedTotal` con la suma de `sale_tax_lines`.
- Pruebas fallidas: `rt02-posting-matrix.test.ts › RT-02-03, 03b, 03c`.

### RT-02-04 · P3 · REPRODUCIDO (unidad) — `cashMovementEntry` acepta importe negativo y dirección incoherente
- `src/modules/accounting/domain/posting-rules.ts:246-247`.
- Entrada: `{type:'EXPENSE', direction:'IN'}` → Dr 1105 / Cr 5195 (reduce gasto); `amountMinor:'-2000000'` con OUT → invierte el asiento sin error.
- Hoy no es explotable: `cash-operations.ts:77` fija la dirección por tipo (`MANUAL[type]`) y valida el importe. Defensa en profundidad.
- Prueba fallida: `rt02-posting-matrix.test.ts › RT-02-04`.

### RT-02-05 · P3 · REPRODUCIDO (unidad) — El hash de idempotencia ignora dimensiones
- `src/modules/accounting/application/ledger.ts:19-27`: el fingerprint no incluye saleId/paymentId/sessionId/registerId. Reposteo con otras dimensiones bajo el mismo sourceId = "replay" silencioso. Exige reutilizar el id del pago/movimiento; documentado (la prueba pasa y fija el comportamiento).

### RT-02-06 · P3 · REPRODUCIDO — Desactivar una cuenta mapeada bloquea la operación entera
- `ledger.ts:48-50`. Con OPERATING_EXPENSES mapeado a una cuenta que luego se desactiva (por SQL; no hay API de desactivación), el movimiento de caja falla completo con `ACCOUNTING_ACCOUNT_INACTIVE` (sin movimiento ni asiento huérfano). Correcto en atomicidad; riesgo operativo si se añade desactivación sin validar mapeos vigentes.

### RT-02-07 · P3 · OBSERVACIÓN — Remapeos permitidos solo por tipo de cuenta
- `accounting-mappings.ts:56-60`: conceptos no protegidos pueden ir a cualquier cuenta sembrada sin dueño del mismo tipo (p. ej. SUPPLIER_ADVANCES → 1110 Bancos, CASH_SAFE → 1110, OPERATING_EXPENSES → 5305 Comisiones). Clasificación económica en manos del usuario con `finance.update`; queda auditado en `accounting_mapping_changes`.

### RT-02-08 · P3 · REPRODUCIDO (mutación) — Ningún test cubre el filtro de tienda del diario
- `src/modules/accounting/application/ledger.ts:57-58` (`findBySource`) y `accounting-queries.ts` (`trialBalance`, `WHERE e."idStore"=:store`): los mutantes M05 y M18, que quitan el filtro, sobreviven a ambas suites. Falta un sandbox con dos tiendas en el mismo esquema (o un asiento sembrado con otro `idStore`) que pruebe el aislamiento.

### Verificado sin hallazgo
- R7.10: cuenta inexistente (`ACCOUNT_NOT_FOUND`), desactivada (`ACCOUNT_INACTIVE`), compartida (`ACCOUNT_IN_USE`, también por historial), tipo (`MAPPING_TYPE`), 7 conceptos protegidos, volver a la cuenta por defecto, remapeo tras venta histórica (histórico, hashes y P&G del 30-nov intactos; venta nueva en 4295 clasificada como operacional; P&G estable al volver al default), reclasificación > saldo, 0, negativa, destino inválido, dos seguidas (la segunda topada al remanente exacto), replay con otro importe/destino = `IDEMPOTENCY_CONFLICT`, saldo 2815 en 0.
- Permisos con contexto RBAC real (`context.access`): `finance.read` → FORBIDDEN en `updateAccountingMapping` y `reclassifyUnclassifiedCharges` sin cambios; `finance.update` → permitido.
- Replay: mismo `registerSalesStore`, mismo movimiento, reproceso tras fallo (rollback sin asiento ni consumo de número; el reintento toma el número siguiente sin hueco), replay tras remapeo (mismo hash; suite existente y §4), cambio de clasificación de SUPPLIER_PAYMENT = conflicto en caja y en diario. Ningún replay duplicó ni cambió hash.
- No existe: un "replay" de eventos legacy hacia el motor fiscal (una venta sin `taxEngineVersion` conserva el borrador original; no hay re-contabilización ni migración de asientos legacy), ni cola/outbox contable para reprocesar: la contabilidad es síncrona en la transacción de la operación.

## 7. Mutación

20 mutantes en `accounting` y P&G. Runner `/tmp/rt02-mutate/run.py`: aplica un mutante (patrón único), registra `git diff --no-index --stat` contra el backup, corre la suite existente (`src/modules/accounting src/modules/reports`, sin archivos rt02) y la mía, restaura y verifica por SHA-256. Todos `applied=True`, `restored=True`; al final los 6 archivos tocados coinciden byte a byte con su backup (`cmp`). "KILLED" = aparece al menos un test fallido nuevo respecto de la línea base (existente: 0 fallos; mía: 6 fallos esperados).

| # | Mutante | Archivo | Suite existente | Suite RT-02 |
|---|---|---|---|---|
| M01 | invertir Dr/Cr del cobro | posting-rules.ts | KILLED (32) | KILLED* |
| M02 | duplicar línea IVA en venta | posting-rules.ts | KILLED (6) | KILLED* |
| M03 | propina como ingreso (omitir 2380) | posting-rules.ts | KILLED (1) | KILLED (11, verificado a mano) |
| M04 | signo de 4175 en P&G | report-data.helpers.ts | KILLED (2) | KILLED (2) |
| M05 | ignorar `idStore` en `findBySource` | ledger.ts | **SURVIVED** | **SURVIVED** |
| M06 | quitar lock en `insertEntry` | ledger.ts | KILLED (1) | SURVIVED |
| M07 | `>` → `>=` en tope de reclasificación | accounting-mappings.ts | KILLED (1) | KILLED (1) |
| M08 | quitar tope de reclasificación | accounting-mappings.ts | KILLED (1) | KILLED (1) |
| M09 | fecha contable en UTC | journal.ts | KILLED (1) | KILLED (19) |
| M10 | IVA devuelto a cuenta INC | posting-rules.ts | KILLED (1) | KILLED* |
| M11 | SUPPLIER_PAYMENT siempre gasto | posting-rules.ts | KILLED (1) | KILLED* |
| M12 | sin chequeo de cuenta compartida | accounting-mappings.ts | KILLED (1) | KILLED (2) |
| M13 | SALES_RETURNS no protegido | accounting-mappings.ts | KILLED (1) | KILLED (2) |
| M14 | ignorar cuenta inactiva al contabilizar | ledger.ts | **SURVIVED** | KILLED (1) |
| M15 | domicilio fuera de ingresos operacionales | report-data.helpers.ts | KILLED (2) | SURVIVED |
| M16 | sin historial de mapeos (H2) | accounting-queries.ts | KILLED (1) | KILLED (1) |
| M17 | hash sin `accountingDate` | ledger.ts | KILLED (1) | SURVIVED |
| M18 | balance de comprobación sin filtro de tienda | accounting-queries.ts | **SURVIVED** | **SURVIVED** |
| M19 | devolución sin separar impuesto (Dr 4175 bruto + Cr 4175 impuesto) | posting-rules.ts | KILLED (1) | SURVIVED (equivalente en saldo) |
| M20 | apertura de tesorería como ingreso | posting-rules.ts | KILLED (1) | KILLED* |

\* La corrida de la suite RT-02 terminó en fallo sin escribir el JSON de Jest (contado como KILLED; M03 se repitió a mano: 11 tests fallan, 5 nuevos respecto de la línea base).

Conteo: **existente 17/20 muertos (sobreviven M05, M14, M18)**; **RT-02 14/20 (sobreviven M05, M06, M15, M17, M18, M19)**; **unión 18/20: sobreviven M05 y M18** (filtro `idStore`; el sandbox tiene una sola tienda y cada tenant tiene esquema propio, así que el filtro es defensa en profundidad → brecha de prueba P3, sin explotación demostrada). M14 solo lo mata la suite RT-02 (cuenta desactivada tras mapear).

Incidente: la primera corrida se detuvo a mano en M04 y dejó el mutante aplicado en `report-data.helpers.ts:520`; se detectó con `cmp` y se restauró desde el backup antes de seguir (verificado byte a byte). En paralelo había otros agentes corriendo Jest en el mismo repo (p. ej. `brief-cases`, `rt05-model-stress`); por eso `brief-cases` salió de la suite de mutación (29 fallos de línea base ajenos). Algún proceso externo dejó en stage (`git add`) los archivos rt02; este agente no hizo `git add`.

## 8. Pendientes / no cubierto
- Postgres (FOR UPDATE, concurrencia real) fuera de alcance (solo SQLite).
- Proveedores, compras y costo: fuera de alcance por restricción; por eso el P&G no tiene costo.
- `pos_print_manager` y `pos_print_core/infrastructure/adapters`: excluidos.
