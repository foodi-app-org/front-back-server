# Cancelaciones: checklist de cierre

Origen: validación e2e de `sales_cancellations` (dic. 2026). Estado para retomar en otra sesión.

## Backend (front-back-server)
- [x] C1 Transiciones con compare-and-set: `attachRefund` y `updatePhase` exigen la fase previa; una fase final no se reescribe.
- [x] C2 UNIQUE parcial en BD: una sola operación activa (phase <> 'WITHDRAWN') por venta; registrado en `checkUniqueIndexes`.
- [x] C3 Integridad en BD: `phase`/`kind`/`fiscalStatus` acotados; eventos enlazados a su operación y append-only (Postgres: CHECK/FK/trigger; SQLite: triggers).
- [x] C4 Conciliación con el proveedor (tarjeta/transferencia): `verifyCancellationProviderSettlement` (importe exacto, referencia, fecha, verificador distinto de quien confirmó) → fase `PROVIDER_VERIFIED`, `providerVerified=true`.
- [x] C5 Obligación fiscal: al cerrar financieramente (`RECORDED_CASH`/`PROVIDER_VERIFIED`) `fiscalStatus=CREDIT_NOTE_PENDING` y evento outbox `SALE_CANCELLATION_CREDIT_NOTE_REQUIRED` en la misma transacción; `registerCancellationCreditNote` → `CREDIT_NOTE_ISSUED`. Backfill de cierres existentes.
- [x] C6 Relay de inventario consume solo eventos `INVENTORY_AVAILABILITY_CHANGED` (hoy marca publicado cualquier evento).
- [x] C7 Cola de seguimiento: `getCancellationFollowUps` (pendientes de proveedor o de nota crédito).
- [x] C8 Pruebas: camino tarjeta/transferencia (pendiente → confirmación → verificación → nota crédito), retiro, CAS, UNIQUE, triggers, mutantes.
- [~] C9 Concurrencia en PostgreSQL: prueba con dos solicitudes reales en paralelo (`TEST_DB=postgres`) + job de CI con servicio Postgres.
- [x] C10 Documento de decisiones #2 corregido (la orden queda `CONCLUIDA`).
- [x] C11 GraphQL + codegen + matriz de permisos.

## pkg-hook
- [x] H1 `useSaleCancellations`: verificación de proveedor, nota crédito, seguimiento; build.

## Front (front-admin-storev2)
- [x] F1 `CancellationsPage` reconstruida con los componentes de devoluciones (ProcessStepper, dos columnas con resumen fijo, RefundProductList solo lectura, RefundCashPicker + useRefundCashOptions, InputHooks, RefundFailureAlert).
- [x] F2 Acciones de seguimiento: confirmar externo, retirar, verificar proveedor, registrar nota crédito, recuperar, revisión manual; bandeja de pendientes.
- [~] F3 Tests de la página; tsc/eslint; verificación visual 375–1920 px.

## Notas de estado
- C4: además se corrigió `confirmExternal`: exigía que quien confirma fuera el solicitante y la regla de dos personas del motor lo impedía (ninguna cancelación con tarjeta/transferencia podía confirmarse).
- C9: prueba `cancellation-concurrency.integration.test.ts` pasa en SQLite; workflow `.github/workflows/cancellations-postgres.yml` la corre en Postgres 16. No ejecutada en Postgres localmente (sin servidor en la máquina).
- Validación backend: `npx tsc --noEmit -p .` limpio; jest de sales_cancellations, sales_refunds, cash_management, stock, accounting, sales, taxes y migraciones: 78 suites / 624 pruebas. Mutantes de los guards nuevos detectados (6/6).
- Fallo ajeno: `operation-policies.test.ts` por `myPendingInvitationsPage` (cambios sin commit en `employees`).
- Guard nuevo: `confirmExternalSaleRefund`/`cancelSaleRefund` rechazan con `REFUND_MANAGED_BY_CANCELLATION` una devolución que pertenece a una cancelación (prueba en lifecycle; código DEFINITIVE en pkg-hook y mensaje en front).
- F3: front 147 pruebas finance (29 de cancelaciones, 4/4 mutantes detectados), eslint de cancelaciones limpio, tsc sin errores en finance. Visual verificada a ~1000 y 1560 px con venta real sin ejecutar operaciones; 375 px no verificado (Chrome no baja de ~1000 px y el comercio no carga dentro de iframe).
- Pendiente: re-ejecutar backend sales_cancellations + sales_refunds completos tras el guard nuevo (solo se corrió lifecycle: 10/10); C9 en Postgres.
