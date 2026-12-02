# Inventario comprometido — fase 2 (pendientes del endurecimiento)

Continúa `inventory-commitments-hardening.md`. Fuera de alcance: pruebas de concurrencia en PostgreSQL real.
Regla transversal: ningún cambio altera el comportamiento de quien hoy tiene alcance ALL (dueño o `read_all`);
todo campo/prop nuevo es opcional; sin migraciones nuevas.

## Decisiones de arquitectura

- **D1 Roles nuevos sin `read_all`.** Se mantiene (seguro por defecto). El dueño lo activa por rol en Roles
  ("Ver lo de otros empleados"). Sin cambios de código.
- **D2 Cobrar pendientes ajenos.** No se crea permiso nuevo: cobrar exige poder ver (`orders.read_all`).
  Separarlo crearía el estado "cobra lo que no ve", que rompe el principio de no filtrar detalle. Reevaluar
  solo si negocio pide "cajero que cobra todo sin ver".
- **D3 Ventas e informes.** Fuera de OWN: son historia financiera con permisos propios (`sales`, `reports`).
  OWN aplica a operación viva (mesas abiertas y lista de espera).
- **D4 Carrera al cobrar.** `consume` con OWN toma el bloqueo de fila de la cuenta (`lockSession`) antes de
  comprobar el responsable; `assign` también bloquea → serializados.

## Tareas

- [x] ~~**T1 Carrera en consume**~~ ✅ _probado: integración "cobro" (spy `lockSession`) 1/1; mutante findSession → falla_ — `tables/main/factories/table-sessions.factory.ts`: `lockSession` en vez de `findSession`.
- [x] ~~**T2 Test `authorizeSubscriber`**~~ ✅ _probado: `authorize-subscriber.test.ts` 5/5; mutante `access: null` → falla_ — `cash_management/.../cash-access.ts`: devuelve `{ userId, access }` con el
  `access` de la membresía; sin membresía rechaza. Mock de `verifyToken`/`getMembership` siguiendo precedentes.
- [x] ~~**T3 Mesa restringida en el salón**~~ ✅ _probado: pkg-components TableFloor 7/7_ — pkg-components `TableFloor`: `FloorTableView.restricted?: boolean`;
  tarjeta con candado y texto "Atendida por otro empleado", `aria-label` lo dice; sin importe ni tiempos (no
  llegan). Estado visual sigue siendo Ocupada/Por cobrar. Test de helpers/render.
- [x] ~~**T4 Asignar cuenta**~~ ✅ _probado: back assignees+resolver 10/10 (mutante sin `canHandleTables` → falla); pkg-hook useTableSessions 13/13; TableSessionPanel 15/15; front tables 34/34_ —
  - back: query `tableSessionAssignees: [TableAssignee!]!` (`{ userId, name }`): dueño + empleados ACTIVOS con rol
    activo que tengan `tables.read`. Política = `tables.update` (igual que `assignTableSession`).
    `assignTableSession` además rechaza asignar a quien no tiene `tables.read` (`TABLE_SESSION_INVALID_ASSIGNEE`).
  - pkg-hook: `useTableSessionAssignees({ skip })`.
  - pkg-components `TableSessionPanel`: prop opcional `assignees` + `onAssign(userId)`; herramienta "Asignar"
    (visible con `can.update` y `assignees` no vacío) con confirmación inline (select + Asignar); muestra
    "Atiende: <nombre>". Sin prop → sin cambio visual.
  - front `tables`: cablea `assign` del hook (ya existe) y la lista.
- [x] ~~**T5 Caché al cambiar permisos**~~ ✅ _probado: front `scopedCache` + `AccessSync.test` 9/9 en Layout; mutante sin evict → falla_ — front `Layout/AccessSync`: en `CHANGED` además refetch de
  `tableFloor`, `tableSessionHistory`, `pendingSales`, `inventoryCommitmentLocator` y `evict` de `tableSession`
  (+`gc`): un cambio de alcance no deja datos ajenos en caché.
- [x] ~~**T6 Resolución de anomalías**~~ ✅ _probado: integración "liberar anomalías" 1/1 (vista previa, solo anómalas, kardex, outbox, idempotente); CommitmentsLocator 6/6; hook 8/8_ —
  - back: mutation `releaseAnomalousCommitments(input: { unitType, unitId, dryRun })`. Política:
    `inventory.update`. Además exige (`releaseAnomaliesAccess`, shared/authorization) alcance ALL en tablas y
    pedidos (dueño o ambos `read_all`) Y aprobar inventario (dueño o `inventory.approve`), en la tienda de la
    sesión; si no, `FORBIDDEN`. Recalcula anomalías con `locateCommitments` dentro de la transacción y libera SOLO
    las reservas ACTIVE de orígenes NO vivos (ORPHAN_RESERVATION, CLOSED_TABLE_WITH_ACTIVE_RESERVATIONS,
    COMPLETED_SALE_WITH_ACTIVE_RESERVATIONS, INVALID_RESERVATION_REFERENCE); UNKNOWN_OWNER (cuenta/pendiente vivo
    sin responsable identificable) nunca se libera ni aparece en `origins`/`released` (vía ledger, outbox + flush, auditoría). `dryRun` devuelve lo que liberaría
    sin escribir. Idempotente (segunda llamada libera 0).
  - pkg-hook: en `useInventoryCommitmentLocator`, acción `releaseAnomalies(dryRun)`.
  - pkg-components `CommitmentsLocator`: si hay anomalías y `onReleaseAnomalies` → botón "Revisar y liberar"
    con paso de vista previa (unidades/orígenes) y confirmación.
- [x] ~~**T7 Localizador en extras**~~ ✅ _probado: `CommitmentsLocatorButton` 2/2 (unitType EXTRA)_ — reutilizar `unitType: 'EXTRA'` (back ya lo soporta). Mostrar "N en pedidos"
  donde la UI muestre disponibilidad de extras, si existe; si no existe ese indicador, documentar.
- [x] ~~**T8 Localizador en listado/detalle de producto**~~ ✅ _probado: front product 41/41 + botón 2/2_ — donde el catálogo muestra `StatusTag` y comprometidas,
  botón "N en pedidos" que abre el mismo `CommitmentsLocator`.
- [x] ~~**T9 Aviso de stock insuficiente**~~ ✅ _probado: back register-sale 30/30; pkg-hook useSales 143/143 (helper 2/2); StockShortfallAlert 2/2; GenerateSales 19/19; front orders/create 59/59_ — en POS, al exceder disponible: mensaje con desglose
  "Existencias X · Reservadas Y · Disponibles Z" y acción "Ajustar a Z" (si Z>0).
- [x] ~~**T10 Notificaciones persistentes**~~ ✅ _probado: StockShortfallAlert 2/2 (solo se cierra por acción del usuario)_ — los avisos de conflicto de inventario (insuficiente, reservado por
  otro) no desaparecen solos: quedan hasta que el usuario los cierra, si `sendNotification` lo soporta.
- [x] ~~**T11 Build**~~ ✅ _probado: pkg-hook `npm run build` sin errores_ — pkg-hook y pkg-components `npm run build` (front por npm link).

## Decisiones tomadas durante la ejecución
- T4: candidatos = dueño + empleados ACTIVOS con rol activo que lee mesas; `assignTableSession` rechaza a quien no
  atiende mesas. "Atiende:" usa `assignedTo` y cae a `openedBy` (cuentas antiguas).
- T6: auditoría en el kardex (`stock_history`, ADJUST, delta 0, reason `anomalous-reservations-released`, actorId y
  orígenes); solo libera la unidad consultada (otras unidades del mismo origen no se tocan); dryRun por defecto.
  Auditoría 2026-11-30: UNKNOWN_OWNER excluido (su origen está vivo: liberarlo dejaba el cobro sin reserva →
  `InsufficientStockError`; se reasigna con `assignTableSession`, no se libera). Un origen es el par fuente+sessionId:
  `releaseUnitOrigins` filtra WAITLIST por `sourceType='PENDING_SALE_LINE'` y TABLE por `<>` (un pendiente vivo con
  el mismo id que una sesión anómala no se toca). `released` se suma con el mismo WHERE en la misma transacción, con
  la unidad bloqueada (`ledger.lock`). Permiso: además de ALL en ambas vistas, `inventory.approve` o dueño.
  Vuelta 2: test del resolver (`inventory-availability.resolver.test.ts`) fija `canRelease` desde `releaseAnomaliesAccess`.
  T4 (asignación): reintentar con la misma `requestKey` una asignación propia que entregó la cuenta responde éxito
  con `session: null` (se aplicó, pero el OWN ya no la ve); otras repeticiones siguen FORBIDDEN / REQUEST_CONFLICT.
- T7/T8: `CommitmentsLocatorButton` (front) reutiliza el modal del POS en detalle de producto ("Ver dónde"),
  listado ("N en pedidos") y complementos; la consulta solo corre con el modal abierto.
- T9: el error `stock.insufficient` ya traía el desglose en el servidor; se expone en `contextError`
  (`pId`, `reserved`, `onHand`, `unitType` PRODUCT|EXTRA, `name`; aditivo, nullable) y el POS lo muestra en
  `StockShortfallAlert`. register-sale etiqueta la unidad al descontar (nombre del catálogo: `pName` / `extraName`);
  el mensaje usa el nombre real y cae a "este producto" si no hay nombre.
- T10: el toast global (Context/Toast) no se cambia (afectaría toda la app). La persistencia la da
  `StockShortfallAlert`: no se oculta solo; se cierra con "Ajustar a N"/"Quitar del carrito" o "Cerrar".
- T11: pkg-components se consume por fuente (main `index.tsx`); su `build` es Storybook (no requerido).

## Verificación final (2026-11-30)
- back: `tsc` limpio en lo propio; suite completa 894/903. Los 9 fallos son de trabajo concurrente ajeno
  (`table-links-missing.integration.test.ts` y `transfer` en `table-sessions.service.ts:364`, editado por otra
  sesión durante la verificación); todas las suites de este alcance pasan.
- pkg-hook: suite completa 224/224. pkg-components: 575/576 (falla snapshot de `AnimationsNumber`, cambio
  local ajeno). front: suite completa 367/367.

## Verificación por tarea
tsc + tests del módulo tocado; al final suites de stock/tables/pending_sales/cash_management, pkg-hook,
pkg-components (organismos tocados) y front (tables, orders/create, Layout).
