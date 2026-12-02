# Registro de decisiones (ADR)

**ADR-01 · El servidor vive dentro de `front-back-server`.** El Electron empaqueta el back y lo ejecuta en el equipo de caja, que es donde están las impresoras. Un back en la nube no tiene acceso a ellas: en ese despliegue se desactiva con `PRINT_MANAGER_ENABLED=false`. Alternativa descartada: un proceso aparte, que agrega instalación y ciclo de vida propios.

**ADR-02 · El contrato legado no se toca.** `GET /printers` sigue devolviendo `string[]` y `POST /print` responde 2xx solo cuando el transporte aceptó el trabajo. La información extra va en `/printers/details`, `/health` y `/v1/*`.

**ADR-03 · Validación estricta antes de producir efectos.** Un comando desconocido da 422 y no se imprime nada; el original lo ignoraba e imprimía tickets incompletos sin avisar. `close` es un no-op y `feed 0` avanza 1 línea, como en el original.

**ADR-04 · Corte con función B y corte automático solo si falta.** `GS V 65|66 n` evita cortar sobre la última línea. Si el trabajo no termina en `cut`, se agrega uno (lo que esperan los clientes del original), sin el corte doble que producía el original.

**ADR-05 · `FS .` en todos los trabajos ESC/POS.** Es el mismo comportamiento de ReceiptPrinterEncoder. Evita el modo Kanji de los clones chinos; las impresoras sin Kanji lo ignoran. Se puede desactivar por perfil.

**ADR-06 · Perfiles por datos, con procedencia.** El registro de modelos usa datos de ReceiptPrinterEncoder (MIT): solo lenguaje, ancho, avance de corte y QR. Precedencia explícita. Nunca se infiere cajón ni cortador por nombre.

**ADR-07 · Configuración del equipo en JSON local, no en la base de datos.** La impresión debe funcionar sin PostgreSQL. Las preferencias del ticket por comercio siguen en `StoreSettings`. El archivo se escribe de forma atómica, versionada y con cuarentena si está corrupto.

**ADR-08 · Sin persistir la cola de trabajos.** Un trabajo sin terminar al reiniciar tiene resultado incierto: reenviarlo podría duplicar un ticket. El registro en memoria (500 trabajos, solo metadatos) basta para diagnóstico. SQLite se descartó para no mezclar tickets con datos de ventas y por la regla "no reintentar trabajos inciertos".

**ADR-09 · No existe el estado `PRINTED`.** Ningún transporte actual entrega evidencia física: el spooler o el socket confirman recepción, no impresión. `DLE EOT` (estado en tiempo real) exige un canal bidireccional que CUPS y el spooler no exponen con colas RAW.

**ADR-10 · Imágenes sin dependencia nativa obligatoria.** Se usa `sharp` si existe; si no, pngjs, jpeg-js y omggif en JS puro (el `.exe` es Node 16 y no incluye `sharp`). Unicode y emoji quedan en `sharp`; sin él, error 503 explícito.

**ADR-11 · Seguridad local por capas.** Loopback, `Host` estricto, `Origin` loopback o lista explícita, token opcional. Cajón y configuración exigen proceso local o token. No se usa CORS como única defensa.

**ADR-12 · Sin USB directo, serial ni Bluetooth.** Requieren módulos nativos (libusb, serialport, noble) que `pkg` no empaqueta para node16-win-x64 sin trabajo adicional, además de permisos de controlador. La vía soportada es la cola del SO. Pendiente: evaluarlo cuando se actualice el empaquetado.
