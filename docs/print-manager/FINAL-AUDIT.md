# Auditoría final — `pos_print_manager`

Fecha: 2026-12-01. Tres revisiones independientes (correctitud y concurrencia; seguridad y compatibilidad; re-auditoría de las correcciones), solo lectura y en paralelo, más verificación manual de cada hallazgo.

## Estado de los hallazgos iniciales ([AUDIT.md](AUDIT.md))

| ID | Estado |
|---|---|
| A-01 corte función A | Corregido (`GS V 65/66 n`) |
| A-02 imágenes sin `sharp` en el `.exe` | Corregido (pngjs, jpeg-js, omggif). Unicode y WebP siguen requiriendo `sharp` (503 explícito) |
| A-03 virtual como `[0]` | Corregido |
| A-04 Star tratado como ESC/POS | Corregido (registro de protocolos) |
| A-05 configuración solo por `.env` | Corregido (`config.json` y `/v1/config`) |
| A-06 a A-15, A-18 a A-21 | Corregidos |
| A-16 JSON de la venta en `tmp/` (resolver de `pos_print_core`) | **Abierto.** Requiere decisión del dueño; no se modificó código ajeno al módulo |
| A-17 `.env` dentro del ejecutable `pkg` | **Abierto**, fuera del alcance |
| A-22 `Add-Type` por trabajo en Windows | **Abierto.** Medirlo en Windows real antes de optimizar |
| A-23 (nuevo) raya `—` en la leyenda no fiscal | Corregido (transliteración) |
| A-24 (nuevo) cola en pausa elegida como `[0]` | Corregido |
| A-25 (nuevo) más de 64 conexiones cortadas sin 429 | Corregido |
| A-26 (nuevo, `pos_print_core`) a 32 columnas los importes ≥ 10.000 se parten dentro de la columna `TOTAL` | **Abierto**, fuera del módulo (`ReceiptPrinter.printProducts`, columna de 10) |

## Hallazgos de las revisiones independientes

| Origen | Severidad | Hallazgo | Estado |
|---|---|---|---|
| Seguridad | P1 | Con `PRINT_MANAGER_TOKEN` el adaptador del back recibía 401 | Corregido: el token se exige solo a navegadores con origen no loopback |
| Seguridad | P2 | ReDoS en `models[].match` | Corregido: los modelos propios usan palabras literales, sin regex |
| Seguridad | P2 | Un carácter de control tumbaba el ticket | Corregido: se elimina el carácter |
| Seguridad | P2 | Orígenes no loopback rechazados | Sin cambio: Electron carga `http://localhost` (`main.ts:54,65`); documentado |
| Seguridad | P2 | `ShareName` fuera de `GET /printers` | Corregido: alias al final, solo si resuelven al mismo dispositivo |
| Seguridad | P3 | `__proto__`, `URIError`, detalles sin autorización | Corregidos |
| Correctitud | P1 | RST TCP durante `end()` tomado como éxito | Corregido (`UNKNOWN`, incierto) |
| Correctitud | P2 | Idempotencia guardaba los fallos seguros | Corregido |
| Correctitud | P2 | Alias y nombre real en colas distintas | Corregido |
| Correctitud | P2 | Discovery desactualizada tras `invalidate()` | Corregido |
| Correctitud | P3 | cupsd caído oculto; falta `fsync`; Unicode recortado | Corregidos |
| Re-auditoría | P2/P3 | ReDoS polinómico y falsos positivos del filtro; alias de otro dueño | Corregidos (cambio de diseño a literales) |

Cada corrección tiene su prueba en `__tests__/review-regressions.test.ts`. La re-auditoría confirmó que no hay rutas de éxito falso ni fugas de `pending`/`counts`/`admitting`.

**Resultado: no quedan hallazgos P0 ni P1 conocidos dentro del alcance verificable.**

## Riesgos y limitaciones pendientes (no verificables aquí)

- **Windows 10/11 real**: el spooler RAW, los nombres Unicode y el rendimiento de PowerShell solo se probaron con simulación. Los controladores v4/XPS pueden rechazar RAW.
- **Linux real**: CUPS con permisos de distribución; probado solo con simulación.
- **Lectura física**: falta confirmar a ojo el ticket del trabajo 10 y escanear QR, EAN-13 y CODE128. El ancho real de la Xprinter (58 u 80 mm) sigue como estimado.
- Sin estado físico en tiempo real (`DLE EOT`): `PRINTED` no se emite y `ACCEPTED` significa "el spooler o el socket recibió el trabajo".
- **Exactamente una impresión** no se puede garantizar con ESC/POS. El cliente legado no envía `Idempotency-Key`, así que un doble clic produce dos tickets.
- `unicodeFont` proporcional: el ajuste de línea estima con 0,65 em y puede recortar texto ancho en negrita (con `monospace`, el valor por defecto, no pasa).
- USB directo, serial y Bluetooth no están implementados ([ADR-12](DECISIONS.md)).
- `qr-image`, `pngjs`, `jpeg-js` y `omggif` llegan de forma transitiva (por `escpos`). No se pudieron declarar como dependencias directas porque `npm install` falla por `exact-cart-totals@16.0.0`.
- CI multiplataforma bloqueado por el mismo motivo.
