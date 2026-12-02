# Checklist — Red team financiero (2026-12-01)

Informe: `docs/audits/FINANCIAL-RED-TEAM-REPORT.md` · Fuentes: `docs/audits/red-team/01…07`.
Estados: **HECHO** (con evidencia) · **ABIERTO** · **DECISIÓN** (contador/propietario) · **BLOQUEADO** · **PENDIENTE-PG** (solo verificable en PostgreSQL).
Nada se marca HECHO sin prueba o corrida citada.

## A. Tareas de la auditoría

| ID | Tarea | Estado | Evidencia |
|---|---|---|---|
| T-01 | Baseline por repo | HECHO | Informe §5; 01 §1, 02 §1, 03 §1, 05 §1, 06 §1 |
| T-02 | Matemática: oráculo + propiedades + diferencial (agente 01) | HECHO | `01-matematica.md`; motor `test/red-team-properties.test.mjs` |
| T-03 | Contabilidad: matriz de reglas, caso de referencia y reconciliador (agente 02) | HECHO | `02-contabilidad.md`; `rt02-*`, `support/rt02-reconciler.ts` |
| T-04 | Tributación: matriz, versionado y reporte (agente 03) | HECHO | `03-tributacion.md`; `rt03-*` |
| T-05 | Ventas, pagos y caja; P0 "venta bloqueada" (agente 04) | HECHO, con falso negativo (ver RT-08-01) | `04-ventas-pagos-caja.md`; `rt04-checkout-routes` |
| T-06 | Inventario, concurrencia, migraciones, modelo, stress (agente 05) | HECHO en SQLite / PENDIENTE-PG | `05-inventario-integridad.md`; `rt05-*` |
| T-07 | Front, GraphQL, contratos y permisos (agente 06) | HECHO | `06-front-graphql-permisos.md`; `rt06-*` |
| T-08 | Auditor independiente de P1/P2 (agente 07) | HECHO | `07-auditor.md` |
| T-09 | Remediación vuelta 1 (H1–H16) | HECHO (salvo H15, bloqueado) | Sección C; verificación final del orquestador |
| T-10 | Remediación vueltas 2-3 (R1–R5) | HECHO (R3 falso positivo) | Sección C |
| T-11 | Corrección del P0 RT-08-01 | HECHO | `pkg-hook/src/hooks/useSales/helpers/extra-input.utils.ts` + `.test.ts`; mutante muerto |
| T-12 | Scripts permanentes en el back | HECHO | `package.json`; resultados en la sección E |
| T-13 | Ejecución en PostgreSQL (`integration-postgres.yml`) | PENDIENTE-PG | Sin PG ni Docker local (R9.03/N27) |
| T-14 | Decisiones D-11..D-15, D-10, D-4 | DECISIÓN | Sección D |

## B. Pruebas

| Prueba | Repo | Tests | Estado | Evidencia |
|---|---|---|---|---|
| `test/red-team-properties.test.mjs` | motor | 11 (9 pass, 2 todo: RT-01-01, RT-01-03) | HECHO | `npm run test:financial:properties`, 2026-12-01: 0 fail, 20,4 s |
| `money.redteam.test.ts` | back | 7 (1 `test.failing`: RT-01-08) | HECHO | idem: 7/7 |
| `rt02-reference.integration` + `rt02-posting-matrix` | back | 49 al crearse | HECHO | `test:accounting` 14/198 OK |
| `rt03-tax-matrix`, `rt03-tax-report`, `rt03-profile-versions` | back | 58 al crearse (5 `it.failing` vigentes) | HECHO | `test:tax` 26/211 OK |
| `rt04-checkout-routes.integration` | back | 7 | HECHO | `test:financial` |
| `rt05-stock-integrity`, `rt05-fault-injection`, `rt05-migrations`, `rt05-model-stress` | back | 20 + 16 + 8 + modelo/stress | HECHO | `test:financial` / `test:financial:stress` |
| `rt06-permission-matrix`, `rt06-client-tamper` | back | 19 + 27 | HECHO | `test:financial` |
| Suite RT completa del back (13 suites) | back | 234 | HECHO | `npm run test:financial`, 2026-12-01: 13/13 suites, 234/234 tests, 114,6 s |
| `money-minor.redteam`, `rt03-bag-front-vs-back`, `rt06-front-guards`, `extra-input.utils` | hook | 7 + 5 + 8 + RT-08-01 | HECHO | pkg-hook 337 tests (orquestador) |
| `rt06-sum-money` | admin | 4 | HECHO | admin 539 tests (orquestador) |
| Modelo de estados, 4.000 transiciones | back | — | HECHO | 05 §4: 0 divergencias |
| Stress de 1.000 y 10.000 ventas | back | — | HECHO (SQLite) | 05 §5; sección E |
| Intermitencia N=20 | back | 1.800 ejecuciones | HECHO | 05 §6: 0 fallos |
| Mutación (98 mutantes) | todos | 90 muertos / 8 vivos | HECHO | Informe §16 |
| Contrato front→back con filas reales de la consulta (lección de RT-08-01) | hook/back | — | ABIERTO | Solo cubre los adicionales; falta generalizarlo |
| Re-ejecutar el mutante 04-M06 contra la prueba de H14 | back | — | ABIERTO | No se re-ejecutó |
| Filtro `idStore` con dos tiendas en un esquema (02-M05/M18) | back | — | ABIERTO | RT-02-08 |

## C. Hallazgos y correcciones

| ID | P | Corrección | Estado | Evidencia |
|---|---|---|---|---|
| RT-08-01 | P0 | Lista blanca `toExtraInput`/`toOptionalInput` | HECHO | `extra-input.utils.test.ts`; mutante muerto; hook 337 OK |
| RT-04-01 | P1 | H1: referencia en `paymentGate`/`canSubmit`, sin borrado automático | HECHO | Verificación final hook/admin |
| RT-06-01 | P1 | H2 + R1: WS autenticado por tenant/usuario; revalidación con caché de 30 s | HECHO | `rt06-permission-matrix` en verde (antes 2 fallos) |
| RT-05-02 | P1 | H3 + R5: transacción + lock; eventos después del commit | HECHO (SQLite) / PENDIENTE-PG | `rt05-stock-integrity` en verde |
| RT-05-01 | P1 | H4: no-op si `manageStock` no cambia | HECHO | `rt05-stock-integrity` en verde |
| RT-06-04 | P1 | H5: `SaleValidationError` | HECHO | `rt06-client-tamper` en verde |
| RT-03-01 | P1 | — | DECISIÓN D-11 | `rt03-tax-matrix:172` `it.failing` |
| RT-06-03 | P2 | H6 + R2: permiso fiscal al cambiar de categoría con `taxEnabled` | HECHO | Verificación final del back |
| RT-05-03 | P2 | H7 + R4: re-reserva de pendientes sin `catch` silencioso | HECHO | `rt05-stock-integrity` en verde |
| RT-04-03 | P2 | H14: prueba de DOWN sin consentimiento | HECHO | Verificación final del back |
| RT-06-02 | P2 | — | DECISIÓN D-12 | `rt06-client-tamper` "HECHO: cortesía…" documenta el comportamiento |
| RT-03-04 | P2 | — | DECISIÓN D-13 | `rt03-tax-matrix:321` `it.failing` |
| RT-03-03 | P2 | H15 | BLOQUEADO (R5.05) | `rt03-tax-matrix:280` `it.failing` |
| RT-03-06 (N28) | P3 | H9: familia congelada en devoluciones | HECHO | `rt03-tax-report` en verde |
| RT-02-01 | P3 | H10: `incomplete`/`incompleteReasons`, rótulos neutros | HECHO (rótulo final: D-15) | `rt02-reference` en verde |
| RT-01-02 | P3 | H11: `computeLineTax`/`productMinor` rechazan cantidades inválidas | HECHO (motor sin publicar) | motor RT-01-02/02b en pass |
| RT-01-06 | P3 | H11: el ticket `fin()` lanza error | HECHO | back 1.634 OK |
| RT-01-07 | P3 | H11: `tax-report cents()` → `TAX_REPORT_INVALID_AMOUNT` | HECHO | 03 §9; back OK |
| RT-06-06 | P3 | H11: `sumMoney` null → "—" | HECHO | admin 539 OK |
| RT-02-03 | P3 | H11: `record-operations` rechaza snapshots inválidos | HECHO | `rt02-posting-matrix` en verde |
| RT-05-04 (N36) | P3 | H12: el UNIQUE parcial no cuenta | HECHO (SQLite) / PENDIENTE-PG | `rt05-migrations` en verde |
| RT-05-05 (N31) | P3 | H13: `saleTaxLinesFkHealth` | HECHO (SQLite) / PENDIENTE-PG | `rt05-migrations` en verde |
| RT-05-06 | P3 | H16: `ACCOUNTING_SETTLEMENT_INCONSISTENT` | HECHO | Verificación final del back |
| RT-02-02 | P3 | `sourceId` determinista | HECHO | `rt02-posting-matrix` en verde |
| RT-02-04 | P3 | Rechazo de ≤ 0 y de dirección incoherente | HECHO | `rt02-posting-matrix` en verde |
| H8 | — | `ProductChangeStockSubscriber` muerto retirado | HECHO | Verificación final del back |
| RT-01-01 | P3 | — | ABIERTO | motor `todo` |
| RT-01-03 | P3 | — | ABIERTO | motor `todo`; hook `test.failing` |
| RT-01-05 | P3 | — | ABIERTO | hook `test.failing` ×2 |
| RT-01-08 | P3 | — | ABIERTO | back `money.redteam:104` `test.failing` |
| S-01 | P3 | — | ABIERTO | 07: inalcanzable en el admin |
| RT-02-05/06/07 | P3 | — | ABIERTO (documentado/observación) | 02 §6 |
| RT-02-08 | P3 | — | ABIERTO (brecha de prueba) | 02 §7 M05/M18 |
| RT-03-02 | P3 | — | DECISIÓN D-14 | `rt03-tax-matrix:270` `it.failing` |
| RT-03-05 | P3 | — | ABIERTO | 03 §5 |
| RT-03-07 | P3 | — | ABIERTO | `rt03-tax-matrix:294` `it.failing` |
| RT-04-02/04/05 | P3 | — | ABIERTO (brechas de prueba) | 04 §Mutación M05/M03/M07 |
| RT-05-07/08 | P3 | — | ABIERTO (latente/observación) | 05 §3 |
| RT-06-05 | P3 | — | ABIERTO | admin `tsc` TS2305 |
| RT-06-07 (N7) | P3 | — | ABIERTO (RA: devDeps) | `pkg-hook/jest.config.ts:8` |
| RT-06-08 | P3 | — | ABIERTO (sospecha) | 06 §6 |
| Carrera del restock de extras | — | — | ABIERTO | `product-extra.resolver.ts:204` |
| R3, R6, R7, R8, "v15 en el admin" | — | — | FALSO POSITIVO | Alias a la 16: `next.config.mjs:139`, `jest.config.ts:17` |

## D. Decisiones

| ID | Responsable | Estado |
|---|---|---|
| D-11 (RT-03-01) CIIU 56 frente a NO_GRAVADO explícito | Contador | DECISIÓN |
| D-12 (RT-06-02) Rol y umbral de cortesías | Propietario | DECISIÓN |
| D-13 (RT-03-04) Bloquear o marcar productos sin clasificar | Propietario | DECISIÓN |
| D-14 (RT-03-02) INC de la bolsa regalada | Contador | DECISIÓN |
| D-15 (RT-02-01) Rótulo definitivo del P&G | Contador | DECISIÓN |
| D-10 Referencia obligatoria en tarjeta y transferencia | Propietario | Confirmar (ya aplicada) |
| D-4 Fiscalidad heredada para administradores no propietarios | Propietario | Confirmar |

## E. Scripts (`front-back-server/package.json`)

| Script | Resultado 2026-12-01 |
|---|---|
| `test:financial` | 13/13 suites, 234/234 tests, 114,6 s |
| `test:accounting` | 14/14, 198/198, 6,0 s |
| `test:tax` | 26/26, 211/211, 7,1 s |
| `test:financial:reconciliation` | 8/8, 104/104, 4,9 s |
| `test:financial:stress` (10.000) | 3/3 tests; 10.000/10.000 ventas, 0 fallos; modelo 0 divergencias; 230,5 s; heap pico 1.148 MB |
| `test:financial:properties` | motor 9 pass + 2 todo, 0 fail; back 7/7 |
