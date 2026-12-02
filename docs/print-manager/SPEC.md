# SPEC — POS Print Manager

Servidor local compatible con `esc-pos-printer@1.0.11` que reemplaza al programa externo "ESC-POS Printer Manager". Arranca junto con `front-back-server` (`server.ts → bootstrapPrintManager`) en el equipo que tiene las impresoras. No usa la base de datos ni Internet.

## 1. Contrato HTTP

Escucha solo en loopback (`127.0.0.1` y `::1`), puerto `8000` (fijo en la librería; se puede cambiar con `PRINT_MANAGER_PORT`).

### Legado (sin cambios de forma)

| Método y ruta | Request | Respuesta OK | Errores |
|---|---|---|---|
| `GET /printers` | — | `200 string[]`: nombres elegibles en orden determinista (§5) | `503 DISCOVERY_FAILED` |
| `POST /print` | `{key?, printer, payload: Command[], textSpecial?}` como `text/plain`, `application/json` o sin `Content-Type` | `200 {ok:true, jobId, state:'accepted'\|'simulated', reference?}` solo **después** de que el transporte aceptó los bytes | `400/401/403/404/409/413/415/422/429/502/503/504` `{ok:false, error, message}` |
| `POST /print-test` | `{printer}` | igual que `/print` | igual |

`esc-pos-printer` considera exitoso cualquier 2xx, así que nunca se responde 2xx antes de que el spooler, el socket TCP o el archivo virtual aceptaran el trabajo. "Aceptado" **no** equivale a "impreso" (§6).

### Diagnóstico y administración

| Ruta | Uso | Autorización |
|---|---|---|
| `GET /health` | Estado del servicio, versión, métricas | Ninguna |
| `GET /printers/details` | Dispositivos, protocolo, estado, perfil y procedencia de cada valor | Proceso local (sin `Origin`) o token |
| `GET /v1/jobs/:id` | Estado y metadatos de un trabajo (sin contenido) | Ninguna |
| `GET /v1/config` · `PUT /v1/config` | Leer o guardar la configuración local (§4) | Clientes sin `Origin` (procesos locales) o token si se configuró |
| `DELETE /v1/config/devices/:name` | Restaurar el perfil detectado | Igual que `PUT` |
| `POST /v1/printers/refresh` | Redescubrir (limitado: máx. 1 cada 2 s) | Igual que `PUT` |

GraphQL (admin, mismo proceso): `printerOverview`, `refreshPrinters` (`settings:read` u `orders:read`); `savePrinterSettings`, `resetPrinterSettings`, `setDefaultPrinter`, `assignPrinterRole`, `printTestTicket` (`settings:update`). Ver README §4.

## 2. Comandos

Comandos soportados: `commands` (anidamiento ≤ 8), `text`, `textAsian`, `justify`, `setEmphasis`, `selectPrintMode`, `setFontA|B|C`, `feed`, `cut`, `close`, `pulse`, `qrCode`, `barcode`, `printBase64Image`, `setBarcodeHeight`, `setBarcodeWidth`. `textSpecial` es una bandera del request.

Política de compatibilidad, documentada y probada:
- Comando desconocido u objeto sin `type`: **422 y no se imprime nada.** Se valida todo el payload antes de enviar bytes. Divergencia deliberada con el original, que imprimía tickets incompletos.
- `close`: no-op. Los comandos posteriores se procesan (igual que el original).
- `feed` 0 o ausente: avanza 1 línea (igual que el original).
- `cut`: `GS V 65|66 n` con `n = profile.cutFeed` (función B). Sin cortador: avanza `cutFeed` líneas.
- Corte automático (`autoCut: 'if-missing'`): si el último comando físico no fue `cut`, se agrega uno. Nunca hay doble corte. `autoCut: 'never'` lo desactiva.
- `pulse`: exige `profile.drawer = true`. Desde un navegador (`Origin`) exige además el token.
- No hay comando RAW: no se aceptan bytes arbitrarios del cliente.
- Cada trabajo empieza con `ESC @` (reset) más `FS .` (si `kanjiOff`) más `ESC t n`: el estilo no pasa de un trabajo a otro.

Extensión: `BARCODE_CODE128` (`GS k 73`, juego B).

## 3. Perfiles y capacidades

`PrinterProfile`: `widthDots`, `codePage`/`codePageId`, `cut` (`full|partial|none`), `cutFeed`, `drawer`, `raster` (`gs-v0|esc-star`), `qr` (`native|raster`), `kanjiOff`, `dither` (`threshold|floyd-steinberg`), `threshold`, `unicodeFont`, `replaceUnsupported`, `autoCut`.

Precedencia, de mayor a menor, con la procedencia de cada valor (`configured|env|documented|estimated|default`):
1. Configuración local del dispositivo (`config.json → devices[name].profile`): `configured`.
2. Override de infraestructura (`PRINT_MANAGER_PROFILES[name]`): `env`.
3. Perfil conocido del modelo (registro `domain/model-profiles.ts`, datos de ReceiptPrinterEncoder): `documented`.
4. Inferencia conservadora por nombre (58/80 mm): `estimated`.
5. `defaultProfile`: `default`.

El cajón **nunca** se activa por inferencia: solo por configuración (1) o (2).

Protocolos: `escpos` (único encoder registrado), `star-prnt`, `star-line`, `zpl`, `tspl`, `cpcl`, `pdf/office` (no térmica). Un dispositivo con protocolo sin encoder no es elegible y `POST /print` responde `422 PROTOCOL_UNSUPPORTED`.

## 4. Configuración local

Archivo: `<home>/<PATH_EXTERNAL_OS|app_data>/print-manager/config.json` (`PRINT_MANAGER_CONFIG_DIR` lo cambia). Esquema v1:

```json
{ "version": 1,
  "models": [{ "id": "caja", "match": "tm-t20|caja principal", "protocol": "escpos", "profile": { "widthDots": 576 } }],
  "defaultPrinter": "Xprinter_USB_Printer_Port",
  "roles": { "receipt": "Xprinter_USB_Printer_Port", "kitchen": "Cocina" },
  "devices": { "Xprinter_USB_Printer_Port": { "alias": "Caja", "profile": { "widthDots": 576, "drawer": true } } } }
```

- Validación estricta por esquema. Escritura atómica (archivo temporal más `rename`) y serializada en el proceso.
- Archivo corrupto: se renombra a `config.json.corrupt-<ts>`, se usan los valores por defecto y se registra una advertencia.
- `version` desconocida mayor: solo lectura de valores conocidos; no se sobrescribe.
- Los cambios se aplican sin reiniciar: se invalida el cache de descubrimiento.
- Roles consumidos: `receipt` (venta, precuenta) y `kitchen` (comanda). Rol asignado no disponible → fallo explícito, nunca redirección; sin manager en proceso se lee `config.json` y si es ilegible, falla. La virtual solo admite rol mientras es la predeterminada. Ancho del texto ≤ `widthDots / 12` de la impresora destino.
- Es configuración física del **equipo**, compartida por todos los comercios de ese backend; en la nube desactivar con `PRINT_MANAGER_ENABLED=false`. Las preferencias del ticket por comercio (copias, encabezado, logo) siguen en `StoreSettings` (`pos_print_core`).
- Las variables `PRINT_MANAGER_*` son opcionales; sin `.env` funciona en modo automático.

## 5. Descubrimiento y selección

Drivers: CUPS (macOS/Linux: `lpstat -e`, `lpstat -d`, `lpoptions -p`; salidas independientes del idioma), Windows (`Get-CimInstance Win32_Printer` → JSON), TCP (solo IP configuradas) y virtual (opcional, explícita). Cache de 3 s con deduplicación de consultas concurrentes.

Estados del dispositivo: `ready`, `busy`, `stopped`, `offline`, `unknown`, más `reasons[]` normalizados (`paper-out`, `paper-low`, `cover-open`, `jam`, `cutter-error`, `offline`, `paused`) cuando el sistema los informa. Una cola registrada no implica impresora conectada: el estado se reporta como lo informa el spooler.

Orden de `GET /printers`: `defaultPrinter` de la configuración → `PRINT_MANAGER_PREFERRED` → físicas antes que virtual → ESC/POS conocida → predeterminada del SO → nombre. La virtual solo aparece si es la `defaultPrinter` o la `preferred`: nunca reemplaza en silencio a una física.

Roles (`receipt`, `kitchen`, `bar`, `dispatch`, `cash-close`, `refund`): se guardan en la configuración. El cliente legado no envía rol, así que `[0]` es la predeterminada. Nunca se redirige a otra impresora sin política explícita.

## 6. Trabajos, cola e idempotencia

Una cola FIFO por impresora; las impresoras son independientes (bulkhead). Límites: 12 trabajos pendientes en total y 4 por impresora (429 `QUEUE_FULL`).

Estados: `QUEUED → ENCODING → SENDING → ACCEPTED | FAILED | UNKNOWN`. `PRINTED` no se emite: ningún transporte actual da evidencia física. `CANCELLED` queda reservado.
- `UNKNOWN`: el transporte pudo haber recibido bytes (timeout o cierre después de conectar/escribir). Nunca se reintenta automáticamente.
- Registro en memoria de los últimos 500 trabajos, solo metadatos: id, impresora, estado, bytes, duraciones, código de error.

Idempotencia: header `Idempotency-Key` opcional. Misma clave y mismo payload devuelven el mismo resultado; misma clave con otro payload → 409. La identidad nunca se deduce del contenido. El cliente legado no envía clave: un doble clic produce dos tickets (limitación del protocolo, documentada).

## 7. Seguridad

Loopback únicamente. Valida `Host` (anti DNS-rebinding), `Origin` (loopback o lista explícita), `Sec-Fetch-Site`. Responde al preflight de Private Network Access. Cuerpo ≤ 8 MB, ≤ 2500 comandos, ≤ 32 imágenes, imagen ≤ 4 MB comprimida y ≤ 4 Mpx decodificada. Sin URLs remotas (sin SSRF). Destinos TCP solo desde la configuración. Procesos hijos con `spawn` sin shell y con argumentos separados; los datos van por stdin. Token opcional (`PRINT_MANAGER_TOKEN`, campo `key` o `Authorization: Bearer`), obligatorio para orígenes no loopback y para `pulse`, configuración y detalles desde navegador; los procesos locales (el adaptador del back) imprimen sin token. Los modelos propios usan palabras literales, nunca regex (sin ReDoS).

## 8. Ciclo de vida

Arranque no bloqueante e idempotente. Si el puerto está ocupado, se identifica con `/health` si es otra instancia del POS. No se matan procesos ajenos y no se aborta el back. `SIGINT`/`SIGTERM` drenan los trabajos (tope de 3 s) antes de que `server.ts` salga. Ningún fallo de impresión revierte ni modifica la venta.
