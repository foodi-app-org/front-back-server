# Localizador de unidades comprometidas ("N en pedidos")

## Prompt de implementación

En el POS (**Crea una venta**), la `MiniCardProduct` muestra "N en pedidos" cuando hay unidades del
producto comprometidas (reservas `ACTIVE` en `inventory_reservations`), pero no dice **dónde** están.
Implementa un localizador:

1. "N en pedidos" pasa a ser un botón accesible que abre un modal (sin agregar el producto al carrito).
2. Al abrir, el front hace **primero** una petición al backend que **valida en el servidor** quién maneja
   cada compromiso y si el usuario actual puede verlo. Nunca se filtra en el cliente: lo que el
   usuario no puede ver **no viaja** en la respuesta.
3. Reglas de acceso (se evalúan en cada petición contra el estado actual de la BD, en tiempo real,
   nunca cacheadas):
   - **Superadmin** (`access.isOwner`, rol SUPERADMIN): ve todo.
   - **Mesa** (`sourceType = TABLE_SESSION_ITEM`): la maneja quien abrió la cuenta (`table_sessions.openedBy`),
     quien cargó una reserva de la unidad (`inventory_reservations.createdBy`) o quien cargó cualquier línea
     activa de la cuenta (`table_session_items.addedBy`, status ACTIVE; incluye productos sin control de stock).
   - **Lista de espera** (`PENDING_SALE_LINE`, `tableId = POS_WAITLIST`): la maneja quien la mandó a
     pendiente (`pending_sales.createdBy`) o quien la tiene tomada (`claimedBy`).
   - **Responsable desconocido** (sin ids válidos, p. ej. datos legados): solo superadmin; el empleado
     ve "no se pudo determinar quién lo atiende".
   - Si el empleado no es el responsable: ve la cantidad y el tipo (mesa / pendiente), pero **no**
     el detalle; el modal indica que no lo puede ver.
4. Detalle visible (permitido): mesa (nombre, ir al salón con esa mesa seleccionada) o pendiente
   (ticket, cliente, referencia, estado, abrir la lista de pendientes), unidades, desde cuándo y quién
   lo atiende.
5. Tiempo real: mientras el modal está abierto se vuelve a consultar cuando cambian las unidades
   reservadas del producto (suscripción `inventoryAvailability` existente, que ya parchea el caché) o
   la lista de espera (`pendingSalesActivity` existente). Botón "Actualizar" manual.
6. Sin escrituras: es una consulta de solo lectura en una transacción de lectura (snapshot coherente);
   no requiere bloqueos, saga ni outbox. Las operaciones que mueven reservas (reservar, liberar,
   consumir, trasladar) ya son atómicas y emiten outbox → el modal se refresca por el evento.

## Arquitectura

- **Backend (`front-back-server`, módulo `stock`)**
  - `domain/commitment-locator.ts`: función pura `locateCommitments(rows, viewer)` → agrupa por
    origen (sesión / pendiente), calcula responsables y acceso, oculta el detalle si se niega.
  - `application/use-cases/locate-commitments.usecase.ts`: lee reservas + `table_sessions` +
    `store_tables` + `pending_sales` (tenant) y nombres de `public.users`.
  - GraphQL: `inventoryCommitmentLocator(unitType, unitId)` + política
    `can(SELLING, tables.read, inventory.read)`.
- **pkg-hook**: `useInventoryCommitmentLocator({ unitType, unitId, skip, revision })` (`network-only`,
  vuelve a consultar cuando cambia `revision`).
- **pkg-components**: organismo `CommitmentsLocator` (modal presentacional, usa `StatusTag`);
  `MiniCardProduct` → `onShowCommitments`; `GenerateSales` / `ProductsView` lo encadenan, abren el
  modal y conectan "Abrir pendientes".
- **front-admin-storev2**: `orders/create` monta el hook con `revision` derivada del stock reservado
  del producto + firma de la lista de espera; `/tables?table=<id>` selecciona la mesa.

## Casos de uso / bordes

| Caso | Resultado esperado |
|---|---|
| Empleado que abrió la mesa | Ve mesa, unidades, desde cuándo |
| Empleado que solo agregó la línea a una mesa ajena | Ve (cargó la línea) |
| Otro empleado | Fila bloqueada: "Lo atiende otro empleado" |
| Superadmin | Ve todo con el responsable |
| Pendiente creado por mí y tomado por otro | Ve (yo la mandé a pendiente) |
| Pendiente tomado por mí, creado por otro | Ve (yo la manejo) |
| Responsable desconocido | Empleado: bloqueado (desconocido); superadmin: ve |
| Reserva liberada/consumida mientras el modal está abierto | Desaparece al refrescar (evento) |
| Mesa trasladada | Muestra la mesa nueva (`moveSession` actualiza `tableId`) |
| Sin compromisos (carrera) | Estado vacío "Ya no hay unidades en pedidos" |
| Error de red / sin permiso | Mensaje + reintentar; FORBIDDEN no reintenta |
| `unitId` inválido | Error de validación, sin consulta |
| Varias líneas de la misma mesa | Una sola fila con la suma |
| Clic en "N en pedidos" | No agrega al carrito (stopPropagation) |

## Tareas

- [x] Investigar reservas (`InventoryLedger`), mesas (`openedBy`, `createdBy`), lista de espera (`createdBy`, `claimedBy`), RBAC (`isOwner`), suscripciones
- [x] Back: dominio puro `locateCommitments` + tests unitarios (acceso, agrupación, ocultamiento)
- [x] Back: caso de uso con SQL de lectura (tenant) + nombres de responsables
- [x] Back: GraphQL schema + resolver + política de autorización
- [x] Back: test de integración SQLite (mesa propia/ajena, pendiente, superadmin, desconocido)
- [x] pkg-hook: query + hook `useInventoryCommitmentLocator` + export
- [x] pkg-components: organismo `CommitmentsLocator` (modal, estados carga/vacío/error/bloqueado) + tests
- [x] pkg-components: `MiniCardProduct` botón "N en pedidos" → `onShowCommitments` + test
- [x] pkg-components: encadenar por `ProductsView` / `GenerateSales`, abrir pendientes desde el modal
- [x] front: montar hook en `orders/create` con `revision` en tiempo real
- [x] front: `/tables?table=<id>` selecciona la mesa
- [x] Verificación: typecheck, lint de archivos tocados, tests relacionados
