# Cobro con QR (`wallet_payments`)

Dos modalidades que conviven y nunca se mezclan en un mismo cobro (`wallet_checkouts.mode`):

| | `MANUAL` (Nequi básico) | `VERIFIED` (Nequi automático) |
|---|---|---|
| QR | El fijo del comercio, tal cual lo entregó Nequi. No se le agrega valor. | Uno por venta, pedido a la API |
| Quién confirma | Una persona que vio el ingreso: queda su usuario, caja, hora y referencia | El proveedor (`getStatusPayment`) |
| Requiere | QR y beneficiario comprobado por el propietario | Contrato, credenciales y certificación con Nequi |

## Reglas

- Un cobro automático incierto no se confirma a mano; tampoco abriendo otro manual para la misma venta (`WALLET_PROVIDER_PENDING`).
- Una referencia respalda un solo pago del comercio, se escriba como se escriba y aunque cambie el QR.
- La venta se registra una vez, en la misma transacción que aplica los recibos.
- Al abrir un cobro se apartan sus unidades (`WALLET_CHECKOUT_LINE`); la venta las consume, soltar o abandonar las libera.
- Un cobro sin dinero se suelta tras `holdMinutes`; con un abono se conserva y se avisa (`PARTIAL_STALE`).
- Con un cobro abierto, su mesa o pedido no cambia; abrirlo compara la versión leída con la cuenta bloqueada.
- El cobro de otra caja se reemplaza solo si no recibió dinero y el nuevo ya pasó el ensayo.
- La otra parte de una venta mixta pasa la misma compuerta que un cobro normal.
- El excedente de un pago no entra a la venta: queda como incidencia `OVERPAYMENT`.

## Validación del QR

`domain/emv-qr.ts` revisa etiqueta-longitud-valor, CRC, país, moneda y que no traiga valor. Un código que no es EMVCo se
advierte, no se rechaza. La especificación colombiana (EASPBV/Banco de la República) no se pudo leer: no se valida contra ella.

## Decisiones del contador

- `advancePosting` (apagado): Dr recaudo billetera / Cr 2805 anticipos al recibir un abono; se revierte al registrar la venta,
  devolver o resolver. Cuenta y uso por validar.

## Ambientes

`POS_NEQUI_ENVIRONMENT` = `QA` (solo en bases aisladas) o `PRODUCTION` (exige además `POS_NEQUI_ALLOW_PRODUCTION=true`). Vacío:
el modo automático no existe en el equipo y el básico sigue funcionando.
