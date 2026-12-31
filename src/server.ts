// Primero: configuración no secreta del binario de escritorio (no hace nada fuera de pkg).
import './configs/desktop-env.bootstrap'
// Segundo: ningún error sale al registro con datos del comercio (backend.log se entrega a soporte).
import './shared/infrastructure/runtime/guard-console'

import { timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import { createServer } from 'node:http'
import { isIP } from 'node:net'
import path from 'node:path'
import { ApolloServer, HeaderMap } from '@apollo/server'
import { ApolloServerPluginDrainHttpServer } from '@apollo/server/plugin/drainHttpServer'
import {
  ApolloServerPluginLandingPageLocalDefault,
  ApolloServerPluginLandingPageProductionDefault
} from '@apollo/server/plugin/landingPage/default'
import { makeExecutableSchema } from '@graphql-tools/schema'

import cookieParser from 'cookie-parser'
import { dataBackups } from '@modules/data_backups/main/data-backups.factory'
import { CREDENTIAL_COMMAND, credentialCommandMain } from '@modules/electronic_invoicing/main/credential-command'
import { startFiscal } from '@modules/electronic_invoicing/main/fiscal-worker'
import { startOrderNotifications } from '@modules/order_notifications/infrastructure/dispatcher'
import { productImportProgressSubscriber, startProductImportProcessor } from '@modules/product_imports/infrastructure/processing/product-import-runner'
import { createPushNotificationsModule } from '@modules/push_notifications'
import { bootstrapReportWorker } from '@modules/reports/main/report-worker.bootstrap'
import { startRewardsAchievements } from '@modules/rewards/infrastructure/achievements-worker'
import { startRewardsCampaigns } from '@modules/rewards/infrastructure/campaigns-worker'
import { startRewardsReconciliation } from '@modules/rewards/infrastructure/reconcile-worker'
import { startRewardsSync } from '@modules/rewards/infrastructure/sync/sync-worker'
import { type SaleMaintenance,startSaleMaintenance } from '@modules/sales/infrastructure/sale-maintenance-worker'
import { bootstrapCancellationRecovery } from '@modules/sales_cancellations/main/cancellation-recovery.bootstrap'
import { startSupplierImportProcessor, supplierImportProgressSubscriber } from '@modules/supplier_imports/infrastructure/processing/supplier-import-runner'
import { startWallet } from '@modules/wallet_payments/main/wallet-worker'
import { outdatedTenants, runTenantMigrations } from '@shared/infrastructure/db/sequelize/migrations/tenant-runner'
import { runPublicMigrations } from '@shared/infrastructure/db/sequelize/migrations/umzug.config'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { sqliteFiles } from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { startBackupSchedule } from '@shared/infrastructure/db/sequelize/sqlite-backup'
import { acquireInstanceLock, releaseInstanceLock } from '@shared/infrastructure/db/sequelize/sqlite-instance-lock'
import { type SqliteMaintenance,startSqliteMaintenance } from '@shared/infrastructure/db/sequelize/sqlite-maintenance'
import { diagnoseSqliteSchema } from '@shared/infrastructure/db/sequelize/sqlite-schema-diagnostics'
import { eventBus } from '@shared/infrastructure/event-bus'
import { registerSubscribersFromModules } from '@shared/infrastructure/event-bus/registry'
import { graphqlJsonParser } from '@shared/infrastructure/graphql/graphql-json-parser'
import { bodyToString } from '@shared/utils/body-to-string'
import { childEnv } from '@shared/utils/child-env'
import { LogDanger, LogInfo, LogWarning } from '@shared/utils/logger.utils'
import { config } from 'configs/app.config'
import cors from 'cors'
import type {
 NextFunction,Request, Response
} from 'express'
import express from 'express'
import { PubSub } from 'graphql-subscriptions'
import { graphqlUploadExpress } from 'graphql-upload-ts'
import { useServer } from 'graphql-ws/lib/use/ws'
import helmet from 'helmet'
import morgan from 'morgan'
import { WebSocketServer } from 'ws'

import { cashManagementChangedSubscriber } from './modules/cash_management/infrastructure/subscribers/cash-management-changed.subscriber'
import { deviceSecretHash } from './modules/device_pairing/application/device-pairing.service'
import { devicePairedSubscriber } from './modules/device_pairing/infrastructure/realtime/device-paired'
import { employeeSignInSubscriber } from './modules/device_pairing/infrastructure/realtime/employee-sign-in'
import { bootstrapPrintManager, stopPrintManager } from './modules/pos_print_manager'
import {
  inventoryAvailabilitySubscriber,
  startInventoryOutboxSweeper
} from './modules/stock/infrastructure/outbox/inventory-outbox.relay'
import { tableActivitySubscriber } from './modules/tables/infrastructure/subscribers/table-activity.subscriber'
import { startWhatsappEventRelay, stopWhatsappEventRelay } from './modules/whatsapp_sessions/infrastructure/realtime/whatsapp-session-events'
import { applyAuthorization } from './shared/infrastructure/authorization/authorize'
import { context } from './shared/infrastructure/graphql/context'
import resolvers from './shared/infrastructure/graphql/resolvers'
import { typeDefs } from './shared/infrastructure/graphql/typeDefs'
import routes from './shared/infrastructure/res/routes'
import { listenWithLoopbackGuard } from './shared/infrastructure/runtime/listen'
import {
  announceDbLocked,
  announceReady,
  bindHost,
  createShutdown,
  isOrchestrated,
  listenPort,
  reportSchemaFailure,
  runtimeAllowedOrigins,
  runtimeHealth,
  watchParent
} from './shared/infrastructure/runtime/orchestration'
import { getLocalIpv4, trustedLanOrigin } from './shared/utils/network.utils'
import { wsSchema } from './ws-schema'

const FLAG_PATH = path.join(__dirname, '.url_opened')
const cleanup = () => {
  if (fs.existsSync(FLAG_PATH)) {
    fs.unlinkSync(FLAG_PATH)
    console.log('🧹 Limpieza: flag eliminado.')
  }
}

// Eventos comunes de salida
process.on('exit', cleanup)

// Listeners closed on shutdown (the HTTP server and, when bound, its ::1 guard).
const listeners: Array<{ close: () => unknown }> = []
/** Above this size the start-up backup would delay the first sale: it is left to the background schedule. */
const SQLITE_BLOCKING_BACKUP_MAX_BYTES = 256 * 1024 * 1024
let stopRewardsReconciliation: (() => void) | undefined
let stopRewardsSync: (() => void) | undefined
let stopProductImports: (() => void) | undefined
let stopSupplierImports: (() => void) | undefined
let stopOrderNotifications: (() => Promise<void>) | undefined
let stopFiscal: (() => Promise<void>) | undefined
let stopWallet: (() => Promise<void>) | undefined
let stopRewardsAchievements: (() => void) | undefined
let stopRewardsCampaigns: (() => void) | undefined
let saleMaintenance: SaleMaintenance | undefined
let stopSqliteMaintenance: (() => Promise<void>) | undefined
let sqliteMaintenance: SqliteMaintenance | undefined
let stopSqliteBackups: (() => void) | undefined
// Print jobs are drained (max 3 s) so a ticket is not cut mid-transfer.
const shutdown = createShutdown({
  cleanup: () => {
    cleanup()
    eventBus.unsubscribeAll()
  },
  stop: () => {
    for (const listener of listeners) listener.close()
    stopWhatsappEventRelay()
    stopRewardsReconciliation?.()
    stopRewardsSync?.()
    stopProductImports?.()
    stopSupplierImports?.()
    stopRewardsAchievements?.()
    stopRewardsCampaigns?.()
    stopSqliteBackups?.()

    // Statistics are refreshed before the connections close; a failure never blocks the shutdown.
    return Promise.all([stopPrintManager(), stopOrderNotifications?.(), stopFiscal?.(), stopWallet?.(), saleMaintenance?.stop().catch(() => undefined), stopSqliteMaintenance?.().catch(() => undefined)])
  },
  exit: () => process.exit(),
  onTimeout: () => { console.error('⛔ Apagado forzado: el cierre no terminó a tiempo (consulta SQLite larga o tarea colgada)') }
})

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

process.on('uncaughtException', (err) => {
  console.error('❌ Error no capturado:', err)
  cleanup()
  process.exit(1)
})

// Without this handler Node >= 15 terminates the process on any promise
// rejected without a catch (e.g. a fire-and-forget call). Writes that matter
// run inside DB transactions, so a stray rejection cannot leave partial
// state: log it loudly and keep serving instead of taking the POS down.
process.on('unhandledRejection', (reason) => {
  console.error('❌ Promesa rechazada sin manejar:', reason)
})

const schema = makeExecutableSchema({ typeDefs, resolvers: applyAuthorization(resolvers) })
const isProd = process.env.NODE_ENV === 'production'
const app = express()
const httpServer = createServer(app)
const server = new ApolloServer({
  schema,
  introspection: !isProd, // 👈 habilita introspección solo en dev
  csrfPrevention: false,
  plugins: [
    ApolloServerPluginDrainHttpServer({ httpServer }),
    isProd
      ? ApolloServerPluginLandingPageProductionDefault({
          graphRef: 'My-Graph-j594ng@current', // 👈 Apollo Studio en prod
          footer: false
        })
      : ApolloServerPluginLandingPageLocalDefault({
          headers: {
            'Content-Security-Policy':
              'default-src \'self\' https://embeddable-sandbox.cdn.apollographql.com/;'
          },
          embed: true
        }) // 👈 Apollo Sandbox en dev
  ]
})

;(async () => {
  // Desktop app: this same binary loads one fiscal credential and exits; it never becomes a server.
  if (process.argv[2] === CREDENTIAL_COMMAND) await credentialCommandMain(process.argv.slice(3))
  // One server per SQLite file (sqlite-instance-lock.ts): before anything opens the database.
  const lockedDatabase = sqliteFiles()?.database

  if (lockedDatabase) {
    const lock = acquireInstanceLock(lockedDatabase)

    if (!lock.acquired) {
      console.error(`⛔ Otro servidor (pid ${lock.owner?.pid ?? '?'}, desde ${lock.owner?.startedAt ?? '?'}) ya usa ${lockedDatabase}. ` +
        'Detenlo antes de iniciar este: dos servidores sobre la misma base impiden reiniciar el WAL.')
      // Pipes are asynchronous on macOS/Windows: exit once the launcher got the line.
      await announceDbLocked({ pid: lock.owner?.pid ?? null, startedAt: lock.owner?.startedAt ?? null })
      process.exit(1)
    }
    if (lock.replaced) LogInfo(`SQLite: bloqueo de un servidor terminado (pid ${lock.replaced.pid}) reemplazado`)
    process.on('exit', () => { releaseInstanceLock(lockedDatabase) })
  }
  // Iniciar servidor de impresión en paralelo
  const printManagerReady = bootstrapPrintManager()

  // Exit with the desktop shell even if it crashes (no orphaned backend holding the port/DB).
  // Direct call: on Windows a self-sent SIGTERM kills without running handlers.
  watchParent(shutdown)
  const pubsub = new PubSub()

  eventBus.subscribe(cashManagementChangedSubscriber(pubsub))
  eventBus.subscribe(tableActivitySubscriber(pubsub))
  eventBus.subscribe(employeeSignInSubscriber(pubsub))
  eventBus.subscribe(devicePairedSubscriber(pubsub))
  eventBus.subscribe(inventoryAvailabilitySubscriber(pubsub))
  eventBus.subscribe(productImportProgressSubscriber(pubsub))
  eventBus.subscribe(supplierImportProgressSubscriber(pubsub))
  // SQLite only: a verified backup before ANY schema change touches the file, public tables included
  // (when none is recent and the file is small enough not to delay the start); then upkeep and daily
  // backups in the background.
  const sqlite = sqliteFiles()
  const backups = dataBackups()
  const backupLog = (result: { file: string, bytes: number, durationMs: number } | Error): void =>
    LogInfo(result instanceof Error ? `SQLite backup failed: ${result.message}` : `SQLite backup ${result.file} (${result.bytes} bytes, ${result.durationMs} ms)`)

  try {
    await backups?.beforeStart(SQLITE_BLOCKING_BACKUP_MAX_BYTES)
  } catch (error) {
    LogDanger(`SQLite backup failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  // Ensure the `public.*` tables and their seed data exist before serving
  // requests. Idempotent: only pending migrations are applied. A failure here
  // does not prevent the server from starting: /api/runtime/health reports it.
  try {
    // Single awaited sync before migrations: some public seeds (e.g.
    // category_stores, filter_configs) depend on model-defined tables.
    await connect().sync()
    await runPublicMigrations()
  } catch (error) {
    reportSchemaFailure()
    LogDanger('Public migrations failed on bootstrap: ' + (error as Error).message)
  }
  // Existing stores get new tenant tables (e.g. the order workflow) without being recreated.
  try {
    await runTenantMigrations()
  } catch (error) {
    reportSchemaFailure()
    LogDanger('Tenant migrations failed on bootstrap: ' + (error as Error).message)
  }
  // event subscribers rxjs
  registerSubscribersFromModules(path.resolve(__dirname, '..'), pubsub)
  // Start the report export worker (local DB-backed job queue) and recover any
  // jobs interrupted by a previous shutdown. Non-blocking: failures are logged.
  void bootstrapReportWorker(pubsub)
  // Recover paid cancellations stuck between "prepared" and "refund linked".
  bootstrapCancellationRecovery()
  await server.start()
  // WhatsApp session changes (microservice → store topic) for the whatsappSessionChanged subscription.
  startWhatsappEventRelay(pubsub)
  // Only the Electron LAN gateway can supply the remote address used by auth
  // limits and employee audits. Direct local requests keep the socket address.
  const lanProxyKey = process.env.POS_LAN_PROXY_KEY

  if (lanProxyKey && process.env.POS_ORCHESTRATED === '1') {
    const expectedKey = Buffer.from(lanProxyKey)

    app.use((req, _res, next) => {
      const key = req.get('x-pos-lan-key')
      const ip = req.get('x-pos-lan-ip')
      const origin = req.get('x-pos-lan-origin')

      if (req.socket.remoteAddress === '127.0.0.1' && key && ip && isIP(ip) &&
          Buffer.byteLength(key) === expectedKey.length && timingSafeEqual(Buffer.from(key), expectedKey)) {
        Object.defineProperty(req, 'ip', { value: ip })
        // An invalid proxy origin is ignored; auth start then fails closed.
        const lanOrigin = trustedLanOrigin(origin)

        if (lanOrigin) Object.defineProperty(req, 'posLanOrigin', { value: lanOrigin })
      }
      next()
    })
  }
  // 🌐 CORS
  // Development: also allow the admin app opened from the LAN IP
  // (invitation links shared to phones on the same Wi‑Fi).
  const lanIp = process.env.NODE_ENV !== 'production' ? getLocalIpv4() : null
  const allowedOrigins = new Set(
    [
      ...config.cors.origins,
      // Dynamic origins handed over by the desktop shell (Next.js port is OS-assigned).
      ...runtimeAllowedOrigins(),
      lanIp ? `http://${lanIp}:${process.env.ADMIN_APP_PORT ?? '3000'}` : '',
      // Development HTTPS front (`npm run dev:https` in the admin app): a secure context is
      // what lets LAN phones use the camera. Same host as above, TLS port.
      lanIp ? `https://${lanIp}:${process.env.DEV_HTTPS_PORT ?? '3443'}` : ''
    ].filter(Boolean)
  )

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.has(origin)) {
          callback(null, true)
        } else {
          callback(new Error('Not allowed by CORS'))
        }
      },
      credentials: true,
      methods: ['GET', 'POST']
    })
  )
  // NOTE: do NOT apply express.json() globally. The GraphQL file-upload
  // endpoint (`setImageProducts`) sends `multipart/form-data`, and letting the
  // JSON body-parser run first leaves `req.body` empty for those requests,
  // which makes Apollo throw:
  //   "POST body missing, invalid Content-Type, or JSON object has no keys."
  // JSON parsing is applied per-router/route where it is actually needed.
  // Parse cookies so the auth refresh/logout endpoints can read the HttpOnly
  // refresh-token cookie. Scoped-path cookie is only sent under /api/auth.
  app.use(cookieParser())
  // Liveness for the desktop shell (readiness, ownership of orphaned instances).
  app.get('/api/runtime/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const health = runtimeHealth()

    res.json(outdatedTenants().length > 0 ? { ...health, schema: 'failed' } : health)
  })
  // SQLite health for diagnostics: last WAL reading (frames waiting, stuck since).
  app.get('/api/runtime/sqlite', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.json({ wal: sqliteMaintenance?.wal() ?? null, saleTotals: saleMaintenance?.last() ?? null })
  })
  app.use('/api', express.json(), routes)
  // Web Push mini-hexagon. Mounted at the root because the frontend hook calls
  // the subscription endpoints directly on the API base (e.g. POST /subscription2).
  app.use(createPushNotificationsModule())
  app.use(morgan('dev'))
  // Root simple
  app.use(
    helmet({
      crossOriginEmbedderPolicy: false,
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ['\'self\'', 'https:', 'http:'],
          imgSrc: ['\'self\'', 'data:', 'apollo-server-landing-page.cdn.apollographql.com'],
          scriptSrc: ['\'self\'', 'https:', '\'unsafe-inline\''],
          styleSrc: ['\'self\'', 'https:', '\'unsafe-inline\''],
          frameSrc: ['\'self\'', 'sandbox.embed.apollographql.com']
        }
      }
    })
  )

  /**
   * GraphQL HTTP handler that delegates to ApolloServer.executeHTTPGraphQLRequest
   * and returns the appropriate content-type to the client.
   *
   * - Preserves headers returned by Apollo
   * - Sends HTML when the landing page is returned (prevents `Unexpected token '<'`)
   * - Sends JSON when response is JSON-like
   * - Falls back to text/plain for other payloads
   */
  // Conditional body parsing for /graphql:
  //  - multipart/form-data  -> graphqlUploadExpress consumes the stream and
  //    populates req.body with the GraphQL operation + Upload promises.
  //  - everything else       -> standard JSON body parser.
  // This lets both normal queries/mutations and file uploads share one endpoint.
  const graphqlJson = graphqlJsonParser()
  const graphqlUpload = graphqlUploadExpress({
    maxFileSize: 10 * 1024 * 1024, // 10 MB per file
    maxFiles: 8 // product gallery uploads up to 8 images per request
  })
  const graphqlBodyParser = (req: Request, res: Response, next: NextFunction) => {
    const contentType = req.headers['content-type'] ?? ''

    if (contentType.includes('multipart/form-data')) {
      return graphqlUpload(req, res, next)
    }

    return graphqlJson(req, res, next)
  }

  app.use(
    '/graphql',
    graphqlBodyParser,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const isMultipart = (req.headers['content-type'] ?? '').includes('multipart/form-data')
        const headers = new HeaderMap(
          Object.entries(req.headers).map(([k, v]) => {
            // After graphqlUploadExpress runs, the body is already parsed into a
            // plain object. Apollo v5 inspects Content-Type to decide how to read
            // the body, and would reject the original multipart type. Tell Apollo
            // the (already-parsed) body is JSON so it uses req.body as-is.
            if (isMultipart && k.toLowerCase() === 'content-type') {
              return [k, 'application/json']
            }

            return [k, Array.isArray(v) ? v.join(',') : (v ?? '')]
          })
        )
        // ensure search is built even if host missing
        const host = req.headers.host ?? `${config.server.HOST}:${config.server.port}`
        const search = new URL(req.url, `http://${host}`).search
        const response = await server.executeHTTPGraphQLRequest({
          httpGraphQLRequest: {
            method: req.method,
            headers,
            search,
            body: req.body
          },
          context: () =>
            context({
              req,
              res,
              pubsub
            })
        })

        // Copy headers returned by Apollo to the express response (best-effort)
        // Apollo HeaderMap may implement forEach or be a plain object
        if (typeof response.headers?.forEach === 'function') {
          response.headers.forEach((value: string, key: string) => {
            if (key.toLowerCase() === 'content-length') return
            res.setHeader(key, value)
          })
        } else if (response.headers && typeof response.headers === 'object') {
          Object.entries(response.headers).forEach(([k, v]) => {
            if (k.toLowerCase() === 'content-length') return
            res.setHeader(k, String(v))
          })
        }

        const raw = await bodyToString(response.body)
        // Determine content type from returned headers or content heuristics
        const ctCandidate = (() => {
          try {
            if (typeof response.headers?.get === 'function') {
              return response.headers.get('content-type') as string
            }
            if (response.headers && typeof response.headers === 'object') {
              // header keys may be lowercase or original-case
              return (response.headers['content-type'] ?? response.headers['Content-Type']) as
                | string
                | undefined
            }

            return undefined
          } catch {
            return undefined
          }
        })()
        const contentType = ctCandidate?.toLowerCase()

        // If server says JSON or content looks like JSON -> send JSON
        if (
          contentType?.includes('application/json') ||
          raw.trim().startsWith('{') ||
          raw.trim().startsWith('[')
        ) {
          try {
            const parsed = raw.length ? JSON.parse(raw) : {}

            return res.status(response.status || 200).json(parsed)
          } catch {
            // Couldn't parse as JSON: send raw text (safe)
            LogInfo('GraphQL: failed JSON.parse; sending raw text')
            res.type('text/plain')

            return res.status(response.status || 200).send(raw)
          }
        }

        // If it's HTML (landing page / sandbox), return as text/html
        if (contentType?.includes('text/html') || raw.trim().startsWith('<')) {
          res.type('text/html')

          return res.status(response.status || 200).send(raw)
        }

        // Default fallback: text/plain
        res.type('text/plain')

        return res.status(response.status || 200).send(raw)
      } catch (err) {
        LogInfo('Error forwarding GraphQL request: ' + (err as Error).message)

        return next(err)
      }
    }
  )

  // WebSocket para subscriptions
  const wsServer = new WebSocketServer({
    server: httpServer,
    path: config.server.graphqlPath
  })

  interface ConnectionParams {
    authorization?: string
    restaurant?: string
    deviceid?: string
  }

  interface ConnectionParams {
    authorization?: string
    restaurant?: string
    deviceid?: string
  }

  useServer(
    {
      schema: wsSchema,

      context: async (ctx) => {
        const params = ctx.connectionParams as ConnectionParams | undefined
        // The handshake carries the browser's cookies (same host): the device cookie identifies the
        // browser for device events (revocation) without trusting connection params.
        const cookieHeader = String((ctx.extra as { request?: { headers?: { cookie?: string } } } | undefined)?.request?.headers?.cookie ?? '')
        const deviceCookie = /(?:^|;\s*)pos_device=([^;]+)/.exec(cookieHeader)?.[1]

        return {
          pubsub,
          connectionParams: {
            authorization: params?.authorization,
            restaurant: params?.restaurant,
            deviceid: params?.deviceid
          },
          deviceSecretHash: deviceSecretHash(deviceCookie ? decodeURIComponent(deviceCookie) : null)
        }
      },

      onConnect: (ctx) => {
        const params = ctx.connectionParams as ConnectionParams | undefined

        console.info('[WebSocket] Cliente conectado', {
          authenticated: Boolean(params?.authorization),
          hasRestaurant: Boolean(params?.restaurant)
        })
      },

      onDisconnect: (_ctx, code, reason) => {
        console.info('[WebSocket] Cliente desconectado', {
          code,
          reason
        })
      },

      onError: (_ctx, message, errors) => {
        console.error('[WebSocket] Error de suscripción', {
          // @ts-ignore
          operationName: message.payload.operationName,
          errors: errors.map((error) => ({
            message: error.message,
            code: error.extensions?.code
          }))
        })
      },

      onOperation(_ctx, message, _args, result) {
        LogInfo(`[WebSocket] Subscription: ${message.payload.operationName ?? 'anonymous'}`)

        return result
      }
    },
    wsServer
  )

  const requestedPort = listenPort(config.server.port)
  const host = bindHost()
  // Bind first, then report the effective port. A busy port is a startup
  // failure: the launcher owns the fallback policy (PORT=0 retries internally
  // only when [::1]:<port> belongs to another program).
  const { port: PORT, guard } = await listenWithLoopbackGuard(httpServer, requestedPort, host)

  listeners.push(httpServer)
  if (guard) listeners.push(guard)
  httpServer.on('error', (error) => console.error('❌ HTTP server error:', error.message))

  // Re-publishes inventory events left pending by a crash or a failed publish.
  startInventoryOutboxSweeper()
  if (sqlite) {
    // ADR-P9: schema size and connection cost, measured at every start; crossing a threshold is only reported.
    void diagnoseSqliteSchema(sqlite.database)
      .then(result => LogInfo(`SQLite schema: ${result.tables} tables, ${result.indexes} indexes, ${result.tenants} tenants, ${result.partitionTables} partitions, ${result.schemaBytes} bytes, open ${result.openMs} ms${result.warnings.length ? ` — ${result.warnings.join('; ')}` : ''}`))
      .catch(error => LogInfo(`SQLite schema diagnostics failed: ${(error as Error).message}`))
    sqliteMaintenance = startSqliteMaintenance(connect(), { onError: message => LogInfo(message), onWarning: message => LogWarning(message) })
    stopSqliteMaintenance = sqliteMaintenance.stop
    stopSqliteBackups = startBackupSchedule(sqlite.database, sqlite.backups, {
      onCheck: async () => { await backups?.check() },
      onResult: backupLog
    })
  }
  stopRewardsReconciliation = startRewardsReconciliation()
  stopRewardsSync = startRewardsSync()
  // Product imports: resumes confirmed jobs left QUEUED or PROCESSING and processes new ones, one per store.
  stopProductImports = startProductImportProcessor()
  // Supplier imports: same durable queue, one job at a time per store.
  stopSupplierImports = startSupplierImportProcessor()
  // Order notices left pending by the previous run, then each one at its own time.
  stopOrderNotifications = startOrderNotifications(pubsub)
  // Electronic invoicing: issues and transmits what earlier runs left pending. Idle until a store enables it.
  stopFiscal = startFiscal()
  // Verified QR charges: resumes the ones a crash or a closed window left open.
  stopWallet = startWallet(pubsub)
  stopRewardsAchievements = startRewardsAchievements()
  stopRewardsCampaigns = startRewardsCampaigns()
  // Sale aggregates (rollup refresh, counter reconciliation): background only, never on a sale or a read.
  if (sqlite) saleMaintenance = startSaleMaintenance()
  void printManagerReady.then((printManager) => {
    announceReady({
      service: 'backend',
      pid: process.pid,
      host: host ?? '0.0.0.0',
      port: PORT,
      graphqlPath: config.server.graphqlPath,
      printManagerPort: printManager?.port ?? null
    })
  })
  {
    LogInfo(config.WEBSOCKET_ENDPOINT)
    console.log(
      `🚀 Query/Mutation at http://${config.server.HOST}:${PORT}${config.server.graphqlPath}`
    )
    console.log(
      `🔌 Subscriptions at ws://${config.server.HOST}:${PORT}${config.server.graphqlPath}`
    )
    console.log(
      `🛠 Sandbox: http://${config.server.HOST}:${PORT}${config.server.graphqlPath} (solo en desarrollo)`
    )

    // 👉 Leer si ya se abrió la URL
    const alreadyOpened = fs.existsSync(FLAG_PATH)

    if (isOrchestrated()) {
      // Desktop shell: never open a browser from the bundled backend.
    } else if (!alreadyOpened) {
      // Marcar como abierto
      fs.writeFileSync(FLAG_PATH, true.toString(), 'utf8')
      console.log('🌐 Abriendo sandbox Apollo por primera vez...')

      void import('node:child_process').then(({ exec }) => {
        exec(`start ${config.GRAPHQL_ENDPOINT}`, { env: childEnv() })
      })
    } else {
      console.log('ℹ️ Sandbox ya fue abierto previamente. No se abre otra vez.')
    }
  }
})().catch((error) => {
  // Bootstrap failed (DB, migrations, port): exit so the desktop shell or the
  // process manager can report it, instead of a half-started server.
  console.error('❌ No se pudo iniciar el servidor:', error)
  cleanup()
  process.exit(1)
})
