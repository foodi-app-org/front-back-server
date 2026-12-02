# Red team 04 — Ventas, pagos y caja

Fecha: 2026-12-01 · Rama `feat/tax-engine` (5 lotes sin commitear) · Solo SQLite · Base dev leída con `sqlite3 -readonly`.

## PRIORIDAD 0 — venta legítima bloqueada

### Resultado
**No reproducido en el back.** Con el MISMO payload que arma `useSales` (se importan `buildPaymentAttempt` y `paymentVariables` del código fuente de pkg-hook) y la configuración real del tenant activo, el back acepta todas las rutas de cobro legítimas (27 casos OK). Los rechazos que aparecen son reglas de diseño, salvo la causa probable de abajo.

### Evidencia de la base dev (tenant activo `f672483e…`; `64dadcc9…` no tiene ventas)
- `app_configurations`: `taxEnabled=true` (05:12 UTC), `taxActivity=RESTAURANT_INC`, `taxDefaultCode=IVA_EXCLUIDO`, `deliveryTaxable=false`, `cashRequireOpening=false`, `pricesIncludeTax` sin fijar. No hay filas en `public.store_tax_profile_versions`.
- Perfil legal: `NO_RESPONSABLE_IVA`, por eso IVA_EXCLUIDO pasa a NO_GRAVADO y ninguna venta lleva impuesto. Los productos y las categorías no tienen `taxCode` ni `eaId`. Hay precios en 0 y uno de 500,5.
- `payment_methods`: Efectivo=CASH, Transferencia=BANK_TRANSFER, Visa y Mastercard=CARD. Todos están bien clasificados.
- `accounting_mappings`: la fila `UNCLASSIFIED_CHARGES` existe en ambos tenants, así que `ACCOUNTING_MAPPING_MISSING` no aplica. Al tenant `64da` le faltan `TAX_PAYABLE_VAT/INC` y la tabla `accounting_mapping_changes`, pero `ensureAccountingSchema` los vuelve a sembrar y no bloquea.
- Caja abierta `1bc57e6e` (operador f1fabaf3, el usuario activo). Política: `rounding {unitMinor:5000, rule:REJECT}`. **Medios de sesión: solo [Efectivo, Transferencia]**: Visa y Mastercard no están habilitados en esta caja.
- `uq_orders_statuses_pcoderef` existe en f672. En 64da la unicidad la da `sqlite_autoindex_…orders_statuses_2(pCodeRef)`. `sale_payments` es único por `idempotencyKey` y por `(saleId,payId)`.
- Últimas ventas correctas: 10:41 y 10:42 UTC, en efectivo, 1.899 con redondeo aceptado (1.850 y 1.700). **Ventas por transferencia con importe > 0: la última es de 04:41 UTC (899, `externalReference=NULL`).** Después solo hay transferencias de $0.
- `register-sale-payment.ts` (PAY-5) se modificó a las 07:38 UTC y `cash-sale-attempt.ts` a las 07:40 UTC. Desde entonces no hay ninguna transferencia ni ningún cobro con tarjeta mayor que 0.

### Causa probable (SOSPECHA fuerte, no confirmada sin el mensaje): RT-04-01
El guard nuevo PAY-5 exige una referencia de autorización en todo cobro con transferencia o tarjeta mayor que 0:
- Cliente: `pkg-hook/src/hooks/useSales/helpers/cash-sale-attempt.ts:40` lanza `Ingresa la referencia de autorización del datáfono o de la transferencia`. El hook (`useSales/index.ts:1720`) lo muestra como «No se pudo iniciar el cobro».
- Back: `front-back-server/src/modules/payments/application/use-cases/register-sale-payment.ts:24` responde `PAYMENT_REFERENCE_REQUIRED`.

Por qué bloquea una venta legítima:
1. El botón «Confirmar venta» de `ModalSales/index.jsx:59` (`canSubmit`) **no tiene en cuenta la referencia**. Queda habilitado y el submit falla después.
2. El campo se borra solo. El efecto de `useSales/index.ts:1434-1438` llama a `clearCashReceived()` (que también hace `setAuthorizationReference('')`, en `index.ts:169-173`) cada vez que cambian `paymentKind`, `cashCheckout.total` o `amountsValid` con un medio que no es efectivo. Si el cajero escribe la referencia y después cambia la propina, el descuento o una cantidad, la referencia desaparece sin aviso.
3. La caja solo tiene Efectivo y Transferencia. Toda venta que no sea en efectivo pasa por PAY-5, y si se intenta con Visa o Mastercard sale `PAYMENT_METHOD_NOT_ALLOWED`.

Reproducción (`rt04-checkout-routes.integration.test.ts`, caso «transferencia 1899 sin referencia»): `FALLA [cliente] Ingresa la referencia de autorización…`. Con referencia, la venta se registra.

**Corrección mínima propuesta (no aplicada):**
- (a) Incluir `authorizationReference.required && !authorizationReference.value.trim()` en `canSubmit` y en el texto del bloqueo de `ModalSales`, o en `paymentGate`/`cashCheckout.canSubmit` del hook.
- (b) Sacar `setAuthorizationReference('')` de `clearCashReceived` y limpiarla solo al cambiar `data.payId` o al terminar la venta.

**Otros rechazos posibles, de diseño (descartarlos con el mensaje real):**
- Visa o Mastercard: `PAYMENT_METHOD_NOT_ALLOWED`, porque la caja no los habilitó al abrir.
- Total en efectivo menor de $50: `CASH_ROUNDING_TO_ZERO`, porque el hook no ofrece redondeo.
- Total en efectivo que no es múltiplo de 50 sin aceptar el redondeo: `CASH_NOT_REPRESENTABLE`.
- Domicilio con `valueDelivery` legacy sin `delivery`: «Selecciona la modalidad de entrega». El admin no lo envía así.

Descartados con evidencia:
- `TENANT_SCHEMA_OUTDATED`: las migraciones están al día. La 172000 borrada no rompe Umzug 3.8.2.
- `ACCOUNTING_MAPPING_MISSING`: la fila existe.
- `PAYMENT_SPLIT_NOT_ENABLED`: el admin no envía `paymentInputs`.
- `money.scalar`: no participa en `registerSalesStore`.
- `PricingMismatchError`: no hay ninguna discrepancia en 27 rutas.
- Impuesto de la línea: `taxPreview` y `register-sale` coinciden, y el resultado es NO_GRAVADO.
- `exact-cart-totals`: su `dist` se reconstruyó a las 10:46 UTC; front y back usan la misma 16.0.0 (alias en `next.config.mjs`).

## Rutas de cobro (REPRODUCIDO, payload del hook, perfil dev)
OK: efectivo exacto; efectivo con redondeo aceptado (1.899 → 1.850); recibe 2.000 con cambio 150; transferencia con referencia; descuento del 10 % (1.709,10 → 1.700); descuento AMOUNT; propina en efectivo y en transferencia; propina decimal; precio 500,50; INC_8; producto de $0 (efectivo y transferencia); $30 por transferencia; monto alto de 12.345.678,99; `taxEnabled=false`; IVA_19 excluido con redondeo; checkout de domicilio `NONE` + `expectedCheckoutTotal` (7 casos, propina incluida).

Rechazos de diseño:
- Sin aceptar el redondeo: `CASH_NOT_REPRESENTABLE`.
- Transferencia sin referencia: rechazo en el cliente.
- Tarjeta: `PAYMENT_METHOD_NOT_ALLOWED`.
- $1, $30 y $49 en efectivo: `CASH_ROUNDING_TO_ZERO`.
- `valueDelivery` sin modalidad de entrega.

No cubierto en este informe:
- Mesa y pedido pendiente: los cubren `tables/__tests__` y `pending_sales/__tests__`; no se volvieron a ejecutar.
- Productos con extras: el sandbox no tenía catálogo de extras.

## Idempotencia (REPRODUCIDO)
- El reenvío idéntico se resuelve como replay: Δ ventas 1, pagos 1, asientos 1.
- El mismo `pCodeRef` con otra cantidad o con otro medio de pago se rechaza («Verifica el pago original»), sin crear filas.
- El UNIQUE de `pCodeRef` está en los dos tenants dev, así que el riesgo H9 no afecta a esta base.

## Pago mixto (REPRODUCIDO)
Con el flag apagado, `paymentInputs` con 2 medios devuelve `PAYMENT_SPLIT_NOT_ENABLED` y no crea ningún pago. Con el flag inyectado, los casos suma, asiento por medio e IVA una sola vez los cubre `brief-cases` (caso 11), que pasa.

## Redondeo de efectivo (REPRODUCIDO; política unidad 50, DOWN con consentimiento)
| Precio | Resultado | Aplicado | Liquidado | Diferencia |
|---|---|---|---|---|
| 1 / 30 / 49 | CASH_ROUNDING_TO_ZERO | – | – | – |
| 73 | OK | 7300 | 5000 | −2300 |
| 1.049 | OK | 104900 | 100000 | −4900 |
| 1.051 | OK | 105100 | 105000 | −100 |
| 19.999 | OK | 1999900 | 1995000 | −4900 |
| 500,50 | OK | 50050 | 50000 | −50 |

Ninguna venta positiva queda liquidada en 0. Caja: esperado = apertura + Σ liquidado en efectivo (25.425.000 = 20.000.000 + 5.425.000). La transferencia no suma al efectivo y el cambio no se cuenta dos veces.

## Hallazgos
- **RT-04-01 (P1)**: la referencia PAY-5 bloquea las ventas no en efectivo sin que la UI lo impida (botón habilitado) y se borra al cambiar el total. Detalle arriba. Prueba: caso «transferencia 1899 sin referencia».
- **RT-04-02 (P3, brecha de pruebas)**: `register-sale-payment.ts:28` (`PAYMENT_AMOUNT_MISMATCH`). Mutante vivo: ninguna prueba envía `amountApplied` distinto del total. El pago se guarda con `checkoutTotal`, así que el riesgo es bajo.
- **RT-04-03 (P2, brecha de pruebas)**: `register-sale-payment.ts:54` (`cashRoundDown===true`). Mutante vivo: aplicar DOWN sin consentimiento no lo detecta ninguna prueba; el caso existente lo rechaza por otra regla (`CHANGE_MISMATCH`). Falta una prueba con un total no representable, sin `cashRoundDown` y con efectivo coherente con DOWN.
- **RT-04-04 (P3)**: `cash-money.ts:40` (`INSUFFICIENT_CASH`). Mutante vivo; en la práctica es casi equivalente, porque un cambio negativo lo frena `nonnegative` en `CHANGE_MISMATCH`.
- **RT-04-05 (P3)**: `cash-money.ts` `balance()`. Mutante de signo vivo: la función no tiene ninguna prueba en `cash_management/domain`, `payments`, `brief-cases` ni `rt04`.
- **Observación (SOSPECHA)**: el tenant 64da no tiene `TAX_PAYABLE_*` ni `accounting_mapping_changes`. Se re-siembran en el primer asiento, pero no está verificado con `taxEnabled` en ese tenant.

## Mutación (13 mutantes, todos revertidos y verificados con sha256)
Suite: `rt04-checkout-routes`, `brief-cases`, `sale-payment-registration.test`, `cash_management/domain` y `payments` (58 pruebas en verde de base).

| Id | Mutación | Estado |
|---|---|---|
| M01 | `reference||` → `true||` (PAY-5) | muerto |
| M02 | `payableMinor>ZERO` → `>=` | muerto |
| M03 | `received>=physical` → `>=ZERO` | **vivo** |
| M04 | `split.length<=1` → `<=2` | muerto |
| M05 | `PAYMENT_AMOUNT_MISMATCH` → `true` | **vivo** |
| M06 | `cashRoundDown===true` → `!==false` | **vivo** |
| M07 | signo de `balance()` | **vivo** |
| M08 | `!previous` (idempotencia) → `true` | muerto |
| M09 | `received%unit` → `true` | muerto |
| M10 | `cashCount<=1` → `<=2` | muerto |
| M11 | se elimina `assertClientMoney` | muerto |
| M12 | se elimina la comparación de `expectedChange` | muerto |
| M13 | `CHANGE_UNAVAILABLE` → `true` | muerto |

Puntuación: 9/13. Incidente: durante M01 un proceso paralelo hizo `git add` y dejó el mutante en el índice de `register-sale-payment.ts`. Se restauró solo el índice de ese archivo (`git restore --staged`); el árbol de trabajo y el índice son ahora iguales a HEAD (sha256 f6d21ba4…). **Aviso:** algún proceso paralelo dejó en stage casi todo el repositorio, `.env` incluido.

## Archivos creados
- `src/modules/status_order/__tests__/rt04-checkout-routes.integration.test.ts`: 7 pruebas, todas en verde.
- `/tmp/rt04mut/run.sh`: script de mutación, fuera del repositorio.
