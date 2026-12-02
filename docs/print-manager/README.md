# POS Print Manager — manual

Servidor local de impresión térmica ESC/POS incluido en `front-back-server` (`src/modules/pos_print_manager`). Reemplaza al programa "ESC-POS Printer Manager" sin instalar nada más. No requiere `.env`, base de datos ni Internet.

Documentos relacionados: [SPEC](SPEC.md) · [Auditoría inicial](AUDIT.md) · [Auditoría final](FINAL-AUDIT.md) · [Compatibilidad](COMPATIBILITY.md) · [Decisiones](DECISIONS.md) · [Pruebas](TESTING.md) · [Changelog](CHANGELOG.md)

## 1. Arquitectura

```
HTTP (infrastructure/http.ts)          contrato legado + /v1, seguridad, límites
  └─ validación (domain/validation.ts)  payload completo antes de producir efectos
PrintManager (application/manager.ts)  descubrimiento con cache, selección, colas por impresora, idempotencia
  ├─ JobRegistry (application/jobs.ts) máquina de estados, métricas, solo metadatos
  ├─ resolveProfile (application/profiles.ts)  precedencia y procedencia del perfil
  │    └─ registro de modelos y protocolos (domain/model-profiles.ts)
  ├─ encoders (infrastructure/encoder.ts)  registro por protocolo y por comando
  │    ├─ codepages.ts                    texto, transliteración
  │    └─ images.ts                       decodificación (sharp o JS), escalado, dithering, raster, QR raster
  └─ Driver (puerto)                      transporte físico
       ├─ CupsDriver (macOS/Linux)        lpstat -e / lpoptions -p / lp -o raw
       ├─ WindowsDriver                   Win32_Printer + WritePrinter RAW (PowerShell)
       ├─ TcpDriver                       AppSocket 9100 (IP configurada)
       └─ VirtualDriver                   archivos .bin (QA)
ConfigStore (infrastructure/config-store.ts)  ~/app_data/print-manager/config.json
bootstrap (main/bootstrap.ts)          arranque junto al back, refresco periódico, apagado ordenado
```

Puertos (interfaces): `Driver` (descubrimiento y transporte), `Encoder` (protocolo), `CommandHandler` (comando), `ModelEntry` (perfil por modelo), `ConfigStore` (configuración). Cada extensión se agrega en su registro, sin tocar el núcleo.

## 2. Contrato HTTP

Ver [SPEC §1](SPEC.md#1-contrato-http). Ejemplos:

```bash
curl -s http://localhost:8000/printers                       # ["Xprinter_USB_Printer_Port"]
curl -s http://localhost:8000/printers/details               # protocolo, estado, perfil y procedencia
curl -s http://localhost:8000/health                         # métricas
curl -s -X POST http://localhost:8000/print-test -d '{"printer":"Xprinter_USB_Printer_Port"}'
curl -s -X POST http://localhost:8000/print -H 'Idempotency-Key: venta-123-copia-1' \
  -d '{"printer":"Xprinter_USB_Printer_Port","payload":[{"type":"text","payload":"Hola ñandú\n"},{"type":"cut"}]}'
curl -s http://localhost:8000/v1/jobs/<jobId>                # QUEUED|ENCODING|SENDING|ACCEPTED|FAILED|UNKNOWN
```

Respuesta de error: `{ ok:false, error:"PRINTER_STOPPED", message:"…", uncertain?:true }`. Con `uncertain: true` la impresora pudo haber recibido el trabajo: **no reintentar automáticamente**; revisar el papel.

## 2.1 Puerto aleatorio

- Por defecto escucha en el 8000. Si otro programa lo ocupa, toma un puerto libre que asigna el sistema operativo y lo registra en el log. Si lo ocupa otro back del POS, no arranca una segunda instancia (`ALREADY_RUNNING`).
- El puerto real se publica en `~/app_data/print-manager/runtime.json` (`{service, port, pid, startedAt}`) y en `GET /health → port`.
- **Back (ventas y comandas)**: usa `PosPrinter` (`@modules/pos_print_manager`) en el mismo proceso, sin HTTP ni puerto fijo. Funciona con cualquier puerto y también en el `.exe` con Node 16, que no tiene `fetch`.
- **Otros procesos**: `new PosPrinter()` lee el puerto de `runtime.json` y usa `node:http`. Tiene la misma API y el mismo payload que `esc-pos-printer`. También acepta `{ baseUrl }` explícito.
- **Clientes que usen `esc-pos-printer` sin cambios** (URL fija `http://localhost:8000`) solo funcionan si el puerto real es el 8000.

## 3. Instalar una impresora nueva sin tocar `.env`

1. Instalar la impresora en el sistema operativo:
   - **macOS**: Ajustes → Impresoras → `+` → elegir la USB. Con controlador "Genérico" o "PostScript genérico" funciona: el manager envía en RAW (`lp -o raw`), que no pasa por el controlador.
   - **Linux**: `sudo apt install cups cups-client`, luego `lpadmin -p POS80 -E -v usb://… -m raw` (o la interfaz web de CUPS en `http://localhost:631`). El usuario del back necesita permiso para imprimir (grupo `lp` o `lpadmin` según la distribución).
   - **Windows 10/11**: instalar el controlador del fabricante, o "Generic / Text Only" en un puerto USB00x. No hace falta compartirla.
2. En menos de 30 s aparece en `GET /printers` (refresco periódico), o de inmediato con `POST /v1/printers/refresh`.
3. Si hay varias impresoras, elegir la predeterminada:
   ```bash
   curl -s -X PUT http://localhost:8000/v1/config -d '{"version":1,"defaultPrinter":"Xprinter_USB_Printer_Port"}'
   ```
4. Ajustar el perfil solo si hace falta (ancho 80 mm, cajón, sin cortador):
   ```bash
   curl -s -X PUT http://localhost:8000/v1/config -d '{"version":1,"defaultPrinter":"Xprinter_USB_Printer_Port",
     "devices":{"Xprinter_USB_Printer_Port":{"alias":"Caja","profile":{"widthDots":576,"drawer":true}}}}'
   ```
   `PUT` reemplaza la configuración completa: primero hay que leerla con `GET /v1/config`. Restaurar lo detectado: `curl -X DELETE http://localhost:8000/v1/config/devices/Xprinter_USB_Printer_Port`.

Los endpoints `/v1/config` solo aceptan procesos locales (sin `Origin`) o el token si se configuró `PRINT_MANAGER_TOKEN`.

## 4. Configuración

### `config.json` (equipo; `~/app_data/print-manager/config.json`)

| Campo | Uso |
|---|---|
| `defaultPrinter` | Primera de `GET /printers` (la que usan los clientes legados) |
| `roles.{receipt,kitchen,bar,dispatch,cash-close,refund}` | Asignación por tipo de documento; el backend usa `receipt` y `kitchen` (ver abajo) |
| `devices[name].alias` | Nombre alternativo aceptado en `POST /print` |
| `devices[name].protocol` | Forzar protocolo (p. ej. Star TSP650 en emulación ESC/POS → `escpos`) |
| `devices[name].profile` | `widthDots` (384=58 mm, 512=80 mm a 180 dpi, 576=80 mm a 203 dpi), `codePage`/`codePageId`, `cut`, `cutFeed`, `autoCut`, `drawer`, `raster`, `qr`, `kanjiOff`, `dither`, `threshold`, `unicodeFont`, `replaceUnsupported` |
| `models[]` | Modelos propios: `{id, match, protocol, profile}`; `match` = palabras literales separadas por `\|` (sin regex, sin distinguir mayúsculas) |

Si el archivo está corrupto, se renombra a `config.json.corrupt-<ts>` y se usan valores por defecto. Escrito por una versión más nueva: queda en solo lectura.

### Administración desde la app (GraphQL)

Página **Configuración → Impresoras** del admin. Opera sobre el manager del mismo proceso del backend (sin HTTP ni token); si no corre en ese proceso, `printerOverview` devuelve `available: false` y las mutaciones `PRINT_MANAGER_UNAVAILABLE`.

| Operación | Uso | Permiso |
|---|---|---|
| `printerOverview` | Estado, perfil, predeterminada y roles | `settings:read` u `orders:read` (cajeros) |
| `refreshPrinters` | Redescubrir (limitado: máx. 1 cada 2 s; las llamadas concurrentes comparten la consulta al SO) | `settings:read` u `orders:read` |
| `savePrinterSettings` · `resetPrinterSettings` · `setDefaultPrinter` · `assignPrinterRole` · `printTestTicket` | Editar `config.json` / imprimir prueba | `settings:update` |

Roles conectados: `receipt` (ticket de venta y precuenta de mesa) y `kitchen` (comanda de cocina). Si el rol tiene impresora y no está disponible, el documento falla; **nunca se redirige** a otra. Sin manager en proceso, el rol se lee de `config.json` publicado; si no se puede leer, falla. `assignPrinterRole` solo asigna `receipt|kitchen` (los demás roles del esquema se conservan por compatibilidad y solo se pueden quitar con `name: null`) e impresoras ESC/POS; la virtual solo mientras sea la predeterminada. El ancho del ticket se limita a las columnas de la impresora destino (`widthDots / 12`: 384 → 32, 576 → 48) solo si su ancho es conocido (configurado, env, modelo documentado o estimado por nombre); el 384 conservador sin pistas (procedencia `default`) no recorta.

Alcance: la configuración es **por equipo** y la comparten todos los comercios atendidos por ese backend. En despliegues en la nube (multi-comercio) desactivar el manager (`PRINT_MANAGER_ENABLED=false`).

### Variables de entorno (opcionales, infraestructura)

`PRINT_MANAGER_ENABLED`, `PRINT_MANAGER_PORT` (8000; `0` = siempre aleatorio), `PRINT_MANAGER_PORT_FALLBACK` (`true`: si otro programa ocupa el puerto, usa uno aleatorio), `PRINT_MANAGER_TOKEN` (≥ 24 caracteres), `PRINT_MANAGER_ORIGINS` + `PRINT_MANAGER_ALLOW_BROWSER` (orígenes no loopback), `PRINT_MANAGER_QUEUES` (restringir colas), `PRINT_MANAGER_DISCOVER_ALL`, `PRINT_MANAGER_PREFERRED`, `PRINT_MANAGER_PROFILE` / `PRINT_MANAGER_PROFILES` (overrides), `PRINT_MANAGER_TCP` (`[{"name":"Cocina","host":"192.168.1.50","port":9100}]`), `PRINT_MANAGER_VIRTUAL`, `PRINT_MANAGER_VIRTUAL_DIR`, `PRINT_MANAGER_VIRTUAL_FAULT` (`offline|paper-out|partial|timeout`, solo QA), `PRINT_MANAGER_CONFIG_DIR`, `PATH_EXTERNAL_OS`.

Precedencia del perfil: `config.json` > `PRINT_MANAGER_PROFILES[name]` > `PRINT_MANAGER_PROFILE` > modelo documentado > estimación por nombre > valores por defecto. Las preferencias del ticket por comercio (copias, encabezado, logo, papel 58/80 del texto) siguen en `StoreSettings` (`pos_print_core`).

## 5. Extender

**Nuevo fabricante o modelo**: agregar un `ModelEntry` en `domain/model-profiles.ts` (regex, código revisado) o en `config.json → models` sin recompilar (`match` literal: `"tm-t20|caja 1"`), con `match`, `protocol`, `profile` y `source: 'documented'` solo si hay ficha del fabricante. Agregar un caso a `__tests__/discovery.test.ts` (`Protocol registry`). No inferir cajón ni cortador sin documentación.

**Nuevo transporte**: implementar `Driver { name; list(); submit(device, bytes, jobId) }` en `infrastructure/`. Reglas: sin shell; datos por stdin o socket; lanzar `PrintError(status, code, msg, uncertain)` con `uncertain = true` si los bytes pudieron llegar. Registrarlo en `main/bootstrap.ts`. Probarlo con un servidor o runner simulado (ver `TcpDriver` y `CupsDriver` en los tests).

**Nuevo protocolo** (StarPRNT, TSPL…): implementar `Encoder { encode(request, profile) }` y registrarlo en `encoders` (`infrastructure/encoder.ts`). Desde ese momento `printableProtocol` debe incluirlo (`domain/model-profiles.ts`).

**Nuevo comando**: validar el payload en `domain/validation.ts` (tipo, rango, longitud) y registrar un `CommandHandler { physical, encode }` en `escposCommands`. Agregar el test de bytes en `encoder.test.ts`. Nunca aceptar bytes crudos del cliente.

## 6. Troubleshooting

| Síntoma | Causa probable | Acción |
|---|---|---|
| `GET /printers/details` → 401 desde el navegador | Requiere proceso local o token | Consultar con `curl` o enviar `Authorization: Bearer <token>` |
| `GET /printers` → `[]` | Sin cola en el SO, o todas son PDF, láser o etiquetas | Instalar la impresora (§3); revisar `GET /printers/details` (`protocol`, `eligible`) |
| `PRINTER_STOPPED` | Cola en pausa en el SO | macOS/Linux: `cupsenable <cola>`; Windows: reanudar en "Impresoras" |
| `PROTOCOL_UNSUPPORTED` | Star StarPRNT/Line, ZPL, TSPL | Usar una impresora ESC/POS o, si el equipo tiene emulación ESC/POS activa, `devices[name].protocol = "escpos"` |
| Tildes como caracteres chinos | Clon en modo Kanji | `kanjiOff: true` (valor por defecto) |
| Tildes como otros símbolos | Tabla `ESC t` distinta | Ajustar `codePage` y `codePageId` según el manual del modelo (Citizen: 2 = cp858) |
| QR impreso como basura o en blanco | Firmware sin `GS ( k` | `qr: "raster"` |
| Logo cortado o ancho | `widthDots` incorrecto | 384 (58 mm), 512 (80 mm, 180 dpi), 576 (80 mm, 203 dpi) |
| Corte atraviesa la última línea | Cuchilla lejos del cabezal | Subir `cutFeed` (Xprinter/Epson: 4) |
| No corta | Sin cortador | `cut: "none"` (avanza papel para cortar a mano) |
| `IMAGE_ENGINE_UNAVAILABLE` | `.exe` sin `sharp` usando `textSpecial`/`textAsian` o WebP | Usar texto normal (cp850 cubre español y portugués) y PNG/JPEG |
| `ALREADY_RUNNING` / `PORT_IN_USE` en el log | Otro back del POS o el programa original en el 8000 | Cerrar el programa original; el back sigue funcionando sin impresión |
| `uncertain: true` | Timeout o corte de conexión con bytes posiblemente enviados | Revisar el papel antes de reimprimir |

## 7. Guía de prueba física

Ejecutar solo con autorización y una impresora a la vez:
1. `curl -s http://localhost:8000/printers/details`: anotar `protocol`, `widthDots` y su procedencia.
2. `POST /print-test`: debe salir el título centrado en negrita, las tildes, ñ, ü, ¿ y ¡ correctas, y un corte (o avance si no tiene cortador).
3. Ticket completo con logo, QR y código de barras (ver `scratchpad` de la sesión o `__tests__/http.test.ts` → golden master). Verificar: el logo no se sale del ancho, el QR se lee con el celular y lleva el contenido exacto, el EAN-13 y el CODE128 se escanean, y la línea de 32 o 48 caracteres no se parte.
4. Copias: configurar 2 copias en el comercio, imprimir una venta, y comprobar 2 tickets y 2 cortes.
5. Cajón: solo si `drawer: true` está configurado y hay autorización; enviar `{"type":"pulse"}` desde el back (sin `Origin`).
6. Registrar el resultado en [COMPATIBILITY.md](COMPATIBILITY.md) como "Verificado físicamente", con fecha, SO y modelo.
