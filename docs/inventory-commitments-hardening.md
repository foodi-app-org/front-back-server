# Inventario comprometido — endurecimiento (P0/P1/P2)

Continúa `docs/commitments-locator.md` e `docs/inventory-reservations.md`.

## Diagnóstico (Fase 0)

| Área | Estado real | Acción |
|---|---|---|
| RBAC | Par (vista, acción) con catálogo fijo (`permission-catalog.ts`), deny-by-default, roles por tenant (`roles.permissions` JSON), owner = SUPERADMIN | Extender con la acción `read_all` (no crear otro sistema) |
| Reservas | `InventoryLedger`: lock determinista por fila (`UPDATE … SET stock=stock`), reserva por línea idempotente (UNIQUE source), outbox de disponibilidad | Conservar |
| Cobro de reservas propias | `register-sale` consume la reserva de la mesa o del pendiente **antes** de descontar (no compite consigo misma) | Conservar + test del escenario 12/7/6/3/7 |
| Traslado de mesa | `transfer` → `moveSession` mueve `tableId` de las reservas (sin liberar) | Publicar evento de invalidación (hoy no emite) |
| Responsable de mesa | Solo `openedBy` (autor). No hay asignación | Añadir `assignedTo` + mutación explícita |
| Responsable de pendiente | `createdBy` (autor), `claimedBy` (tomado), `updatedBy` (última modificación) | Reutilizar: no hacen falta campos nuevos |
| Visibilidad | Solo el localizador filtra. `pendingSales`, `inventoryCommitments`, `tableSession` y `tableFloor` exponen el detalle de todos | Política central de alcance |
| Anomalías | No se detectan | Clasificación de solo lectura en el localizador + auditoría |
| Extras | El ledger ya reserva EXTRA; el localizador acepta `unitType EXTRA`; la UI no lo expone | Botón en las cards de extras (P1) |
| PostgreSQL real | **No hay psql ni Docker en esta máquina** | Concurrencia probada en SQLite (serializa escritores) + bloqueo documentado |

## Decisiones

- **Alcance**: `ALL` = owner o `<vista>.read_all`; `OWN` = el resto; lo no visible se entrega como `SUMMARY` (cantidad, tipo y antigüedad; sin ids, responsables, clientes ni montos).
  - Mesas → `tables.read_all`. Pendientes → `orders.read_all`.
  - No se reutiliza `tables.approve`: leer ≠ aprobar.
- **Compatibilidad**: una migración aditiva da `read_all` a los roles existentes que ya leían mesas o ventas, así el comportamiento actual se mantiene. Los roles nuevos nacen sin él (seguro por defecto). El dueño lo retira por rol.
- **Responsable de la mesa**: `assignedTo` (por defecto, `openedBy`). Cargar una línea **no** da acceso a la cuenta (revierte H11).
- **Responsable del pendiente**: `createdBy` o `claimedBy`. Editar no transfiere.

## Checklist

### P0
- [x] Catálogo: acción `read_all` en `tables` y `orders` + etiqueta
- [x] Migración DML: `read_all` a roles existentes con lectura de mesas o ventas (reversible)
- [x] Política central `visibilityScope` (owner / `read_all` / OWN) + tests
- [x] `table_sessions.assignedTo` (migración DDL reversible, backfill con `openedBy`)
- [x] Mutación `assignTableSession` (versión optimista, auditoría en `table_session_events`, evento)
- [x] Localizador: alcance por origen, responsable de la mesa = `assignedTo`, sin acceso por línea cargada
- [x] Localizador: anomalías (mesa cerrada o cancelada con reservas, pendiente inexistente o cerrado, responsable desconocido)
- [x] `inventoryCommitments` filtrado por alcance
- [x] `pendingSales` + claim/estado/referencia/borrado filtrados por alcance (anti-IDOR)
- [x] `tableSession` / `tableFloor` / mutaciones de cuenta: detalle y escritura solo con alcance
- [x] Test del escenario 12/7/6/3/7 y de la última unidad

### P1
- [x] Evento de invalidación en traslado y asignación (sin datos restringidos)
- [x] El modal se refresca con traslado o asignación
- [ ] Extras: localizador en las cards de extras
- [ ] El detalle del producto usa el localizador filtrado

### P2
- [x] Card: «6 disponibles» completo, a dos líneas, con estados (disponible, bajo, todo reservado, agotado, inconsistente)
- [x] Modal: cabecera Existencias / Disponibles / Reservadas, fila de anomalía, accesibilidad
- [ ] Advertencia de stock insuficiente con desglose y «Ajustar a N»

### Validación
- [ ] tsc, lint y tests de cada repo; builds de pkg-hook y pkg-components
- [ ] Auditoría (`revision-poderosa`) + remediación

## Estado real de lo implementado (vuelta 1)
- Back: política `visibility-scope.ts`; filtro en `pendingSales` (SQL), en las mutaciones de pendientes, en `inventoryCommitments` y en el localizador. En mesas: `get`, `floor` (con `restricted`), `history`, `ticket` y todas las escrituras. Los cobros (`registerSalesStore` con `tableSessionId`/`pendingSaleId`) también respetan OWN. La suscripción `pendingSalesActivity` envía solo la invalidación a OWN. `assignedTo` + `assignTableSession` (miembro activo, versión, auditoría y evento). `touchSession` emite al outbox en el traslado y en la asignación.
- pkg-hook: el localizador tiene suscripción propia mientras está abierto (no depende del permiso del layout); salón con `restricted`/`assignedTo`; acción `assign`.
- pkg-components: modal con Existencias/Disponibles/Reservadas, filas anómalas «Inconsistente» y aviso de inconsistencia. Card con texto completo en dos líneas: disponible / todo reservado / agotado / inconsistente.
- Front: el selector de roles muestra `read_all`; `/tables` no abre el panel de una mesa `restricted` y avisa; el localizador recibe `storeId`.

## Pendiente (fuera de esta vuelta)
- UI para asignar la cuenta en `TableSessionPanel` (requiere el selector de empleados): el back y el hook están listos.
- Extras: botón del localizador en la UI de extras (el back ya acepta `unitType EXTRA`).
- Listado y detalle de producto: usar el modal del localizador (el detalle ya consume `inventoryCommitments` filtrado).
- Advertencia de stock insuficiente con desglose y «Ajustar a N» (el back ya devuelve el desglose en `TABLE_STOCK_UNAVAILABLE` / `stock.insufficient`).
- Notificaciones persistentes de asignación y anomalías.
- Resolución administrativa de anomalías (hoy solo se detectan, en solo lectura).
- Indicador visual de mesa `restricted` en `TableFloor` (hoy solo hay aviso al hacer clic).

## Bloqueos
- Concurrencia contra PostgreSQL real: no hay PostgreSQL ni Docker locales.
