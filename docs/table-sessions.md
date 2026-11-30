# Mesas: venta por mesa (Fase 1) y sesiones de mesa (Fase 2)

## 1. Diagnóstico (estado previo)

| Pieza | Estado encontrado |
|---|---|
| `store_tables` | Catálogo (nombre, asientos, sección, `tableState` ACTIVE/INACTIVE). Sin noción de ocupación. |
| `orders_statuses.tableId` | Columna `STRING(36)` nullable, sin FK ni validación. El POS envía `''` cuando no hay mesa. |
| `registerSalesStore` | Caso de uso hexagonal (`RegisterSaleUseCase`): una transacción con precios de catálogo, stock (`decrement`), carrito, entrega, pago y contabilidad. La venta nace **concluida y pagada**. |
| Pagos | `recordPayment` exige `amountApplied === checkoutTotal`: **un único cobro completo por venta**. No existen pagos parciales. |
| Inventario | Se descuenta dentro de la transacción de la venta (`decrementProduct/Extra`). El POS no reserva. |
| Pedidos en espera | Solo en el navegador (`pending-orders.storage.ts`): no se comparten entre dispositivos. |
| Lectura | `StoreOrders` no expone `tableId` ni mesa. |
| Tiempo real | `newStoreOrder`: tópico global filtrado por `idStore`, **sin autenticación ni permisos**. `cashManagementChanged`: patrón seguro (afterCommit → eventBus → pubsub por tienda, autorización al suscribirse y en cada evento). |
| N+1 | No existe DataLoader en el proyecto. |

## 2. Decisiones de arquitectura

1. **La venta sigue siendo la única fuente de dinero, stock y contabilidad.** Una sesión de mesa es una *cuenta abierta* (consumo pendiente). Al cobrarla se registra **una venta** con el `RegisterSaleUseCase` existente, que cierra la sesión **en la misma transacción**. Abrir mesa y agregar productos no generan ingreso, movimiento de caja, asiento ni descuento de inventario.
2. **Pagos**: se respetan las capacidades existentes (un cobro completo). Los pagos parciales / dividir cuenta quedan **fuera de alcance** (requieren cambiar `sale_payments`); la sesión no se cierra con saldo pendiente porque el cierre solo ocurre con la venta pagada, o por cancelación autorizada (`tables.approve`) sin consumos o con anulación auditada.
3. **Inventario**: sin reserva al agregar (evita reservas huérfanas y no existe en el POS). Se descuenta una sola vez al registrar la venta. Al agregar se informa disponibilidad.
4. **Precios históricos**: cada ítem guarda `unitPriceSnapshot` y extras con precio. Al cobrar, el servidor valida que los precios de catálogo coincidan con los snapshots; si cambiaron, la venta se rechaza con `TABLE_SESSION_PRICES_CHANGED` para que el cajero revise (nunca cobra un total distinto al mostrado).
5. **Ocupación derivada**: el estado operativo se deriva de `tableState` + sesión activa. `tableState` conserva su responsabilidad (activar/desactivar).
6. **Una sesión activa por mesa**: índice único parcial `(tableId) WHERE status IN ('OPEN','PAYMENT_PENDING')` (Postgres y SQLite lo soportan). Concurrencia de edición: control optimista con `version`.
7. **Histórico de la venta**: `orders_statuses` guarda `tableNameSnapshot`, `tableSectionSnapshot` y `tableSessionId`. El campo `table` se resuelve desde el propio registro: **sin N+1 y sin DataLoader**.
8. **Tiempo real**: suscripción `tableActivity(storeId)` con el patrón de caja. Eventos emitidos con `afterCommit`; nunca si la transacción falla. Los clientes deduplican por `eventId`, descartan versiones antiguas por `sessionId+version` y recargan el salón al reconectar.
   - *Outbox*: el riesgo de perder un evento tras commit (caída del proceso entre commit y publish) se mitiga con recarga al reconectar/enfocar. No se implementa outbox (el bus actual es en memoria y no hay infraestructura de cola); documentado como mejora.
9. **`newStoreOrder`**: se añade autenticación + permiso `orders.read` en la suscripción sin cambiar su contrato.

## 3. Modelo de datos (por tenant)

```
orders_statuses (+ columnas)
  tableNameSnapshot   STRING(100) NULL
  tableSectionSnapshot STRING(100) NULL
  tableSessionId      STRING(36)  NULL
  INDEX (tableId, createdAt)

table_sessions
  sessionId   STRING(36) PK
  idStore     STRING(36)
  tableId     STRING(36)
  status      STRING(20)   OPEN | PAYMENT_PENDING | CLOSED | CANCELLED
  guests      INTEGER NULL
  clientId    STRING(36) NULL
  note        STRING(500) NULL
  version     INTEGER      (optimista)
  saleId      STRING(36) NULL UNIQUE   (venta que la cerró)
  saleReference STRING(60) NULL
  openedBy / openedAt, closedBy / closedAt, cancelReason
  UNIQUE INDEX (tableId) WHERE status IN ('OPEN','PAYMENT_PENDING')

table_session_items
  itemId, sessionId, idStore, orderNumber (pedido dentro de la cuenta)
  pId, productName, quantity, unitPriceSnapshot (decimal string)
  extras JSON  [{exPid, name, unitPrice, quantity}]
  optionals JSON, comment, status ACTIVE | VOID
  addedBy, addedAt, voidedBy, voidedAt, voidReason

table_session_events (auditoría)
  eventId, sessionId, idStore, tableId, type, actorId, version, payload JSON, occurredAt
```

## 4. Estados

Mesa (derivado):
```
tableState=INACTIVE ─────────────────────────────► INACTIVE
tableState=ACTIVE  ─┬─ sin sesión activa ────────► AVAILABLE
                    ├─ sesión OPEN ──────────────► OCCUPIED
                    └─ sesión PAYMENT_PENDING ───► PAYMENT_PENDING
```

Sesión:
```
            open
   ∅ ───────────────► OPEN ◄────────────┐ reopen (update)
                      │  │ requestBill   │
                      │  └──────────────► PAYMENT_PENDING
                      │                    │
     registerSale     ▼                    ▼ registerSale (pagada, misma tx)
   (pagada)   ──►  CLOSED ◄────────────────┘
   cancel (sin consumos activos o tables.approve) ──► CANCELLED
   transfer: cambia tableId (misma sesión), requiere mesa destino AVAILABLE
```
Una devolución/cancelación posterior de la venta **no** reabre la sesión.

## 5. Contratos GraphQL

```graphql
# Fase 1
type SaleTable { tableId: ID! tableName: String section: String }
extend type StoreOrders { tableId: ID tableSessionId: ID table: SaleTable }
# getAllSalesStore(..., tableId: ID)  filtro por mesa
# registerSalesStore(..., tableId: ID, tableSessionId: ID, expectedTableSessionVersion: Int)

# Fase 2
enum TableOperationalStatus { AVAILABLE OCCUPIED PAYMENT_PENDING INACTIVE }
enum TableSessionStatus { OPEN PAYMENT_PENDING CLOSED CANCELLED }
type TableSessionItem { itemId orderNumber pId productName quantity unitPrice lineTotal extras optionals comment status addedBy addedAt }
type TableSession { sessionId tableId status guests clientId note version openedBy openedAt closedAt saleId saleReference
                    orderCount itemCount consumedTotal paidTotal pendingTotal items: [TableSessionItem!]! }
type FloorTable { tableId tableName seats section tableState status: TableOperationalStatus! session: TableSession }
type TableSessionResult { success: Boolean! message: String! code: String session: TableSession }

Query:   tableFloor: [FloorTable!]!
         tableSession(sessionId: ID!): TableSession
         tableSessionHistory(tableId: ID, limit: Int): [TableSession!]!
Mutation: openTableSession(input: { tableId, guests, clientId, note, idempotencyKey })
          addTableSessionItems(input: { sessionId, expectedVersion, items: [...] })   # crea un pedido (orderNumber)
          voidTableSessionItem(input: { sessionId, expectedVersion, itemId, reason })
          updateTableSession(input: { sessionId, expectedVersion, guests, clientId, note })
          requestTableBill / reopenTableSession(input: { sessionId, expectedVersion })
          transferTableSession(input: { sessionId, expectedVersion, toTableId })
          cancelTableSession(input: { sessionId, expectedVersion, reason })
Subscription: tableActivity(storeId: String!): TableActivityEvent!
type TableActivityEvent { eventId eventType storeId tableId sessionId saleId version occurredAt actorId }
```

Permisos (vista `tables`): `read` ver salón · `create` abrir cuenta · `update` agregar/anular ítems, comensales, pedir cuenta, trasladar · `cancel` cancelar cuenta · `approve` cancelar con consumos. Cobrar = permisos de venta existentes (`orders.create` + caja).

## 6. Checklist (estado real en `docs/table-sessions-checklist.md`)
