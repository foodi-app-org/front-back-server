# RT-05 — Inventario, concurrencia, integridad y migraciones SQLite

Agente 05 de la auditoría red team financiera. Rama `feat/tax-engine` con 5 lotes sin commitear. Solo SQLite (sandbox `createTenantSandbox`); sin PostgreSQL, sin Docker, sin tocar `.env` ni datos reales ni código productivo. Fecha: 2026-12-01.

Convención: **REPRODUCIDO** = hay una prueba nueva que falla (o mide el defecto) en SQLite. **SOSPECHA** = deducido del código, no reproducido.

## 1. Baseline

`npx jest --runInBand --forceExit src/modules/stock src/modules/tables src/modules/pending_sales src/shared/infrastructure/db`

- 34/34 suites, 219/219 tests OK, 13,96 s.

## 2. Matriz de cobertura

| Área | Caso | Prueba | Resultado |
|---|---|---|---|
| Stock | venta > disponible (negativo) | rt05-stock-integrity | OK |
| Stock | cantidad 0 / negativa / fraccionaria | rt05-stock-integrity | OK (rechazo, sin movimiento) |
| Stock | venta duplicada (misma ref) | rt05-stock-integrity, fault-injection | OK |
| Stock | N21/N25 creado con 0 → 0 sin movimiento; reposición posterior | rt05-stock-integrity | OK |
| Stock | reactivar `manageStock` sobre producto gestionado agotado | rt05-stock-integrity | **RT-05-01** |
| Stock | reposición duplicada concurrente | rt05-stock-integrity | **RT-05-02** |
| Stock | reposición concurrente con venta | rt05-stock-integrity | OK en SQLite (ver RT-05-02, PG SOSPECHA) |
| Stock | API legada `reserve`/`release` (reserva negativa, liberar > reservado) | rt05-stock-integrity | Latente, sin llamadores (RT-05-07) |
| Stock | producto archivado | rt05-stock-integrity | OK (rechazo) |
| Stock | desactivar/reactivar `manageStock` con mesa abierta | rt05-stock-integrity | OK |
| Stock | desactivar/reactivar `manageStock` con pendiente guardado | rt05-stock-integrity | **RT-05-03** |
| Stock | extra repetido en la misma línea | rt05-stock-integrity | OK |
| Mesas | anular y re-agregar (cambio de cantidades), doble anulación | rt05-stock-integrity | OK |
| Mesas | reservar y vender las mismas unidades por otro canal; cerrar dos veces | rt05-stock-integrity | OK |
| Mesas | cancelar dos veces en paralelo | rt05-stock-integrity | OK |
| Mesas | cambio de precio → `PRICES_CHANGED` → `reprice` → cobro | rt05-stock-integrity | OK |
| Mesas | cambio de impuesto → `TAX_CHANGED` → `reprice` → cobro | rt05-stock-integrity, modelo | OK |
| Pendientes | guardar / recuperar / modificar / conflicto de versión / eliminar / cancelar / re-guardar cancelado / cobrar / cobrar dos veces | rt05-stock-integrity | OK |
| Pendientes | cobrado con carrito distinto al snapshot | rt05-stock-integrity | OK (sin huérfanas) |
| Integridad | conciliación global + reservas ACTIVE de sesiones cerradas | rt05-stock-integrity | OK (salvo los RT documentados) |
| Migraciones | tenant sucio pCodeRef → 170000 registrada, siguientes aplican, venta OK, repair falla con lista, luego crea | rt05-migrations | OK |
| Migraciones | N29 error inesperado se relanza | rt05-migrations | OK |
| Migraciones | N36 UNIQUE parcial aceptado por `alreadyEnforced` | rt05-migrations | **RT-05-04** |
| Migraciones | N31 FK `sale_tax_lines` ausente no reportada | rt05-migrations | **RT-05-05** |
| Migraciones | `TENANT_SCHEMA_OUTDATED` → venta rechazada sin escribir → reintento OK | rt05-migrations | OK |
| Migraciones | `freeze-tax-family` 172000→165000, re-ejecución idempotente | rt05-migrations | OK (fila huérfana 172000 en meta) |
| Migraciones | segundo tenant en el mismo archivo SQLite | rt05-migrations | OK |
| Migraciones | orden real de umzug | rt05-migrations | Observación RT-05-08 |
| Fault injection | 12 puntos antes/después de cada paso + 4 post-commit | rt05-fault-injection | OK (16/16) |
| Modelo | 500 secuencias × 8 pasos (4.000 transiciones, semilla 20261201) | rt05-model-stress | 0 divergencias (134 s) |
| Stress | 1.000 y 10.000 ventas, 2 tenants, 3 cajeros | rt05-model-stress | 0 fallos, 0 duplicados, 0 diferencias |
| Intermitencia | 20 repeticiones × 14 suites (90 tests) | script | 0 fallos (1.800 ejecuciones de test) |
| Mutation | 12 mutantes | script | 11 muertos, 1 sobreviviente (M03); 12/12 revertidos (sha256) |

## 3. Hallazgos

### RT-05-01 (P1) — Reactivar `manageStock` en un producto ya gestionado y agotado fabrica stock desde `previousStock` — REPRODUCIDO

- Código: `src/modules/stock/infrastructure/repositories/sequelize.controller.repository.ts:80` (`stock: currentStock || prevStock || 0`), `:88` (solo escribe kardex si cambia) y `:160-162` (`updateStock` sobrescribe `previousStock` con el stock anterior en CADA movimiento).
- Entrada / secuencia: producto gestionado con stock 5 → venta de 5 (stock 0, `previousStock` 5) → `updateManageStock({ pId, manageStock: true })` (doble clic, otro empleado, o la UI reenviando el estado actual).
- Esperado: no-op (ya está gestionado), stock 0.
- Obtenido: stock 5, `ADJUST +5 manage-stock-enabled`; Σ delta cuadra, pero son 5 unidades fantasma vendibles.
- Diferencia: +5 unidades físicas inexistentes (vendibles y luego descuadre físico real).
- Causa raíz: `previousStock` tiene dos significados (stock guardado al desactivar / stock antes del último movimiento) y la rama "activar" no distingue `wasManaged === true`.
- Prueba fallida: `src/modules/stock/__tests__/rt05-stock-integrity.integration.test.ts` › `[RT-05-01]` (esperado `{res:0,stock:0}`, obtenido `{res:5,stock:5}`).

### RT-05-02 (P1) — Reposición (`restockProduct`) sin transacción: dos entradas simultáneas al mismo objetivo duplican el kardex y descuadran `stock ≠ Σ delta` — REPRODUCIDO

- Código: `src/modules/stock/interfaces/graphql/resolvers/stock.resolver.ts:217` (`findByIdForUpdate(pId)` sin transacción → sin lock) y `:249` (`stockService.restock(pId, delta)` sin transacción); `src/modules/stock/service/index.ts:208-214` (lee y escribe valor absoluto); `sequelize.controller.repository.ts:160-162` (`UPDATE stock = :newStock`, sin compare-and-set).
- Secuencia: stock 10; dos `restockProduct({stock: 20})` concurrentes.
- Esperado: una entrada +10 y la otra "sin cambio"; stock 20, Σ delta 20.
- Obtenido: ambas `success: true`; stock 20 (última escritura gana) pero dos filas `RESTOCK +10` → Σ delta 30. `stockReconciliation` lo lista como descuadre de −10.
- Causa raíz: cálculo `delta = objetivo − actual` fuera de transacción + escritura absoluta (lost update). La misma ruta sin transacción existe en `ProductChangeStockSubscriber.ts:21` (`decrement` sin tx). Con una venta concurrente (`restock` +5 vs venta −2) SQLite serializó y cuadró en esta corrida; en PG con `READ COMMITTED` la pérdida de la venta es SOSPECHA (no verificable aquí).
- Prueba fallida: `rt05-stock-integrity` › `[RT-05-02]` (esperado `{ok:1,stock:20,kardex:20}`, obtenido `{ok:2,stock:20,kardex:30}`).

### RT-05-03 (P2) — Desactivar y reactivar `manageStock` pierde la reserva de los pendientes (lista de espera) — REPRODUCIDO

- Código: `src/modules/stock/infrastructure/reservations/inventory-ledger.ts:238-249` (`syncManagement(enable)` solo recompone desde `table_session_items`; los `PENDING_SALE_LINE` liberados al desactivar no se recomprometen).
- Secuencia: stock 10; pendiente guardado con 3 (reservado 3) → desactivar → activar.
- Esperado: reservado 3 (como ocurre con las mesas).
- Obtenido: reservado 0; las 3 unidades del pendiente quedan disponibles para otro canal y el cobro del pendiente puede fallar por stock.
- Prueba fallida: `rt05-stock-integrity` › `[RT-05-03]`.

### RT-05-04 (P2) — N36: `alreadyEnforced` acepta un UNIQUE **parcial** sobre `pCodeRef` como garantía — REPRODUCIDO (SQLite)

- Código: `src/modules/status_order/infrastructure/db/sequelize/migrations/ddl/20261201170000-orders-statuses-pcoderef-unique-enforced.ts:38-41` (solo mira `unique` y la lista de campos; no `partial`/predicado). `PRAGMA index_list` expone `partial=1` y no se consulta.
- Secuencia: tenant sin UNIQUE completo + `CREATE UNIQUE INDEX … ("pCodeRef") WHERE "pCodeRef" LIKE 'ZZ%'` → `ensureUniqueIndex(check)` → `PRESENT`; luego se insertan dos filas `pCodeRef='NOPROT'` sin error.
- Esperado: `MISSING` (y `repair` debe crear el índice completo).
- Obtenido: `PRESENT`, 2 duplicados aceptados; `repair`/`warnMissingUniqueIndexes` no alertan.
- PG: mismo patrón (`showIndex` de Sequelize no expone el predicado) — SOSPECHA, no verificado.
- Prueba fallida: `rt05-migrations` › `[RT-05-04]`.

### RT-05-05 (P2) — N31: FK `sale_tax_lines.saleId → orders_statuses` ausente en SQLite y nunca reportada — REPRODUCIDO

- Código: `20261201171000-sale-tax-lines-fk-restrict.ts:31` (`SKIPPED` para todo dialecto ≠ postgres), `repair-unique-indexes.ts:42` (`SKIPPED` solo cuenta como fallo en postgres), `unique-index-check.ts:15` (el chequeo de arranque solo revisa UNIQUE, nunca la FK).
- Obtenido en SQLite: `PRAGMA foreign_key_list(sale_tax_lines)` vacío; `repairFailed=false`; se inserta una línea fiscal huérfana (`saleId='NO-EXISTE'`) sin error (aunque `foreign_keys=1`).
- Esperado: FK presente, o al menos estado `MISSING` reportado por repair/arranque.
- En PG la ausencia de la FK (p. ej. migración marcada pero constraint borrado a mano) tampoco se reporta en el arranque: SOSPECHA por lectura de `unique-index-check.ts:15`.
- Prueba fallida: `rt05-migrations` › `[RT-05-05]`.

### RT-05-06 (P2, SOSPECHA) — Rechazo "Asiento con impuestos descuadrado" en ventas válidas de IVA 19 %

- Observado una vez en una corrida exploratoria del stress (tras abortar el modelo a mitad, con `m-iva` alternado entre `IVA_19`/`IVA_EXCLUIDO` en caliente): `La venta no se registró: Asiento con impuestos descuadrado: 1190000 ≠ 1371525` (y 2380000 ≠ 2743051, 1240000 ≠ 1421525). La diferencia por unidad es 1.815,25 = 11.900 × 18/118, es decir, un impuesto al 18 % sobre precio incluido que no corresponde a ninguna tarifa del catálogo.
- No reproducido: la sonda determinista (alternar IVA_19 ↔ IVA_EXCLUIDO y vender con dos cajeros) y las corridas completas (modelo 4.000 transiciones con 184 cambios fiscales, stress 1.000 y 10.000) no lo repiten. La corrida afectada además tenía `totalProductsPrice` bruto con descuento (error del oráculo, corregido), así que puede ser consecuencia de esa entrada inválida.
- La venta se rechazó completa (sin escritura parcial), así que no hay pérdida de integridad; el impacto sería ventas legítimas rechazadas. Recomendación: que RT-03/RT-04 (impuestos/contabilidad) revisen la validación del asiento en `accounting/application/record-operations.ts` con descuento + total bruto + cambio de tarifa.


### RT-05-07 (P3) — API legada `StockService.reserveStock` / `releaseReservation` sin invariantes — REPRODUCIDO, latente

- Código: `src/modules/stock/service/index.ts:73-80` (`reserveStock` no descuenta reservas de mesa/pendiente, mueve stock físico) y `:171-194` (`releaseReservation` suma sin tope ni referencia a una reserva).
- Obtenido: con mesa reservando 7 de 12, `reserve(10)` OK y `release(50)` OK → stock 52, reservado 7.
- Hoy sin llamadores productivos (`grep` de `.reserve(`/`.release(` en `src/`), pero expuestas por `StockServicesTenantFactory` (`stock.factory.ts:29-30`). Recomendación: eliminar o restringir.
- Prueba: `rt05-stock-integrity` › "API legada …" (documenta el comportamiento, pasa).

### RT-05-08 (P3) — Umzug ejecuta en orden de glob por módulo, no por timestamp — observación

- Código: `src/shared/infrastructure/db/sequelize/migrations/umzug.config.ts` (`getMigrationPaths` concatena DDL+DML por glob; no ordena). 35 inversiones de timestamp en 107 migraciones (p. ej. `20261129120000-create-accounting` antes de `20261115100001-create-cash-management`). Para el lote: 150000 < 165000 < 170000 < 171000 se cumple porque los tres últimos están en el mismo módulo; los comentarios que razonan por timestamp ("165000 < 170000") son correctos solo por esa coincidencia. Sin fallo reproducido.

### Sin hallazgo (verificado)

- Fault injection: 12 puntos dentro de la transacción (catálogo, reservado, outbox de inventario, impuestos por línea antes/después, `sale_tax_lines` antes/después, pago, asiento antes/después = último paso antes del commit, finalizar pendiente antes/después) → todo o nada; reintento con misma referencia = 1 venta, 1 cobro, 1 movimiento de caja, stock −1, reservado 0.
- Post-commit: `pubsub.publish` lanza, `scheduleInventoryFlush` lanza (la venta ya confirmada se responde como éxito vía `verifyReplay`), `eventBus.publish` lanza (filas del outbox quedan pendientes y un flush posterior las publica). No hay respuesta de fallo para una venta confirmada → no se induce un segundo cobro con otra referencia.
- `TENANT_SCHEMA_OUTDATED`: bloquea solo `registerSale` (mesas, pendientes y caja no consultan la marca: por diseño, documentado); la marca es en memoria por proceso.
- `freeze-tax-family`: base que ya corrió 172000 aplica 165000 (no-op de columnas) y la siguiente corrida no tiene pendientes; queda la fila `20261201172000-freeze-tax-family` huérfana en `migrations_meta_alls` (inocua para umzug v3).

## 4. Modelo de estados

- Implementación: `rt05-model-stress.integration.test.ts`. Oráculo propio, sin usar el motor: precios con impuesto incluido exactos (11.900 → IVA 1.900; 10.800 → INC 800; excluido → 0; descuento del 50 %, que da totales exactos y pagables en efectivo). Para cada producto se llevan el stock, el reservado y el kardex; además, la caja por sesión y cajero, el número de ventas, las referencias distintas, los cobros y Σ `taxIncludedTotal`.
- Operaciones: crear venta (con descuento o propina), reintento idéntico, reservar (abrir mesa y agregar), liberar (cancelar mesa), cobrar la mesa (si hubo un cambio fiscal: `TAX_CHANGED` → `reprice` → cobro), pendiente con cancelación, devolución parcial `RESTOCK`/`NO_STOCK`, movimiento de caja `MANUAL_IN`, cambio de configuración fiscal (`IVA_19` ↔ `IVA_EXCLUIDO`) y consulta (`stockReconciliation`).
- Tras cada transición se compara todo el estado real (por SQL) y se registra la primera diferencia (seq, paso, operación y diff). Después se resincroniza para poder seguir detectando divergencias independientes.
- Resultado: 500 secuencias × 8 pasos = 4.000 transiciones (1.386 ventas, 212 reintentos, 397 reservas, 138 liberaciones, 257 cobros de mesa, 501 pendientes, 307 devoluciones, 352 movimientos, 184 cambios fiscales, 217 consultas). **0 divergencias** en 134,2 s.
- Calibración: las divergencias de las corridas iniciales fueron todas del oráculo. Las causas eran el redondeo de denominaciones en efectivo con un descuento del 10 %, una mesa cobrada por otro empleado con alcance OWN, reintentos sin el mismo descuento o propina (rechazados con razón por la huella del pago) y un estado "stale" que no consideraba volver a la tarifa original. Se corrigieron en el oráculo; ninguna correspondía a un defecto.

## 5. Stress (SQLite, sin extrapolar a PG)

Camino real: resolver con caja, 2 tenants en el mismo archivo SQLite, 3 cajeros con su propia sesión y lotes de 10 en paralelo (`Promise.all`). Mezcla: 25 % con descuento del 50 %, 15 % con propina de 500, 3 % de reintentos duplicados, ~5 % de devoluciones `RESTOCK` y ~5 % de pendientes guardados y cancelados. Conciliación cada 200 ventas: `stockReconciliation`, ventas = referencias distintas, stock esperado, reservado 0 y caja esperada por cajero.

| N | OK | Fallos | Devoluciones | Reintentos dup. | Cancelaciones | Tiempo | ms/venta | Heap inicio → pico | RSS | Conciliaciones | Diferencias |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1.000 | 1.000 | 0 | 23 | 30 | 5 | 31,5 s | 31,5 | 579 → 607 MB | 711 MB | 5 | 0 |
| 10.000 | 10.000 | 0 | 330 | 315 | 52 | 172,6 s | 17,3 | 637 → 890 MB | 882 MB | 50 | 0 |

Sin duplicados de `pCodeRef` ni de cobros. El heap crece unos 250 MB con 10.000 ventas en un solo proceso de jest; no se analizó si es una fuga, ya que incluye el estado del propio test. No se extrapola a PG.

## 6. Intermitencia

`/tmp/rt05/run-flaky-mutation.sh`, N=20: cada repetición ejecuta una invocación de jest `--runInBand` sobre `brief-cases`, `accounting.integration`, `stock-reconciliation`, `manage-stock`, `tenant-cli`, `tenant-runner.retry`, `inventory-outbox.relay`, `concurrent-sales` y `tables/__tests__` (6 suites): 14 suites y 90 tests.

- 20/20 repeticiones en verde: 1.800 ejecuciones de test, 0 fallos, de 9 a 12 s por repetición.
- No apareció ningún fallo intermitente, así que N20 no requiere un análisis de causa raíz en esta corrida. La garantía de N20 está en `settleInventoryFlushes()` dentro del `teardown`; las suites nuevas que usan el sandbox la heredan.

## 7. Mutation testing

Script `/tmp/rt05/run-flaky-mutation.sh`. Cada mutante se aplica con perl sobre una copia de respaldo. Se ejecuta el conjunto (`stock/__tests__`, `table-sale`, `table-sessions`, `pending_sales/__tests__`, `concurrent-sales`, `migrations/__tests__`, test de 170000), se restaura el archivo y se verifica el sha256 antes y después. Línea base: 116 pasan y 5 fallan (los RT reproducidos). Un mutante cuenta como muerto si aparece algún fallo que no estaba en la línea base.

| ID | Archivo | Mutación | Resultado |
|---|---|---|---|
| M01 | stock/service/index.ts | el disponible ignora lo reservado | muerto (9) |
| M02 | stock/service/index.ts | `DECREMENT` deja +1 en el físico | muerto (16) |
| M03 | inventory-ledger.ts | `RELEASED` con `releasedQty=0` | **sobrevive** |
| M04 | inventory-ledger.ts | `reserve` sin comprobar faltante | muerto (95, rompe en cascada) |
| M05 | table-sessions.service.ts | sin `PRICES_CHANGED` | muerto (1) |
| M06 | table-sessions.service.ts | sin `TAX_CHANGED` | muerto (1) |
| M07 | pending-sales.service.ts | `complete` no consume la reserva | muerto (5) |
| M08 | pending-sales.service.ts | `CANCELLED` no libera | muerto (5) |
| M09 | unique-index.ts | no se detiene ante duplicados | muerto (1) |
| M10 | unique-index.ts | N29: no relanza errores inesperados | muerto (98; probablemente fallo de compilación de ts-jest, no de aserción) |
| M11 | tenant-runner.ts | no marca el tenant como desactualizado | muerto (2) |
| M12 | sequelize.controller.repository.ts | el interruptor `manageStock` no sincroniza reservas | muerto (3) |

12/12 revertidos con el sha256 idéntico. M03 sobrevive porque todos los cálculos filtran por `status='ACTIVE'` y ninguna prueba audita `releasedQty` en las filas cerradas: el mutante es casi equivalente, pero deja inconsistente el histórico de la reserva (`quantity ≠ consumed + released`). M10 debería tener una prueba que lo mate por aserción y no por compilación.

## 8. Archivos creados

- `src/modules/stock/__tests__/rt05-stock-integrity.integration.test.ts` (20 tests; 3 fallan = RT-05-01/02/03)
- `src/modules/status_order/__tests__/rt05-fault-injection.integration.test.ts` (16 tests, pasan)
- `src/shared/infrastructure/db/sequelize/migrations/__tests__/rt05-migrations.integration.test.ts` (8 tests; 2 fallan = RT-05-04/05)
- `src/modules/status_order/__tests__/rt05-model-stress.integration.test.ts` (modelo + stress + sonda; parametrizable con `RT05_SEQS`, `RT05_STEPS`, `RT05_STRESS`, `RT05_SEED`)
- Script externo (no versionado): `/tmp/rt05/run-flaky-mutation.sh`

Ejecutar: `npx jest --runInBand --forceExit <archivo>`.

## 9. Limitaciones de SQLite

- SQLite serializa escrituras (un solo writer, WAL + `busy_timeout`): las carreras de lost update entre transacciones (RT-05-02 con venta, `FOR UPDATE`) no se manifiestan igual que en PG `READ COMMITTED`; `lock: UPDATE` es no-op en SQLite.
- Sin `CREATE INDEX CONCURRENTLY`, índices `INVALID`, `lock_timeout`/`statement_timeout`, `55P03`, `NOT VALID`/`VALIDATE CONSTRAINT`: esas ramas de `unique-index.ts`/171000 solo están cubiertas por mocks existentes.
- La FK `sale_tax_lines` no existe en SQLite (RT-05-05); en PG debe verificarse con `pg_constraint.convalidated`.
- `alreadyEnforced` con índice parcial en PG (RT-05-04) y la marca `TENANT_SCHEMA_OUTDATED` con varios procesos/réplicas (memoria local) requieren PG/multi-proceso.
- Métricas de stress: un proceso, un archivo SQLite temporal; no representan PG.
