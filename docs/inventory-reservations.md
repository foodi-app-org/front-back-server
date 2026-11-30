# Reservas de inventario (stock comprometido)

## 1. Diagnóstico previo
| Hallazgo | Riesgo |
|---|---|
| `StockService.reserveStock` descontaba `stock` directamente (no existía libro de reservas). | No se podía saber qué estaba comprometido; liberar = sumar a ciegas. |
| Agregar a una cuenta de mesa no comprometía stock; el cobro validaba solo contra `stock`. | Mostrador y mesas competían por las mismas unidades → la mesa ya servida no se podía cobrar. |
| `decrementStock` publicaba `STOCK_UPDATED_*` antes del commit. | Clientes veían stock de ventas revertidas. |
| Descuentos de stock: todos pasan por `StockService.decrementStock` (ventas POS, extras vía `ExtraStockRepository`, `ProductChangeStockSubscriber`). | Punto único de enforcement. |
| Devoluciones: `RESTOCK` con SQL propio dentro de su transacción (sube existencias). | Correcto; no reabre cuentas. |
| Ajustes: entradas de producto solo suben stock; `ExtraStockServices.adjust` no se usa en ningún flujo. | No existe hoy una vía para bajar existencias por debajo de lo comprometido. |

## 2. Decisiones
1. **Libro persistente** `inventory_reservations` (tenant): una fila por unidad inventariable (PRODUCT/EXTRA) y línea de cuenta, con `quantity`, `consumedQty`, `releasedQty`, `status` (ACTIVE/CONSUMED/RELEASED), autor, fechas, `version`. `UNIQUE (sourceType, sourceId, unitType, unitId)` ⇒ idempotencia.
2. **Comprometido calculado** = Σ (quantity − consumed − released) de filas ACTIVE (sin contador independiente). `available = max(0, onHand − reserved)`, `shortage = max(0, reserved − onHand)`.
3. **Enforcement en el dominio, punto único**: `StockService.decrementStock` vende contra *disponible* para todos los canales; `InventoryLedger.reserve` reserva contra *disponible*. Nada de esto vive en resolvers ni en el frontend (el POS solo bloquea antes con la misma regla).
4. **Ciclo en mesas**: enviar pedido → RESERVE (atómico con el pedido) · anular línea → RELEASE de esa línea · cancelar cuenta → RELEASE total · trasladar → mover reservas (sin duplicar) · cobrar → CONSUME *antes* de descontar, luego DECREMENT una sola vez.
   - No existe flujo de preparación/entrega en cocina: el consumo se consolida al cobrar.
   - Las cantidades de una línea son inmutables (aumentar = nuevo pedido; reducir = anular). Por eso «reservar la diferencia» y «liberar lo no consumido» se cumplen por construcción.
5. **Concurrencia**: dentro de la transacción, bloqueo de filas de producto/extra en orden determinista (`UPDATE … SET stock=stock` ordenado por tipo:id), luego lectura de existencias + comprometido y escritura. Postgres: bloqueo de fila (READ COMMITTED ve las reservas confirmadas al obtener el lock). SQLite: transacciones IMMEDIATE serializadas por el repositorio de caja. Toda falla revierte pedido + reservas + outbox.
6. **Outbox transaccional** `outbox_events`: cada cambio (reserva, liberación, consumo, descuento) escribe un evento en la misma transacción. Tras el commit, el relay publica la disponibilidad **actual** de las unidades afectadas y marca publicado; un barrido (inicio + cada 30 s) re-publica lo pendiente. Entrega al menos una vez; consumidores idempotentes (eventId + versión por unidad).
7. **Sin sobreingeniería**: sin Event Sourcing, sin dependencias nuevas, sin colas externas.

## 3. Estados
Reserva: `ACTIVE → CONSUMED` (cobro) · `ACTIVE → RELEASED` (anulación/cancelación). Terminales; consumo/liberación conservan `quantity` original.
Cuenta (operativa): ver `table-sessions.md`. Venta (financiera): sin cambios (registerSalesStore).

## 4. Contratos GraphQL
```graphql
extend type ProductFood   { reservedStock: Int availableStock: Int shortageStock: Int }
extend type ExtProductFood{ reservedStock: Int availableStock: Int shortageStock: Int }
type Query { inventoryCommitments(unitType: String!, unitId: ID!): [InventoryCommitment!]! }   # inventory.read | tables.read
type Subscription { inventoryAvailability(storeId: String!): InventoryAvailabilityEvent! }     # orders.create | inventory.read | tables.read, verificado por evento
type InventoryAvailabilityEvent { eventId kind(READY|CHANGE) storeId version units: [InventoryUnitAvailability!]! }
TableSessionResult.details: JSON   # TABLE_STOCK_UNAVAILABLE → { unitType, unitId, name, requested, available, onHand, reserved }
registerSalesStore errors[].context  # stock.insufficient → { value, limit, reserved, onHand }
```
Los campos de disponibilidad se resuelven con **una consulta agrupada por petición** (sin N+1).

## 5. Migración
- DDL `stock/…/20261130020000-inventory-reservations-and-outbox.ts` (aditiva, idempotente).
- DML `tables/…/20261130020100-backfill-inventory-reservations.ts`: reconstruye reservas de cuentas abiertas (ON CONFLICT DO NOTHING), no toca existencias (nada se descontó en cuentas sin cobrar) y registra en log los sobrecompromisos para conciliación.

## 6. Checklist (estado real)
| Requisito | Estado |
|---|---|
| 12 en stock, 7 en mesa: venta directa 6 rechazada / 5 permitida | ✅ integración SQLite |
| Dos reservas simultáneas 7+7 de 12: solo una | 🟡 SQLite: lo serializa la cola de transacciones del repositorio (no el motor). Postgres: bloqueo de fila, **no probado** |
| Anular / cancelar / trasladar | ✅ |
| Cobro de mesa sin competir ni doble descuento | ✅ caso de uso real `RegisterSaleFactory` con cuenta + extra, otra mesa protegida, reintento y rechazo (`tables/__tests__/table-sale.integration.test.ts`) |
| Rollback total ante fallo | ✅ |
| Reintento idempotente | ✅ |
| Extras con stock, agrupados entre líneas | ✅ |
| Productos sin control de stock | ✅ |
| Outbox: publica tras commit, marca, no republica | ✅ (re-flush si llegan cambios durante un flush; entradas y devoluciones con RESTOCK también encolan) |
| Eventos stock legacy después del commit | ✅ (`afterCommit`) |
| Error estructurado y mensaje claro | ✅ back + hook |
| Tarjeta «5 disponibles · 7 en mesas» / agotado por disponible | 🟡 implementado, verificación visual pendiente |
| Carrito limitado por disponible (no silencioso; servidor decide) | ✅ helper + tests de useSales |
| Suscripción única, versiones por unidad, resync en READY | ✅ tests de caché |
| Backfill de cuentas abiertas | 🟡 implementado; no probado con datos previos |
| División / fusión de cuentas | ❌ no existen en el producto (no hay flujo que soportar) |
| Ajuste manual por debajo de lo comprometido con permiso | ✅ back: `adjustInventoryStock` (motivo obligatorio, solo baja, `inventory.approve` bajo lo comprometido, kardex ADJUST auditado, outbox). ❌ sin pantalla en el front |
| Devolución con RESTOCK autorizado / merma | ⚠️ sin cambios: el flujo de devoluciones existente ya decide RESTOCK; no reabre cuentas |
| Pagos externos | N/A: el cobro es local y síncrono |
| Concurrencia real en Postgres | ❌ no ejecutado (sin instancia Postgres en este entorno) |

## 7. Auditoría independiente (segunda pasada) — estado
| # | Hallazgo | Estado |
|---|---|---|
| 1 | Inversión de orden de locks (reserva vs venta, cuenta vs unidades) | ✅ Orden global único (PRODUCT→EXTRA por id) en venta (`lockExtras` tras productos) y reservas; `addItems` bloquea unidades antes que la cuenta |
| 2 | Parche de stock tras venta no tocaba entidades normalizadas | ✅ `cache.modify` por entidad (stock/available/reserved; cobro de cuenta no baja disponible). Tests |
| 3 | Flush concurrente descartaba cambios / BATCH sin bucle | ✅ marca «sucia» y repite hasta vaciar |
| 4 | Entradas/devoluciones sin evento | ✅ `restock` y RESTOCK de devoluciones encolan en su transacción (devoluciones se publican por el barrido) |
| 5 | `editProductFoods` podía fijar stock | ✅ campos de stock excluidos |
| 6 | Extras sin `availableStock` en el front | ✅ campo pedido en `ExtProductFoodsAll` |
| 7 | «Tabla no existe» dentro de transacción (Postgres 25P02) | ✅ comprobación fuera de la transacción, cacheada |
| 8 | Evidencia de concurrencia | 🟡 caso de uso completo probado en SQLite; Postgres no probado |
| 9 | Sweeper abría transacción por tienda cada 30 s | ✅ lectura barata previa; purga de publicados > 7 días |
| 10 | Hook reintentaba sin permiso | ✅ se detiene ante FORBIDDEN/tenant; montado solo con permisos de venta/inventario/mesas |
| 11 | Al menos una vez no es extremo a extremo con varias instancias (PubSub en memoria) | ⚠️ limitación conocida: requiere PubSub compartido (Redis) si se despliegan varias instancias |
| 12 | Carrera READY/CHANGE | ✅ piso de versión en READY |
| 13 | Loader en SQLite detrás de la cola | ⚠️ aceptado (una consulta por petición) |
| 14 | Activar `manageStock` con cuentas abiertas no crea reservas | ✅ `syncManagement` en producto y extra (activar aparta, desactivar libera; idempotente) |
| 15 | Backfill sin transacción / sobrecompromiso solo productos | ⚠️ idempotente; reejecutable |
| — | Entrada de stock en tiempo real | ✅ test (producto y extra) + navegador: entrada +1 en una pestaña, la otra pasó de «3» a «4 disponibles» sin recargar |
