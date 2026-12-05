# Devoluciones: decisiones de negocio pendientes

Origen: auditoría del módulo `sales_refunds` (dic. 2026). Nada de esto se cambió en código: son decisiones de política contable u operativa. Cada punto indica el comportamiento actual (verificado leyendo el código) y la opción segura mientras no se decida.

## 1. A qué sesión de caja se imputa una devolución NO efectiva
- Hoy: `settleExternal` graba el pago `REFUND` con `original.sessionId` (la sesión del cobro, que puede estar cerrada). Los reportes por sesión (`report()`, `employee-cash-sessions`) agregan por `sessionId`, así que `byPayment` y `refundedMinor` de un cierre histórico cambian después del cierre. No cambia el efectivo ni el arqueo.
- Opciones: (a) mantener (trazabilidad al cobro original); (b) imputar a la sesión de quien confirma (no reabre cierres históricos).
- Mientras tanto: sin cambios.

## 2. Cancelación pagada frente a reportes de ventas (resuelto)
- Corregido (dic. 2026): la descripción anterior estaba desactualizada. La cancelación pagada usa el motor de devoluciones y la orden queda `CONCLUIDA` (solo `cancelUnpaidSaleOrder`, sin cobro, la pasa a `RECHAZADA`). La venta sigue en el día en que se vendió y la devolución cuenta en el día en que se confirmó, igual que en contabilidad (`SALES_RETURNS`) y caja.
- Evidencia: `sales-indicators.integration.test.ts` («dos ventas y una cancelada el mismo día»: la orden sigue `CONCLUIDA`) y `sale-refund-cancel.integration.test.ts` (panel: bruto, devoluciones y neto cuadran con la caja).

## 3. Zona horaria contable
- Hoy: contabilidad usa `America/Bogota` fija (`journal.ts`); los reportes usan la zona del filtro. Si el comercio no está en Bogotá, el día contable no coincide con el del reporte.

## 4. Fecha base del reporte por método de pago
- Hoy: filtra cobros por `p.confirmedAt`, no por `createdAt` de la venta; el conteo de órdenes difiere del resumen.

## 5. Kardex de complementos
- Hoy: los `RESTOCK` de complementos se guardan con el id del complemento en la columna `pId` de `stock_history` (el tipo solo va en `meta`). Separarlos exige cambio de esquema.

## 6. Permiso de `getSaleRefundAccounting`
- Hoy: el resolver exige `authorizedCash('audit')` (finance.read) aunque la política acepta `refunds.read` o `finance.read`. Un rol con solo `refunds.read` recibe `FORBIDDEN`; el frontend degrada sin la conciliación.
- Alinear ampliaría el acceso a la proyección contable y al kardex a roles como cajeros. No se cambió.

## 7. Arqueo ciego y saldo de caja
- Hoy: con conteo ciego el saldo esperado no se expone, pero tanto `REFUND_CASH_INSUFFICIENT` (de `requestSaleRefund`) como el booleano `sufficient` de `getRefundCashOptions` (y su `reason: INSUFFICIENT`) responden «saldo ≥ monto»: variando el monto (ítems o alcance) permiten estimar el saldo por búsqueda binaria. Ninguno de los dos es un oráculo cerrado; el JSDoc de `revealRefundCashBalance` ya no afirma lo contrario.
- Decisión pendiente: aceptar la fuga (el cajero necesita saber si alcanza antes de entregar) o mitigarla (p. ej. ocultar `sufficient`/`INSUFFICIENT` bajo arqueo ciego, limitar consultas o auditar cada rechazo). El comportamiento no se cambió.

## 8. Pagos mixtos
- Hoy: una venta con 0 o 2+ pagos confirmados falla con `REFUND_PAYMENT_UNSUPPORTED` (mensaje «pagos mixtos» también para una venta sin pago confirmado). Soportarlos requiere definir cómo se reparte la devolución entre métodos.

## Reglas que NO se tocaron (política)
Reparto por bruto/snapshot fiscal (`allocateLines`, `paidWeights`), `refundDelta`/`refundTaxDelta`, `roundedCashRefund` y asiento 5395, tope de efectivo cobrado (`refundableBase`), efectivo desde la sesión abierta actual, regla `openedBy`, dos personas en `confirmExternal`, domicilio y propina no devolubles, transacción única de dinero, stock y asientos.
