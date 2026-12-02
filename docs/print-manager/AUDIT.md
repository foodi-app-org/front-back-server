# Auditoría inicial — `pos_print_manager` (Fase 0)

Fecha: 2026-12-01 · Rama: `feat/tax-engine` (módulo sin seguimiento en git) · Auditor: Claude.
Alcance: `src/modules/pos_print_manager`, `src/modules/pos_print_core` (adaptador, `ReceiptPrinter`, resolver), `src/modules/tables/infrastructure/print`, `src/server.ts`, empaquetado (`package.json#pkg`, `front-admin-storev2/electron/src/build-backend.js`).

## Línea base

`npx jest src/modules/pos_print_core src/modules/pos_print_manager` → 5 suites, 52 tests, todos pasan (24 del manager, 28 de print_core).
Prueba física previa: la cola CUPS `Xprinter_USB_Printer_Port` (Digital POS/Xprinter USB, macOS en español) imprimió los trabajos 8 y 9 por medio de la librería real `esc-pos-printer@1.0.11`.

## Fuentes verificadas

| Fuente | Estado | Licencia | Uso |
|---|---|---|---|
| `Yayi-Dev/esc-pos-printer-manager` | Disponible. El tag `v1.0.0` apunta a un commit que solo trae el README; el código PHP se publicó después (`f864346`, 2024-07-29). **El binario v1.0.0 no se puede reconstruir desde el código.** | MIT | Contrato HTTP y comportamiento implícito |
| `Yayi-Dev/esc-pos-printer` = npm `esc-pos-printer@1.0.11` | Es la versión instalada en el back (`package.json`). Último commit 2024-05-21. | MIT | Cliente: payload, headers, semántica de éxito |
| `mike42/escpos-php` | Mantenido. El servidor original lo usa. | MIT | Bytes de `cut`, `pulse`, `feed` y QR |
| `NielsLeenheer/ReceiptPrinterEncoder` (antes at-point-of-sale) | Mantenido; npm `@point-of-sale/receipt-printer-encoder@4.0.1` | MIT | Base de 39 modelos (lenguaje, páginas de códigos, cortador, QR) |
| `at-point-of-sale/receipt-printer-capabilities` | **No existe** (404). Los datos viven en `ReceiptPrinterEncoder/data/printers`. | — | — |
| Referencia ESC/POS de Epson | Pública. Se usaron las definiciones de `GS V`, `GS v 0`, `GS ( k`, `ESC t`, `FS .` y `ESC p`. | — | Bytes |

## Comportamiento del servidor original (`print.php`, `index.php`, `printers.php`)

1. **Solo Windows.** `GET /printers` devuelve el **`ShareName` de las impresoras compartidas** (WMI `Shared=True`), no el `Name`. La impresión usa `WindowsPrintConnector(ShareName)`, que copia a `\\localhost\share`.
2. Responde `Access-Control-Allow-Origin: *` sin autenticación. El campo `key` era la licencia de la marca de agua; en `ace360a` dejó de validarse.
3. Al final de **todo** trabajo agrega `cut()` y `close()`. `cut()` = `GS V 65 3` (función B: avanza hasta la cuchilla más 3 líneas y corta). Si el cliente ya cortó, queda un corte doble.
4. Ignora en silencio los comandos desconocidos y los objetos sin `type`. El comando `close` está comentado: no hace nada.
5. `feed` con 0 o `null` avanza 1 línea. `pulse` = `ESC p '0' 60 120`. QR con corrección de errores L. `textSpecial` renderiza todo el texto con la fuente bitmap Unifont.
6. Devuelve 500 ante cualquier excepción. No valida rangos. No hay cola: cada request abre su propio conector.

## Hallazgos

Formato: **ID · prioridad · archivo:línea** — causa raíz / impacto / reproducción / solución / prueba de regresión.

### P1

**A-01 · P1 · `infrastructure/encoder.ts:94`** — El corte se envía como `GS V 0/1` (función A), que corta en el punto actual del papel.
Impacto: en impresoras con cuchilla lejos del cabezal (Xprinter: avance de corte 4 según ReceiptPrinterEncoder), las últimas líneas impresas quedan por debajo de la cuchilla: el corte las atraviesa o pasan al siguiente ticket. El original usaba la función B.
Reproducción: `{type:'text'},{type:'cut'}` produce `1D 56 00`.
Solución: `GS V 65/66 n` con `n = profile.cutFeed` (3 por defecto, como el original).
Prueba: bytes de `cut` completo y parcial con avance.

**A-02 · P1 · `package.json#pkg` (`node16-win-x64`) + `encoder.ts:8`** — Las imágenes y `textSpecial` dependen de `sharp` 0.34, que exige Node ≥ 18.17 y no está en los `assets` de `pkg`.
Impacto: en el `.exe` empaquetado para Windows el logo del ticket (`ReceiptPrinter` → `printBase64Image`) responde 503 y el ticket no se imprime.
Solución: decodificadores en JS puro (pngjs, jpeg-js, omggif, ya presentes en `node_modules`) cuando no hay `sharp`; reescalado y monocromo en JS.
Prueba: el encoder con `sharp` deshabilitado imprime un PNG.

**A-03 · P1 · `escpos-usb-printer.adapter.ts:17` + `application/manager.ts` (`list`)** — El adaptador imprime en `printerList[0]`. Con `PRINT_MANAGER_VIRTUAL=true` y la impresora física desconectada, `[0]` es la impresora virtual: la venta muestra "Ticket enviado a imprimir" sin papel.
Solución: la virtual no aparece en `GET /printers` salvo que sea la predeterminada configurada. Orden determinista: predeterminada de la configuración persistente → `preferred` → térmicas → predeterminada del sistema.
Prueba: la lista no incluye la virtual si no hay predeterminada; con la virtual como predeterminada aparece primera.

**A-04 · P1 · `infrastructure/discovery.ts:8`** — Regresión introducida en la iteración anterior: `star tsp(6|7|8)xx` se clasifica como ESC/POS. Según los datos de ReceiptPrinterEncoder, la TSP650 usa Star Line Mode y la TSP100/mC-Print usan StarPRNT.
Impacto: se envían bytes ESC/POS a un protocolo incompatible y sale basura.
Solución: registro de protocolos; los modelos Star se marcan `star-line`/`star-prnt` y no son elegibles para el encoder ESC/POS (422 `PROTOCOL_UNSUPPORTED`).
Prueba: TSP650 y TSP143 quedan como no ESC/POS.

**A-05 · P1 · configuración** — Todo ajuste (perfil, impresora predeterminada, ancho) depende de variables de entorno. El comerciante tiene que editar `.env` para elegir impresora o ancho.
Solución: repositorio de configuración local en `~/app_data/print-manager/config.json` (versionado, escritura atómica, recuperación de corrupción) y API `/v1/config`.
Prueba: persistencia, archivo corrupto, migración de versión, escritura concurrente.

### P2

**A-06 · P2 · `domain/validation.ts:38`** — Rechaza comandos posteriores a `close`; el original trata `close` como no-op. Un cliente que llame `close()` antes del último `cut()` falla. Solución: `close` es un marcador sin efecto. Prueba: comandos después de `close`.

**A-07 · P2 · `encoder.ts` (sin política de corte automático)** — El original siempre corta al final; nosotros nunca. Un cliente legado que no llama `cut()` deja el ticket sin cortar. Solución: política `autoCut: 'if-missing'`, que corta solo si el último comando físico no fue un corte, sin replicar el corte doble del original. Prueba: con y sin `cut` final, y con 5 copias se emiten exactamente 5 cortes.

**A-08 · P2 · `encoder.ts:80`** — `FS .` (salir del modo Kanji) solo se envía en modelos inferidos como chinos. ReceiptPrinterEncoder lo envía en la inicialización de todas las impresoras ESC/POS. Una cola configurada por `QUEUES`/TCP no lo recibe e imprime las tildes como caracteres chinos en clones. Solución: activado por defecto en todo perfil ESC/POS y desactivable por perfil. Prueba: bytes de inicialización.

**A-09 · P2 · `application/manager.ts:24`** — Un nombre repetido entre drivers (cola CUPS y TCP con el mismo nombre) lanza `DUPLICATE_PRINTER` y deja **todo** el descubrimiento en 503. Solución: conservar el primero, registrar advertencia y marcar el conflicto en los detalles. Prueba: dos drivers con el mismo nombre.

**A-10 · P2 · `main/config.ts:37`** — `virtualDirectory` se resuelve relativo al `cwd`, distinto de `~/app_data` que usa el resto del back (`uploaded-image.ts:20`). Además los `.bin` se acumulan sin límite y pueden contener datos personales. Solución: `~/app_data/print-manager/virtual` con retención (24 h, máximo 200 archivos). Prueba: limpieza.

**A-11 · P2 · `src/server.ts:60-68`** — `SIGINT`/`SIGTERM` hacen `process.exit()` sin drenar los trabajos de impresión (pueden quedar a medio enviar). Solución: `stopPrintManager()` con tope de 3 s antes de salir. Prueba: `stop()` espera el trabajo en curso.

**A-12 · P2 · `infrastructure/drivers.ts:31`** — Un error TCP después de conectar se reporta igual que uno antes de conectar. No hay estados de trabajo: no se distingue fallido de incierto. Solución: máquina de estados `QUEUED→ENCODING→SENDING→ACCEPTED|FAILED|UNKNOWN`; un error después de haber escrito bytes queda `UNKNOWN` y nunca se reintenta. Prueba: servidor TCP que cierra a mitad del envío.

**A-13 · P2 · sin observabilidad** — Solo hay líneas de texto en el log. No hay duración, bytes, estado, métricas ni profundidad de cola. Solución: log estructurado sin contenido del ticket y contadores en `/health`. Prueba: métricas tras un trabajo OK y uno fallido.

**A-14 · P2 · Windows (`infrastructure/windows.ts`)** — El original publica `ShareName`. Un cliente que guardó el nombre compartido no encuentra la impresora. Solución: alias por `ShareName`. Prueba: parser y resolución por alias.

**A-15 · P2 · estado del dispositivo** — `printer-state-reasons` de CUPS (`media-empty`, `cover-open`, `offline-report`…) no se traduce a causas accionables. Solución: mapeo con evidencia; si el sistema no informa, el estado queda `unknown`. Prueba: fixtures de motivos.

**A-16 · P2 · `pos_print_core.resolver.ts:198`** — Cada impresión escribe el carrito completo en `tmp/pos_print_core/sale-totals-<id>.json`, con datos de venta y sin retención. Está fuera del módulo y no se modifica; requiere decisión del dueño (recomendación: eliminarlo o limitarlo a desarrollo).

**A-17 · P2 · `package.json#pkg.assets`** — El `.env` se empaqueta dentro del ejecutable, con sus secretos. Fuera del alcance del módulo; se reporta.

**A-18 · P2 · seguridad de `pulse`** — Cualquier página en un origen loopback puede abrir el cajón si el perfil tiene `drawer: true`. Solución: `pulse` requiere token cuando la request viene de un navegador (`Origin`); los clientes de proceso (el back) sin `Origin` quedan permitidos. Prueba: 403 con `Origin` y sin token.

### P3

**A-19 · P3 · `encoder.ts`** — `feed` 0 no avanza; el original avanza 1 línea. Se alinea con el original.
**A-20 · P3 · imágenes** — Solo umbral fijo 128, sin dithering ni umbral configurable. Las fotos salen planas. Solución: `dither: 'threshold'|'floyd-steinberg'` y `threshold` por perfil.
**A-21 · P3 · códigos de barras** — Falta CODE128, muy usado en referencias de venta. Solución: `BARCODE_CODE128` (`GS k 73`, juego B). Es una extensión: la librería no lo expone en su enum, pero el servidor lo acepta.
**A-22 · P3 · Windows** — `Add-Type` compila C# en cada trabajo (aprox. 1–2 s). Se documenta; requiere probarse en Windows real antes de optimizar.

## No verificable en este entorno

Windows 10/11 real, Linux real, Bluetooth, serial, impresoras de red físicas, lectura de estado en tiempo real (`DLE EOT`), escaneo físico de QR y códigos de barras. No se declara soporte de estos casos.
