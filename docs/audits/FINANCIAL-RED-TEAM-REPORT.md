# Informe consolidado — Red team financiero de Venty POS

Fecha: 2026-12-01 · Rama `feat/tax-engine` (árbol local sin commitear) · Repos: front-back-server (back), pkg-hook (hook), front-admin-storev2 (admin), exact-cart-totals (motor), pkg-components (comp, solo baseline).
Fuentes: `docs/audits/red-team/01-matematica.md` … `07-auditor.md`, `docs/audits/AUDIT-BRIEF.md`, `docs/checklists/POS-TAX-FINANCIAL-READINESS.md` y la remediación aplicada después (vueltas 1–3 y RT-08-01).
Checklist de trazabilidad: `docs/checklists/FINANCIAL-RED-TEAM-READINESS.md`.

## 1. Resumen ejecutivo

- 6 agentes de ataque (01–06) y 1 auditor independiente (07). 45 hallazgos con ID: **P0 1 · P1 6 · P2 6 · P3 32**. Corregidos **21** (P0 1/1, P1 5/6, P2 3/6, P3 12/32). Abiertos 24: 1 P1 y 2 P2 dependen de decisiones (D-11, D-12, D-13) o de R5.05; el resto son P3.
- El P0 (**RT-08-01**, la venta bloqueada por `BAD_USER_INPUT` en `ExtProductFoodInput`) lo reportó el usuario. El red team no lo detectó (falso negativo): sus pruebas armaban el payload a mano, sin pasar por las filas reales del catálogo. Está corregido con una lista blanca en pkg-hook.
- Matemática: 0 discrepancias motor↔oráculo en 130.000 casos válidos. Front↔back: 0 diferencias en 30/30 carritos con semilla. Caso de referencia de 277.000: cuadra en el diario, GraphQL, el exporte, la caja y `taxReport`. Modelo de estados: 0 divergencias en 4.000 transiciones. Stress: 11.000 ventas sin duplicados ni descuadres. Intermitencia: 0/1.800.
- Mutation testing: 98 mutantes, 90 muertos, 8 sobrevivientes (1 equivalente).
- Veredicto (§23): **apto con restricciones** para operar en SQLite local sin impuestos activos, o con impuestos y clasificación explícita. **No apto para distribución** mientras sigan abiertos RT-03-01 (D-11), la publicación del motor (R1.02/TAX-PUB) y la verificación en PostgreSQL.

## 2. Alcance

Cálculo monetario (motor, hook, recibo, scalar `Money`), contabilidad y P&G, tributación (resolución de impuestos, versionado, reporte fiscal, bolsa), ventas/pagos/caja/redondeo, inventario/reservas/migraciones/concurrencia, contratos GraphQL, permisos y suscripciones WS, y la manipulación desde el cliente. Fuera de alcance: DIAN/facturación electrónica, compras y costo (no existe el módulo), `pos_print_manager` y `pos_print_core/infrastructure/adapters` (cambios ajenos en curso).

## 3. Limitaciones

- **Solo SQLite**: sin PostgreSQL, sin Docker y sin datos reales. La base dev se leyó con `sqlite3 -readonly`.
- SQLite serializa las escrituras: `lock: UPDATE`/`FOR UPDATE` no hacen nada y las carreras de *lost update* bajo `READ COMMITTED` no se manifiestan igual.
- **Lo que solo se verifica en PG** (pendiente; `integration-postgres.yml` sin ejecutar, R9.03/N27):
  - RT-05-02 con una venta concurrente y el lock real.
  - `ProductChangeStockSubscriber`, retirado en H8.
  - La FK `sale_tax_lines` con `pg_constraint.convalidated` (H13 añade el chequeo; no se ejecutó en PG).
  - El índice parcial (`indpred`) de RT-05-04/H12.
  - `CREATE INDEX CONCURRENTLY`, los índices `INVALID`, `lock_timeout`/`statement_timeout`/`55P03` y `NOT VALID`.
  - `TENANT_SCHEMA_OUTDATED` con varias réplicas.
  - Las métricas de rendimiento.
- Mutación ejecutada sobre copias con restauración verificada (sha256/`cmp`). Hubo incidentes de `git add` ajenos en paralelo (informes 02, 04); el `.env` llegó a estar en stage por un proceso externo y no se inspeccionó.
- Las 24 preguntas del §51 están guardadas en `AUDIT-BRIEF.md` (sección "Red team §51") y se responden en §24.

## 4. Entornos

| Repo | Versión/entorno |
|---|---|
| back | Node + jest 30.1.2 (ts-jest), sandbox `createTenantSandbox` sobre un SQLite temporal |
| hook | jest (`*.test.ts`; las `.tsx` no corren, RT-06-07/N7) |
| admin | jest `jest.config.ts`; motor por alias a la 16 de pkg-hook (`next.config.mjs:139`, `jest.config.ts:17`) |
| motor | `node --test`, `exact-cart-totals@16.0.0` local (sin publicar: TAX-PUB) |

## 5. Baseline (antes del red team)

| Repo | Resultado |
|---|---|
| back | 179 suites / 1.368 tests, `tsc` 0 (último registro: lote 5 + re-auditoría). Parciales de los agentes: accounting+reports 12/146; taxes+merchant_legal+status_order 39/323; stock+tables+pending+db 34/219 |
| hook | 34 suites / 309 tests |
| comp | 89 suites / 620 tests |
| admin | 87 suites / 533 tests; `tsc` 1.149 errores preexistentes (RT-06-05) |
| motor | 19 tests + `test:properties` (10.000 semillas) |

## 6. Metodología

- Oráculos independientes escritos a mano, en centavos y BigInt, sin tolerancias. La contabilidad usa un oráculo por código PUC y un reconciliador SQL propio (`support/rt02-reconciler.ts`, 11 categorías) que no importa el código productivo.
- Convención: `it.failing`/`test.failing`/`todo` = hallazgo REPRODUCIDO. La suite queda en verde mientras el defecto exista y pasa a prueba normal al corregirlo.
- Camino real: `registerSalesStore`, `cash.operations`, `refunds.request`, los resolvers y `applyAuthorization`/`wsSchema` reales.
- Mutación manual (scripts externos `/tmp/rt0*`) con restauración verificada. Un mutante cuenta como muerto si aparece un fallo que no estaba en la línea base.
- Propiedades con semilla reproducible, un modelo de estados con oráculo propio, stress de 2 tenants con 3 cajeros, intermitencia N=20 e inyección de fallos en 16 puntos.
- El auditor 07 re-verificó los P1/P2 contra el código y reasignó prioridades. La remediación se hizo en 3 vueltas, y la re-auditoría descartó 5 falsos positivos.

## 7. Matriz de cobertura

| Dimensión | Motor | Hook | Back | Admin |
|---|---|---|---|---|
| Precios diminutos/enormes, cantidades, tarifas decimales | 100k | 10k | 5k | — |
| Incluido/excluido/PER_UNIT, bolsa, cortesía | ✔ | ✔ (rt03-bag) | rt03-tax-matrix | — |
| Descuento %/AMOUNT/100 %, legacy acumulado | 10k+10k | ✔ | rt06-client-tamper | — |
| Entradas inválidas (27 valores × 10 campos) | 270 | ✔ | scalar `Money` | `sumMoney` |
| Residuos/orden/determinismo | 10k | — | — | — |
| Reglas contables (22 filas), caso de referencia, replay, mapeos | — | — | rt02 | — |
| Matriz tributaria (~40 escenarios), versionado, cortes D-1 | — | — | rt03 | — |
| Rutas de cobro (27), idempotencia, redondeo, pago mixto | — | payload real de `useSales` | rt04 | — |
| Stock/mesas/pendientes, migraciones, fault injection, modelo, stress | — | — | rt05 | — |
| Permisos (5 roles × 20 ops), WS, 33 payloads alterados, 30 carritos | — | rt06-front-guards | rt06 | rt06-sum-money |
| Contrato del input de adicionales (RT-08-01) | — | extra-input.utils | — | — |

## 8. Casos ejecutados (conteos de los informes)

| Agente | Tests creados | Casos |
|---|---|---|
| 01 Matemática | motor `red-team-properties` (10 tests), hook `money-minor.redteam` (7), back `money.redteam` (7) | motor ≈130.300; hook 120.000; back 105.000 |
| 02 Contabilidad | `rt02-reference` (19) + `rt02-posting-matrix` (30) = 49 | 22 reglas; caso de referencia; 10 anomalías sembradas detectadas 10/10 |
| 03 Tributación | `rt03-tax-matrix` (42), `rt03-tax-report` (13), `rt03-profile-versions` (3), hook `rt03-bag` (5) = 63 | ~40 escenarios + 9 de bolsa |
| 04 Pagos/caja | `rt04-checkout-routes` (7) | 27 rutas legítimas + 5 rechazos de diseño; 9 montos de redondeo |
| 05 Inventario | `rt05-stock-integrity` (20), `rt05-fault-injection` (16), `rt05-migrations` (8), `rt05-model-stress` | 4.000 transiciones; 1.000 + 10.000 ventas; 16 puntos de fallo; 1.800 ejecuciones de intermitencia |
| 06 Front/GraphQL/permisos | `rt06-permission-matrix` (19), `rt06-client-tamper` (27), hook `rt06-front-guards` (8), admin `rt06-sum-money` (4) = 58 | 33 payloads; 30 carritos; 5 roles × 20 operaciones |
| 07 Auditor | — | 25 ítems re-verificados; 10 falsos negativos señalados |
| Remediación | `extra-input.utils.test.ts` y los tests de H1–H16/R1–R5 | — |

## 9. Hallazgos (estado final)

Estados: CORREGIDO · ABIERTO · DECISIÓN (espera al contador o al propietario) · BLOQUEADO. Las ubicaciones `archivo:línea` son las del informe original, antes de la corrección.

| ID | P | Repo | `archivo:línea` | Estado final |
|---|---|---|---|---|
| RT-08-01 | P0 | hook | `src/hooks/useSales/helpers/extra-input.utils.ts` (`toExtraInput`/`toOptionalInput`) | CORREGIDO (lista blanca + test + mutante muerto) |
| RT-04-01 | P1 | hook, admin | `useSales/index.ts:169-173,1436`; `ModalSales/index.jsx:59` | CORREGIDO (H1) |
| RT-06-01 | P1 | back | `ws-schema.ts:136-224`; `server.ts:353-375` | CORREGIDO (H2 + R1: revalidación de membresía con caché de 30 s) |
| RT-05-02 | P1 | back | `stock.resolver.ts:217,249`; `stock/service/index.ts:208-214` | CORREGIDO en SQLite (H3 + R5); PG sin verificar |
| RT-05-01 | P1 | back | `sequelize.controller.repository.ts:80,160-162` | CORREGIDO (H4) |
| RT-06-04 | P1 | back | `register-sale.usecase.ts:525-532` | CORREGIDO (H5, `SaleValidationError`) |
| RT-03-01 | P1 | back | `taxes/domain/resolve-line-tax.ts:67-68` | DECISIÓN D-11 (`it.failing` vigente) |
| RT-06-03 | P2 | back | `products.resolver.ts:536` | CORREGIDO (H6 + R2: solo con `taxEnabled`) |
| RT-05-03 | P2 | back | `inventory-ledger.ts:238-249` | CORREGIDO (H7 + R4) |
| RT-04-03 | P2 | back | `register-sale-payment.ts:54` | CORREGIDO (H14, prueba DOWN sin consentimiento) |
| RT-06-02 | P2 | back | `register-sale.usecase.ts:420`; `operation-policies.ts:344` | DECISIÓN D-12 |
| RT-03-04 | P2 | back | `register-sale.usecase.ts:222`; `tax-diagnostics.ts:80-83` | DECISIÓN D-13 (`it.failing` vigente) |
| RT-03-03 | P2 | back | `register-sale.usecase.ts:215` | BLOQUEADO por R5.05 (H15) |
| RT-01-02 | P3 | motor | `exact-cart-totals/src/tax.ts:69` | CORREGIDO (H11; requiere publicar el motor) |
| RT-01-06 | P3 | back | `pos_print_core/domain/services/receipt-totals.ts:57-60` | CORREGIDO (H11, `fin()`) |
| RT-01-07 | P3 | back | `taxes/domain/tax-report.ts:199-202` | CORREGIDO (H11, `TAX_REPORT_INVALID_AMOUNT`) |
| RT-06-06 | P3 | admin | `finance/taxes/helpers.ts:33-41` | CORREGIDO (H11, null → "—") |
| RT-02-03 | P3 | back | `accounting/application/record-operations.ts:62,80-81` | CORREGIDO (H11) |
| RT-02-01 | P3 | back, admin | `report-data.helpers.ts:554-558`; `ProfitTab.tsx:54-58` | CORREGIDO con rótulo neutro (H10); rótulo final D-15 |
| RT-02-02 | P3 | back | `accounting/domain/posting-rules.ts:146` | CORREGIDO (`sourceId` determinista) |
| RT-02-04 | P3 | back | `posting-rules.ts:246-247` | CORREGIDO |
| RT-03-06 (N28) | P3 | back | `taxes/infrastructure/tax-report.query.ts:167-168` | CORREGIDO (H9) |
| RT-05-04 (N36) | P3 | back | `20261201170000-…-unique-enforced.ts:38-41` | CORREGIDO (H12); PG sin verificar |
| RT-05-05 (N31) | P3 | back | `unique-index-check.ts:15`; `repair-unique-indexes.ts:42` | CORREGIDO (H13, `saleTaxLinesFkHealth`); PG sin verificar |
| RT-05-06 | P3 | back | `posting-rules.ts:63` | CORREGIDO (H16, `ACCOUNTING_SETTLEMENT_INCONSISTENT`) |
| RT-01-01 | P3 | motor, back | `money.ts:21`; `sale-pricing.ts:14` | ABIERTO (`todo`) |
| RT-01-03 | P3 | motor, hook | `money.ts:32`; `money-minor.utils.ts:44` | ABIERTO (`todo`/`test.failing`) |
| RT-01-05 | P3 | hook | `money-minor.utils.ts:34-37,96-121` | ABIERTO (`test.failing` ×2) |
| RT-01-08 | P3 | back | `graphql/scalars/money.scalar.ts:34` | ABIERTO (`test.failing`) |
| S-01 | P3 | hook | `useSales/index.ts:1281-1286` | ABIERTO (inalcanzable en el admin) |
| RT-02-05 | P3 | back | `accounting/application/ledger.ts:19-27` | ABIERTO (comportamiento documentado) |
| RT-02-06 | P3 | back | `ledger.ts:48-50` | ABIERTO (riesgo operativo) |
| RT-02-07 | P3 | back | `accounting-mappings.ts:56-60` | ABIERTO (observación) |
| RT-02-08 | P3 | back | `ledger.ts:57-58`; `accounting-queries.ts` | ABIERTO (brecha de prueba; M05/M18 vivos) |
| RT-03-02 | P3 | motor | `exact-cart-totals/src/cart-totals.ts:177` | DECISIÓN D-14 (`it.failing`) |
| RT-03-05 | P3 | back | `taxes/domain/tax-profile.ts:92` | ABIERTO |
| RT-03-07 | P3 | back | `sales_refunds/domain/refund-math.ts:76` | ABIERTO (`it.failing`) |
| RT-04-02 | P3 | back | `register-sale-payment.ts:28` | ABIERTO (brecha de prueba, M05 vivo) |
| RT-04-04 | P3 | back | `cash-money.ts:40` | ABIERTO (casi equivalente, M03 vivo) |
| RT-04-05 | P3 | back | `cash-money.ts` `balance()` | ABIERTO (sin pruebas, M07 vivo) |
| RT-05-07 | P3 | back | `stock/service/index.ts:73-80,171-194` | ABIERTO (latente, sin llamadores) |
| RT-05-08 | P3 | back | `migrations/umzug.config.ts` | ABIERTO (observación) |
| RT-06-05 | P3 | admin | `ViewOrder/helpers/order-financials.ts:3` y otros | ABIERTO (TS2305) |
| RT-06-07 (N7) | P3 | hook | `pkg-hook/jest.config.ts:8` | ABIERTO (requiere instalar devDeps: RA) |
| RT-06-08 | P3 | back | `operation-policies` (`taxProfileImpact`, `stockReconciliation`) | ABIERTO (sospecha; decidir si es intencional) |

- Fuera de la tabla: sospechas S-02..S-06 (P3, sin reproducción) y la observación 4c de RT-03 (franquicia con INC_8 explícito).
- Pendiente de código: la carrera del restock de extras (`product-extra.resolver.ts:204`), con el mismo patrón que RT-05-02.
- **Falsos positivos de la re-auditoría:** R3, R6, R7, R8 y "versión v15 del motor en el admin": el admin usa un alias a la 16 (`next.config.mjs:139`, `jest.config.ts:17`).

## 10. Evidencias

- Cada hallazgo tiene una prueba nombrada con su ID en los archivos de §8. Los abiertos quedan como `it.failing`/`test.failing`/`todo`:
  - back: RT-03-01/02/03/04/07 y RT-01-08;
  - hook: RT-01-03/05/05b;
  - motor: RT-01-01/03.
- Al pasar a `it` se fijaron estos corregidos: RT-02-01..04, RT-05-01..05, RT-06-01/04/06, RT-03-06, RT-01-06/07.
- Base dev de RT-04: `app_configurations`, `payment_methods`, caja `1bc57e6e` y la cronología de PAY-5 (07:38–07:40 UTC). Ver `04-ventas-pagos-caja.md`.
- Mutación: tablas completas en cada informe (§7 de 01, 02 y 05; §6 de 03; §Mutación de 04; §8 de 06).

## 11. Correcciones aplicadas

- **Vuelta 1:**
  - H1 RT-04-01: referencia obligatoria en `paymentGate`/`canSubmit`; ya no se borra sola.
  - H2 RT-06-01: WS autenticado y filtrado por tenant/usuario.
  - H3 RT-05-02: `restockProduct` en transacción + lock.
  - H4 RT-05-01: no-op si `manageStock` no cambia.
  - H5 RT-06-04: `SaleValidationError` como rechazo definitivo.
  - H6 RT-06-03: permiso fiscal al mover de categoría.
  - H7 RT-05-03: re-reserva de pendientes.
  - H8: subscriber muerto retirado.
  - H9 N28: devoluciones con la familia congelada.
  - H10 RT-02-01: P&G con `incomplete`/`incompleteReasons` y rótulos neutros.
  - H11: inválido → error en el motor (`computeLineTax`, `productMinor`), en el ticket (`fin()`), en `tax-report cents()`, en `sumMoney` del admin (null → "—") y en `record-operations`.
  - H12 N36: UNIQUE parcial no cuenta.
  - H13 N31: `saleTaxLinesFkHealth`.
  - H14: prueba de redondeo DOWN.
  - H16: `ACCOUNTING_SETTLEMENT_INCONSISTENT`.
  - RT-02-02: `sourceId` determinista.
  - RT-02-04: movimientos ≤ 0 o con dirección incoherente, rechazados.
- **Vueltas 2-3:**
  - R1: el WS ya no se corta a los 15 min por vencimiento del token; revalida la membresía con caché de 30 s.
  - R2: el permiso de categoría solo aplica con `taxEnabled`.
  - R4: `recommitWaitlist` sin un `catch` que se trague errores.
  - R5: los eventos de stock se emiten después del commit.
- **RT-08-01 (P0):** `pkg-hook useSales` enviaba los adicionales con `reservedStock`/`availableStock` (campos de catálogo del lote 4) y GraphQL rechazaba `ExtProductFoodInput`. Ahora `toExtraInput`/`toOptionalInput` copian solo los campos del input. Tiene test y un mutante que muere.
- **Lección:** los tests de contrato front→back deben construirse con las filas reales que devuelve la consulta, no con payloads escritos a mano.

## 12. Pruebas de regresión

- Suites permanentes: los 13 archivos `rt0*` del back, `money.redteam` (back y hook), `rt03-bag`/`rt06-front-guards`/`extra-input.utils` (hook), `rt06-sum-money` (admin) y `red-team-properties` (motor).
- Scripts permanentes del back (`package.json`):

| Script | Qué ejecuta | Resultado (2026-12-01) |
|---|---|---|
| `npm run test:financial` | todos los `/rt0[1-9]-` + `money.redteam` (incluye el modelo con los valores por defecto: 500 × 8 y stress de 1.000) | 13/13 suites, 234/234 tests, 114,6 s |
| `npm run test:accounting` | `src/modules/accounting` + `src/modules/reports` | 14 suites / 198 tests OK, 6,0 s |
| `npm run test:tax` | `taxes`, `merchant_legal`, `rt03-tax-matrix`, `sale-taxes`, `brief-cases` | 26 suites / 211 tests OK, 7,1 s |
| `npm run test:financial:reconciliation` | `rt02-reference`, `rt02-posting-matrix`, `rt03-tax-report`, `tax-report.reconciliation`, `stock-reconciliation`, `sales_reconciliation`, `brief-cases` | 8 suites / 104 tests OK, 4,9 s |
| `npm run test:financial:stress` | `rt05-model-stress` con `RT05_STRESS=10000`, `RT05_SEQS=500`, `RT05_STEPS=8`, `RT05_SEED=20261201` (se pueden sobrescribir por entorno) | 3/3 tests, 10.000/10.000 ventas OK, 0 divergencias, 230,5 s |
| `npm run test:financial:properties` | `../exact-cart-totals` `test:properties:redteam` (`RT_FULL=1`) + `money.redteam` del back | motor 11 tests: 9 pass, 2 todo, 0 fail (20,4 s); back 7/7 OK |

- Ejemplo: `RT05_STRESS=2000 npm run test:financial:stress`.
- Para reproducir una semilla del motor: `RT_SEED=<k> node --test test/red-team-properties.test.mjs` (en exact-cart-totals).
- El script de propiedades requiere que `exact-cart-totals` esté junto al back (`../exact-cart-totals`).

### 12.1 Corridas largas

- `npm run test:financial`: 13/13 suites, 234/234 tests, 114,6 s. Incluye el modelo 500×8 y el stress de 1.000.
- `npm run test:financial:stress` (re-corrida tras la remediación): 3/3 tests, 230,5 s.
  - Modelo: 500 secuencias × 8 pasos (semilla 20261201), 0 divergencias, 77,6 s.
  - Stress: 10.000 ventas, 10.000 OK, 0 fallos, 359 devoluciones, 315 reintentos duplicados, 52 cancelaciones, 149,5 s (15 ms/venta).
  - Heap: 562 → 1.148 MB de pico (RSS 930 MB). Es más alto que el pico de 890 MB del informe 05; el crecimiento de memoria sigue sin analizarse.

## 13. Resultados matemáticos

- 0 discrepancias motor↔oráculo en 130.000 casos válidos; los invariantes de §3 de 01 se cumplen en BigInt exacto.
- El orden de las líneas cambia `netTotal` en 2 de 10.000 casos con tarifa: es el desempate legítimo del mayor residuo (MON-7), y cada permutación coincide con su oráculo.
- Diferencial: `exactLineAmount`/`multiplyMoneyCents`/`cartLinesTotal`/`percentMoneyCents`/`Money.serialize`/`buildReceiptTotals` idénticos al motor y al oráculo. Las diferencias legítimas están documentadas.
- Redondeo de efectivo (unidad 50, DOWN con consentimiento):
  - 1/30/49 → `CASH_ROUNDING_TO_ZERO`.
  - 73 → 50 · 1.049 → 1.000 · 1.051 → 1.050 · 19.999 → 19.950 · 500,50 → 500.
  - Ninguna venta positiva se liquida en 0.

## 14. Conciliaciones — caso de referencia (277.000)

Ventas del 30-nov (Bogotá) por el camino real: sesión abierta con 200.000, gasto de 20.000 y devolución total del producto IVA19.

| Cifra | Antes de la devolución | Después |
|---|---:|---:|
| Ventas (netTotal) | 277.000 | — |
| Ingreso 4135 (neto de 4175) | 250.000 | 150.000 |
| IVA 2408 | 19.000 | 0 |
| INC 2495 | 8.000 | 8.000 |
| Propina 2380 (no ingreso) | 10.000 | 10.000 |
| Recaudo | 287.000 | 168.000 |
| Gasto 5195 | 20.000 | 20.000 |
| Diferencia del periodo | 230.000 | 130.000 |
| Caja 1105 = `expectedBalanceMinor` | 359.000 | 240.000 |

- Balance de comprobación con Σ = 0.
- `taxReport.reconciliation.balanced = true`: 2408/2495 sin diferencia.
- Reconciliador: 0 anomalías en los datos reales y 10/10 anomalías sembradas detectadas.
- Venta de las 23:30 del 30-nov → `accountingDate` 2026-11-30.
- Stock: `stockReconciliation` sin descuadres en el modelo y el stress, salvo los RT documentados y ya corregidos.

## 15. Resultados contables

- 22 reglas de asiento verificadas por código PUC. Cuadre, fecha Bogotá, `sourceType`/`sourceId`, dimensiones y unicidad, OK.
- No cuentan como ingreso: IVA, INC, INC_BOLSA, propina, cambio, apertura de caja, anticipo (1330) ni retiros/traslados.
- Replay: mismo hash en `registerSalesStore`, en los movimientos y en el reproceso tras un fallo (sin hueco de numeración). Un replay con otro importe responde `IDEMPOTENCY_CONFLICT`.
- Corregidos: P&G con `incomplete` y rótulo neutro (RT-02-01), `sourceId` determinista (RT-02-02), snapshot inválido → error (RT-02-03) y movimiento ≤ 0 o con dirección incoherente rechazado (RT-02-04).
- Abierto: prueba del filtro `idStore` con dos tiendas en el mismo esquema (RT-02-08).

## 16. Mutation testing (totales por agente)

| Agente | Mutantes | Detectados | Sobrevivientes |
|---|---:|---:|---:|
| 01 Matemática (motor) | 18 | 17 | 1 (M10, equivalente). Sin las pruebas RT sobrevivían M09 y M17 |
| 02 Contabilidad | 20 | 18 | 2 (M05, M18: filtro `idStore`, RT-02-08) |
| 03 Tributación (+2 guards de la remediación) | 20 | 20 | 0 (M18 sobrevivía; lo mató un test nuevo) |
| 04 Pagos/caja | 13 | 9 | 4 (M03, M05, M06, M07). M06 lo cubre H14; el mutante no se re-ejecutó |
| 05 Inventario | 12 | 11 | 1 (M03 `releasedQty`, casi equivalente) |
| 06 Front/permisos | 14 | 14 | 0 |
| RT-08-01 | 1 | 1 | 0 |
| **Total** | **98** | **90** | **8** (1 equivalente) |

Puntuación: 91,8 %; 92,8 % sin el equivalente.

## 17. Property-based

| Suite | Casos | Semilla |
|---|---:|---|
| Motor `red-team-properties` (`RT_FULL=1`) | ≈130.300 (100k monetarios, 10k combinaciones, 10k residuos, 10k legacy, 270 inválidos, 15 extremos) | `RT_SEED`; conteos con `RT_MONEY`/`RT_COMBO`/`RT_RESIDUE` |
| Motor `test:properties` | 10.000 | `PROPERTY_SEEDS=10000` |
| Hook `money-minor.redteam` | 120.000 | `RT_SEEDS` |
| Back `money.redteam` | 105.000 | fija en el test |
| Back `rt06-client-tamper` | 30 carritos | `LCG(20261201)` |
| Back modelo `rt05-model-stress` | 500 secuencias × 8 = 4.000 transiciones | `RT05_SEED=20261201` |

Total: ≈365.330 casos generativos + 4.000 transiciones.

## 18. Stress (SQLite; no se extrapola a PG)

| N | OK | Fallos | Devoluciones | Reintentos duplicados | Tiempo | ms/venta | Heap pico | Diferencias |
|---|---|---|---|---|---|---|---|---|
| 1.000 | 1.000 | 0 | 23 | 30 | 31,5 s | 31,5 | 607 MB | 0 |
| 10.000 | 10.000 | 0 | 330 | 315 | 172,6 s | 17,3 | 890 MB | 0 |
| 10.000 (re-corrida post-remediación) | 10.000 | 0 | 359 | 315 | 149,5 s | 15 | 1.148 MB | 0 |

2 tenants, 3 cajeros, lotes de 10 en paralelo y conciliación cada 200 ventas. El heap crece ~250 MB; no se analizó si es una fuga.

## 19. Intermitencia

- N=20 × 14 suites (90 tests): 1.800 ejecuciones, 0 fallos.
- La garantía de N20 viene de `settleInventoryFlushes()` en el teardown.
- Fault injection: 16/16 puntos con todo o nada. El reintento con la misma referencia da 1 venta, 1 cobro y 1 movimiento.

## 20. Riesgos residuales

1. **RT-03-01 (P1, D-11):** un restaurante no responsable de INC con categoría CIIU 56 cobra y declara INC (881 por cada 11.900).
2. **RT-06-02 (D-12):** cortesía o descuento del 100 % con solo `orders.create`.
3. **RT-03-04 (D-13):** el NO_GRAVADO por falta de clasificación no se distingue del NO_GRAVADO legal.
4. **RT-03-03 (bloqueado por R5.05):** la bolsa vendida como extra no causa INC_BOLSA.
5. Carrera del restock de extras (`product-extra.resolver.ts:204`).
6. Nada verificado en PostgreSQL (concurrencia, FK, índices parciales, réplicas).
7. El motor 16 sin publicar (TAX-PUB): la corrección RT-01-02 no llega a los consumidores sin el alias.
8. P3 abiertos de validación de bordes (RT-01-01/03/05/08) y brechas de prueba (RT-02-08, RT-04-02/04/05).
9. Falsos negativos del 07 aún sin prueba dedicada: eventos WS duplicados, importación Excel con categoría y pendientes con `free` cobrados por otro rol.
10. Proceso: en paralelo hubo `git add` ajenos y el `.env` llegó a estar en stage. Revisar el índice antes de cualquier commit.

## 21. Decisiones pendientes

| ID | Responsable | Pregunta |
|---|---|---|
| D-11 (RT-03-01) | Contador | Restaurante CIIU 56 no responsable de INC: ¿NO_GRAVADO explícito de la tienda o flag `incResponsible` en el perfil versionado? |
| D-12 (RT-06-02) | Propietario | Rol y umbral para cortesías y descuentos |
| D-13 (RT-03-04) | Propietario | Productos sin clasificar con impuestos activos: ¿bloquear o marcar (`taxSource`)? |
| D-14 (RT-03-02) | Contador | ¿La bolsa regalada causa INC_BOLSA a cargo del comercio? |
| D-15 (RT-02-01) | Contador | Rótulo definitivo del P&G sin costo de ventas |
| D-10 | Propietario | Confirmar la referencia obligatoria en tarjeta y transferencia (ya aplicada) |
| D-4 | Propietario | ¿Puede un administrador no propietario cambiar la fiscalidad heredada? |

## 22. Verificación final (corridas del orquestador)

- back: 197 suites / 1.634 tests; `tsc` 0 (sin `pos_print_*`).
- pkg-hook: 337 tests + build.
- admin: 539 tests.
- motor: 28 pass + 2 todo; `test:properties` y `test:properties:redteam` en verde.

## 23. Veredicto técnico

- **Matemática:** sólida. 0 discrepancias en 130.000 casos y frontera de inválidos endurecida. Quedan bordes P3.
- **Contabilidad:** correcta en el camino real, con caso de referencia y reconciliador independiente.
- **Tributación:** correcta en la matriz, salvo RT-03-01 (P1), que depende del contador.
- **Pagos y caja:** correctos tras H1/H5.
- **Inventario:** correcto en SQLite tras H3/H4/H7/R5.
- **Seguridad:** WS cerrado (H2/R1).
- **Contrato front→back:** la falla real fue RT-08-01; está corregida y su lección queda documentada.
- **Distribución:** **NO APTA** hasta cerrar D-11, publicar el motor (TAX-PUB/R1.02-R1.03) y correr la suite en PostgreSQL. **APTA CON RESTRICCIONES** para la operación local actual (SQLite, tenant sin INC o con clasificación explícita, sin split de pagos).

## 24. Respuestas a las 24 preguntas del §51

El texto de las preguntas está en `docs/audits/AUDIT-BRIEF.md`, sección "Red team §51".

1. **¿Cuántas pruebas existían antes?** 2.229, sin contar pkg-components:
   - back: 1.368 tests en 179 suites (último registro, lote 5 + re-auditoría);
   - hook: 309;
   - admin: 533;
   - motor: 19, más `test:properties` con 10.000 semillas.

   pkg-components tenía 620 y no cambió (informe §5).
2. **¿Cuántas pruebas nuevas creaste?** +311: back +266, hook +28, admin +6, motor +11. Hoy hay 2.540: back 1.634 en 197 suites; hook 337; admin 539; motor 30 (28 pass + 2 todo).
   - Es una cota superior: incluye la pasada corta N29–N34 del lote 5, que no tiene conteo propio.
   - Archivos creados por el red team: 13 `rt0*` y `money.redteam` en el back; `money-minor.redteam`, `rt03-bag`, `rt06-front-guards` y `extra-input.utils` en el hook; `rt06-sum-money` en el admin; `red-team-properties` en el motor.
3. **¿Cuántos casos generativos ejecutaste?** ≈365.330 casos más 4.000 transiciones de modelo.
   - Motor: 130.300 en `test:properties:redteam` y 10.000 en `test:properties`.
   - Hook: 120.000.
   - Back: 105.000 en `money.redteam` y 30 carritos con `LCG(20261201)`.
   - Modelo: 500 × 8 transiciones con `RT05_SEED=20261201`.
4. **¿Cuántos mutantes financieros detectaste?** 90 de 98 (§16):
   - 01: 17/18;
   - 02: 18/20;
   - 03: 20/20;
   - 04: 9/13;
   - 05: 11/12;
   - 06: 14/14;
   - RT-08-01: 1/1.
5. **¿Cuántos mutantes sobrevivieron?** 8:
   - 01-M10, que es equivalente;
   - 02-M05 y 02-M18 (filtro `idStore`, RT-02-08);
   - 04-M03, 04-M05 y 04-M07;
   - 04-M06: la prueba de H14 lo cubre, pero el mutante no se volvió a ejecutar;
   - 05-M03 (`releasedQty`).
6. **¿Cuántos bugs nuevos descubriste?** 45 con ID, más 5 sospechas P3 (S-02..S-06). Uno de los 45, RT-08-01, lo descubrió el usuario y no el red team.
7. **¿Cuántos P0, P1, P2 y P3?**
   - P0 1: RT-08-01.
   - P1 6: RT-04-01, RT-06-01, RT-05-02, RT-05-01, RT-06-04 y RT-03-01.
   - P2 6: RT-06-02, RT-06-03, RT-05-03, RT-03-04, RT-03-03 y RT-04-03.
   - P3 32.
8. **¿Cuántos corregiste?** 21: P0 1/1, P1 5/6, P2 3/6 y P3 12/32 (tabla §9, remediación H1–H16, R1–R5 y RT-08-01).
   - Quedan 24 abiertos.
   - 4 esperan decisión: D-11 (RT-03-01), D-12 (RT-06-02), D-13 (RT-03-04) y D-14 (RT-03-02).
   - 1 está bloqueado: RT-03-03 por R5.05.
9. **¿Qué diferencias financieras detectaste?**
   - RT-03-01: INC 881,48 cobrado por cada 11.900 a un no responsable. Abierto.
   - RT-03-02: −73 por bolsa regalada. Abierto.
   - RT-03-03: INC_BOLSA −73 y +15,97 de IVA en la bolsa vendida como extra. Bloqueado.
   - RT-03-07: devolución de bolsa de 72,99 en vez de 73. Abierto; se compensa en la siguiente.
   - RT-01-01: un precio menor de medio centavo da 0. Abierto.
   - RT-01-02: una cantidad inválida da impuesto 0. Corregido.
   - RT-01-08: −0,004 desde unos 5,6·10¹². Abierto.
   - RT-05-01: +5 unidades fantasma. Corregido.
   - RT-05-02: kardex en 30 con stock en 20. Corregido.

   Fuera de eso, 0 diferencias motor↔oráculo en 130.000 casos.
10. **¿Se produjeron asientos contables incorrectos?** No en el camino real: el caso de referencia da Σ = 0 y el reconciliador encuentra 0 anomalías (02 §4-5). Sí en las reglas puras con entradas anómalas, todo corregido:
    - RT-02-02: segundo asiento posible con el split activado.
    - RT-02-03: un snapshot nulo dejaba el IVA sin revertir.
    - RT-02-04: un importe negativo invertía el gasto.
11. **¿Se duplicaron ventas o pagos?** No:
    - el replay da Δ = 1 venta, 1 pago y 1 asiento (rt04);
    - 0 `pCodeRef` repetidos y 0 cobros dobles en 11.000 ventas de stress;
    - 16/16 puntos de fallo con todo o nada (`rt05-fault-injection`).

    RT-02-02 era un riesgo latente de asiento duplicado; está corregido.
12. **¿Se duplicaron impuestos?** No. El pago mixto deja el IVA una sola vez (`brief-cases` caso 11 y la regla de split), y el mutante 02-M02 ("IVA duplicado") muere.
13. **¿Se detectaron errores en devoluciones?** Sí:
    - RT-03-06 (N28): familia del catálogo vigente que descuadraba la conciliación. Corregido en H9.
    - RT-02-03: devolución sin revertir el IVA con datos nulos. Corregido.
    - RT-03-07: bolsa a 72,99. Abierto.

    Los casos 8 (10.710) y la devolución total del caso de referencia cuadran.
14. **¿Se detectaron errores de caja?**
    - RT-04-01 (P1): la UI dejaba confirmar sin referencia y la borraba sola. Corregido en H1.
    - Brechas de prueba RT-04-02/04/05 y RT-04-03, esta última cubierta por H14.

    La caja esperada cuadra: 25.425.000 en rt04 y 359.000→240.000 en el caso de referencia. Ninguna venta positiva se liquida en 0.
15. **¿Se detectaron errores de inventario?** Sí:
    - RT-05-01 (P1), corregido en H4.
    - RT-05-02 (P1), corregido en H3 + R5; falta verificarlo en PG.
    - RT-05-03 (P2), corregido en H7 + R4.
    - RT-05-07: API legada latente. Abierto.
    - Carrera del restock de extras (`product-extra.resolver.ts:204`). Abierto.
16. **¿Se detectaron errores históricos?** Sí:
    - RT-03-06: las devoluciones usaban la familia del catálogo vigente. Corregido.
    - RT-02-01 dependía de la presentación.

    Ventas con snapshot congelado y cambios programados (casos 16-17, V1, `rt03-profile-versions`): OK. Las ventas antiguas no se recalculan.
17. **¿Se detectaron discrepancias entre frontend y backend?** Sí.
    - **RT-08-01 (P0):** `useSales` enviaba los adicionales con `reservedStock`/`availableStock` y `ExtProductFoodInput` devolvía `BAD_USER_INPUT`. Corregido con la lista blanca `extra-input.utils.ts`.
    - Fue un falso negativo del red team: sus pruebas armaban el payload a mano.
    - RT-04-01: la UI permitía confirmar algo que el back rechazaba.
    - RT-06-04: el back devolvía un error definitivo que el hook leía como pago ambiguo.

    En montos, 0 diferencias en 30/30 carritos, en 27 rutas y en la bolsa (B1-B5).
18. **¿Se detectaron problemas de permisos?** Sí:
    - RT-06-01: WS sin autenticación. Corregido en H2 + R1.
    - RT-06-03: cambio fiscal indirecto por categoría. Corregido en H6 + R2.
    - RT-06-02: cortesía con solo `orders.create`. Pendiente de D-12.
    - RT-06-08: lecturas con `settings.read`/`inventory.read`. Sospecha.

    El resto de la matriz de 5 roles × 20 operaciones, OK.
19. **¿El P&G representa correctamente los datos disponibles?** Las cifras sí: 250.000 / 20.000 / 230.000 → 150.000 / 130.000, verificadas en el diario, GraphQL y el exporte. El rótulo "Utilidad" sin costo era engañoso (RT-02-01).
    - H10 lo cambió por un rótulo neutro.
    - El rótulo definitivo es la decisión D-15.
    - No hay costo de ventas: falta el módulo de compras.
20. **¿El sistema informa cuando un resultado financiero es incompleto?** Sí, desde H10:
    - P&G con `incomplete`/`incompleteReasons` y `grossMargin = null` ("No disponible").
    - H11: un monto inválido da error o "—" en lugar de 0.

    Sigue abierto RT-03-04: las ventas sin clasificar no quedan marcadas (D-13).
21. **¿Los reportes cuadran con sus registros originales?** Sí:
    - `taxReport` cuadra con `sale_tax_lines` − devoluciones, Σ `byActivity` = totales y la conciliación con 2408/2495 da diferencia 0.
    - El P&G cuadra con el diario y la caja con `expectedBalanceMinor`.
    - `stockReconciliation` da 0 diferencias en el modelo y el stress.

    No se ejecutaron receipt-totals frente al snapshot ni CSV/XLSX frente a GraphQL.
22. **¿Qué escenarios no pudieron probarse?**
    - Nada en PostgreSQL: concurrencia `READ COMMITTED`, FK, índice parcial, `CONCURRENTLY`/`INVALID`, timeouts y réplicas.
    - DIAN y documento electrónico.
    - Compras y costo.
    - Domicilio en los carritos front/back.
    - Eventos WS duplicados.
    - Importación Excel con categoría.
    - Pendientes con `free` cobrados por otro rol.
    - `pos_print_*`.
    - Suites `.tsx` de pkg-hook (N7).
23. **¿Qué riesgos permanecen?**
    - RT-03-01 (P1, D-11).
    - D-12, D-13 y D-14.
    - RT-03-03 (R5.05).
    - Carrera del restock de extras.
    - Sin verificación en PG.
    - Motor 16 sin publicar (TAX-PUB).
    - P3 abiertos: RT-01-01/03/05/08 y RT-02-08.
    - Contratos front→back no probados con filas reales fuera de los adicionales.
    - Crecimiento de heap sin analizar (pico de 1.148 MB con 10.000 ventas).
    - `git add` ajenos en el índice.
24. **¿Qué funcionalidades actuales pueden considerarse técnicamente verificadas?** En SQLite y con evidencia automatizada:
    - cálculo del carrito y de impuestos del motor;
    - venta POS en efectivo y transferencia con referencia, redondeo e idempotencia;
    - propina;
    - descuentos;
    - asientos y P&G, sin costo;
    - devoluciones, salvo PER_UNIT;
    - reporte fiscal y conciliación con 2408/2495;
    - versionado de perfil fiscal;
    - stock, mesas y pendientes;
    - migraciones con UNIQUE;
    - permisos GraphQL y WS;
    - contrato de adicionales.

    No verificadas: PG, DIAN, compras/costo y pagos mixtos en la UI.
