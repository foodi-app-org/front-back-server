# Mesas — checklist real de cumplimiento

Leyenda: ✅ implementado y verificado (test/tsc/lint) · 🟡 implementado sin verificación en runtime · ❌ no implementado (motivo)

## Fase 1 — venta ↔ mesa
| Requisito | Estado | Evidencia |
|---|---|---|
| tableId existe, activo y del tenant | ✅ | `RegisterSaleUseCase` (puerto `tables.findActive`, esquema del tenant de la sesión). Tests: mesa inexistente/foránea/inactiva |
| Vacíos → null | ✅ | `normalizeTableId`; test "tableId vacío se guarda como null" |
| Ventas sin mesa / domicilio / para llevar intactas | ✅ | Suite back 661+ verde; test venta sin mesa |
| `tableId`, `tableSessionId`, `table` en consultas | ✅ | `status_order.gql`, test de esquema |
| Snapshot nombre/sección | ✅ | Migración `20261130010000-orders-statuses-table-snapshot`; test de integración de columnas |
| Sin N+1 | ✅ | `table` se resuelve desde la fila (snapshot), sin consultas |
| Mesa en pedidos (tablero), detalle, filtro | 🟡 | `OrderCard`, `order-header`, `OrdersToolbar` (tsc/lint OK; sin prueba visual) |
| Ventas de una mesa | ✅/🟡 | `getAllSalesStore(tableId)` + índice; filtro en pedidos (UI sin prueba visual) |
| Compatibilidad histórica | ✅ | Columnas nullable; `table` = null sin `tableId` |
| Flujo de cobro directo intacto | ✅ | Tests existentes del caso de uso sin cambios + suite completa |

## Fase 2 — sesiones
| Requisito | Estado | Evidencia |
|---|---|---|
| Abrir cuenta, comensales, cliente opcional, nota | ✅ | `TableSessionService.open`; tests unitarios + integración SQLite |
| Pedidos múltiples (orderNumber) con cantidades y observaciones | ✅ | tests "varios pedidos" |
| Extras en ítems | ✅ back / ❌ UI | Back y hook soportan extras; el compositor de la UI aún no permite elegirlos |
| Recuperar cuenta desde otro dispositivo | ✅ | Persistencia en BD + `tableFloor`/`tableSession` |
| Pedir cuenta / reabrir | ✅ | tests |
| Pagos según capacidades existentes | ✅ | Cobro = venta existente (un pago completo). **Pagos parciales: no soportados** (`recordPayment` exige el total) |
| Cerrar cuando saldo = 0 | ✅ | Solo se cierra dentro de la transacción de la venta pagada (`settle`) |
| No cerrar con saldo salvo flujo autorizado y auditado | ✅ | `cancel` exige `tables.approve` + motivo; evento auditado |
| Historial de sesiones y consumos | ✅ back / 🟡 UI | `tableSessionHistory`; panel "Cuentas recientes" |
| Traslado entre mesas (permisos, concurrencia, auditoría) | ✅ | tests de traslado; índice único parcial |
| Una sesión activa por mesa | ✅ | Índice único parcial; test de integración con inserción concurrente real |
| Ocupación derivada (no `tableState`) | ✅ | `deriveTableStatus`; `tableState` solo activa/desactiva |
| Versión optimista | ✅ | tests de conflicto |
| Idempotencia (requestKey) | ✅ | tests unitario + integración |

## Integridad financiera
| Requisito | Estado | Evidencia |
|---|---|---|
| Abrir/agregar no genera ingreso, caja, asiento ni stock | ✅ | El servicio no tiene puertos financieros ni de stock (por construcción) |
| Pago confirmado genera movimientos una sola vez | ✅ | Reutiliza `RegisterSaleUseCase` + idempotencia `pCodeRef`; settle rechaza una segunda liquidación |
| Venta = consumo exacto de la cuenta | ✅ | `sameConsumption`; test de rechazo |
| Precios históricos | ✅ | Snapshot por ítem; cobro rechazado si el catálogo cambió (`TABLE_SESSION_PRICES_CHANGED`) |
| Rollback total si falla algo | ✅ | Test de integración: fallo tras `settle` deja la cuenta OPEN; test de venta revertida |
| Devolución no reabre la mesa | ✅ | Ningún flujo de devoluciones toca sesiones (CLOSED es terminal) |
| Validación de caja abierta | ✅ | La venta exige sesión de caja como antes |
| Inventario RESERVE/RELEASE | ❌ (decisión) | No se reserva al agregar (evita reservas huérfanas); se descuenta una vez al vender |
| Venta en $0 | ✅ | Asiento contable omitido si no mueve dinero (fix previo) |

## Tiempo real
| Requisito | Estado | Evidencia |
|---|---|---|
| `tableActivity` con patrón seguro | ✅ | Autorización al suscribirse y por evento (`tables.read`) |
| Tópicos por tenant | ✅ | `tables.activity:<storeId>` |
| Solo después del commit / nada si falla | ✅ | tests (publish después de commit, ninguno en fallo) |
| Dedup, fuera de orden, reconexión | ✅ | Hook: `eventId`, versión por sesión, READY → recarga; test de caché fuera de orden |
| Bus de eventos existente | ✅ | `eventBus` + `tableActivitySubscriber` |
| Outbox transaccional | ❌ (evaluado) | Bus en memoria; riesgo mitigado con READY/recarga. Mejora futura |
| `newStoreOrder` asegurado sin romper contrato | ✅ 🟡 | Autorización al suscribirse (no por evento); sin prueba de socket real |

## Apollo / pkg-hook
| Requisito | Estado |
|---|---|
| typePolicies/keyFields | ✅ `FloorTable`, `TableSession`, `TableSessionItem`; `SaleTable` sin normalizar |
| cache.modify / identify / writeFragment | ✅ `applySessionToFloor` (tests) |
| Optimista + rollback | ✅ pedir cuenta / reabrir (rollback nativo de Apollo) |
| Sin refetch masivo ni polling | ✅ refetch de una sesión; salón solo en READY/traslado |

## UX
| Requisito | Estado |
|---|---|
| Vista operativa separada de la configuración | ✅ `/tables` (Salón) bajo Ventas |
| Estado no solo por color, accesible, responsive, estados vacío/carga/error | 🟡 implementado; sin prueba visual |
| Panel lateral con cuenta, pedidos y acciones | 🟡 |
| Continuar venta desde la mesa (POS) | 🟡 `TableChargeContext` → `handleLoadTableSession` |
| Empleado responsable | 🟡 se expone `openedBy` (id), sin nombre |

## Pruebas
- Back: suite completa verde; nuevos: 16 unitarios de sesiones, 6 de integración SQLite, 8 del caso de uso de venta, contrato de esquema.
- pkg-hook: 175/175 (nuevos: caché, carrito desde cuenta).
- pkg-components: sin suites nuevas fallando (28 fallaban antes del cambio); nuevos: helpers del salón.
- Front: 236/236.
- No ejecutado: prueba manual/E2E en navegador, WebSocket real con varios dispositivos, Postgres.

## Revisión independiente — hallazgos y estado

| # | Hallazgo | Estado |
|---|---|---|
| 1 | Cortesía/descuento cerraban la cuenta cobrando menos | ✅ Corregido: con `tableSessionId` se rechazan líneas `free` y descuentos (tests) |
| 2 | Extras no revalidados al cobrar | ✅ Corregido: `currentExtraPrice` en `settle` (test) |
| 3 | Anular ítems saltaba la aprobación | ✅ Corregido: `voidTableSessionItem` exige `tables.approve` |
| 4 | `tableActivity` moría al expirar el token | ✅ Corregido: va por el link con refresco de credenciales + reconexión con backoff en el hook + indicador «En vivo/Reconectando» (sin prueba con socket real) |
| 5 | Cambio de precio bloqueaba el cobro | ✅ Corregido: `repriceTableSession` (requiere `tables.approve`, auditado con totales antes/después). Se cobra siempre el precio mostrado |
| 6 | `tableId` no-UUID abortaba la transacción en Postgres | ✅ Corregido: validación UUID antes de consultar (test de integración) |
| 7 | Cobrar con carrito ocupado perdía la cuenta | ✅ Corregido: confirmación de reemplazo; si se rechaza, la cuenta sigue abierta y se avisa |
| 8 | Conflicto de versión irrecuperable en el POS | ✅ Corregido: el POS no fija versión; el back valida consumo y precios |
| 9 | `newStoreOrder` ahora exige token y `restaurant` | ⚠️ Intencional (cierra fuga multi-tenant). **Nota de despliegue:** clientes que no envíen `connectionParams` dejan de recibir el stream |
| 10 | Idempotencia débil | 🟡 Parcial: una clave reutilizada para otra operación/cuenta se rechaza (test). Reintentos de UI usan clave nueva (los protege `expectedVersion`) |
| 11 | eventId realtime ≠ auditoría | ✅ Corregido: se publican los eventos persistidos por `settle` |
| 12 | Optimista no afectaba el salón | ✅ Corregido: `FloorTable.status` se deriva de la sesión en caché |
| 13 | Test "concurrencia real" serializado en SQLite | ✅ Aclarado en el test; la garantía la da el índice parcial (test directo). Postgres no probado |
| 14 | Opcionales sin validar | 🟡 Limitados a 5 KB; no tienen precio en la cuenta (igual que hoy en la venta) |
| 15 | `canApprove` sin verificar comercio | ✅ Corregido |
| 16 | `clientId` no validado | ❌ Pendiente |
| 17 | Historial incluía activas | ✅ Corregido (solo cerradas/canceladas) |
| 18 | `paymentConfirmKey` sin sesión | ✅ Corregido |
| 19 | Permisos solo para SUPERADMIN | ⚠️ Nota de despliegue: asignar `tables.*` a roles de mesero/cajero en Roles |

Correcciones al checklist anterior: «Venta = consumo exacto», «Precios históricos», «No cerrar con saldo», «Optimista», «Idempotencia» y «sin romper contrato» de `newStoreOrder` estaban sobrestimados; ver tabla.
