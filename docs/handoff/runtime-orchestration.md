# Backend bajo orquestación del escritorio (puertos dinámicos)

Documento principal: `front-admin-storev2/docs/plans/dynamic-ports.md`.

Cambios en este repo (rama `fix/dynamic-ports`):

- `src/shared/infrastructure/runtime/orchestration.ts`: contrato con el launcher (`PORT=0`, `POS_BIND_HOST`, `POS_ALLOWED_ORIGINS`, `POS_PUBLIC_ORIGIN`, `POS_ORCHESTRATED`, `POS_INSTANCE_ID`), línea `POS_READY {json}`, `runtimeHealth()` y `watchParent()` (apagado si se cierra el stdin del padre; llama directo a `createShutdown`, idempotente, igual que SIGINT/SIGTERM: en Windows un SIGTERM propio no ejecuta handlers).
- `src/shared/infrastructure/runtime/listen.ts`: con `POS_BIND_HOST` 127.0.0.1/0.0.0.0 ocupa también `[::1]:<puerto>` (los clientes usan `localhost`); `::1` ocupado = puerto ocupado (con `PORT=0` reintenta hasta 5 puertos del SO); sin IPv6 sigue solo IPv4. READY solo tras ambos listeners.
- `src/server.ts`: `listen` con manejo de errores sobre el host y puerto pedidos, puerto efectivo vía `httpServer.address()`, `POS_READY` (incluye el puerto real del print manager) después de `listen`, CORS con orígenes de runtime, `GET /api/runtime/health`, sin abrir el navegador cuando está orquestado.
- `src/modules/employees/domain/invitation-token.ts`: `POS_PUBLIC_ORIGIN` como base de invitaciones (después de `INVITATION_BASE_URL` y de `ADMIN_APP_URL`/`FRONT_URL` en producción).
- Print manager: sin cambios de código. El launcher pasa `PRINT_MANAGER_PORT=0` (ya soportado) y el puerto efectivo se publica en `runtime.json` y en `POS_READY`. Los clientes externos de `esc-pos-printer` que esperan :8000 deben leer `runtime.json`.

Sin variables `POS_*`, el comportamiento es el anterior (`npm start` en el puerto de la config).

Pruebas: `npx jest src/shared/infrastructure/runtime` (10/10).
