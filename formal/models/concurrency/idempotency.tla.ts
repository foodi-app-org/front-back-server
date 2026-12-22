/**
 * Clave de idempotencia con huella del contenido: dos peticiones concurrentes, caídas y reintentos.
 *
 * Transcrito: el patrón común de los documentos de compras (`receive`, `pay`, `returnGoods`, `openValuation`,
 * `registerSupplierCreditNote`): dentro de la transacción se busca la clave; si existe se compara `requestHash`
 * (igual = repetición, distinto = `PURCHASE_IDEMPOTENCY_CONFLICT`); si no existe se ejecuta el efecto y se inserta el
 * documento con la clave, protegida por un índice único. En PostgreSQL dos transacciones pueden pasar la búsqueda a
 * la vez: la segunda inserción viola el índice y su transacción revierte completa.
 * `begin` = búsqueda de la clave; `commit` = efecto + inserción + commit; `crash` = el proceso muere antes del commit.
 *
 * Cotas: una clave, dos clientes (el segundo puede enviar el mismo contenido u otro), hasta dos caídas.
 * Fuera del modelo: caducidad de claves, efectos fuera de la base de datos (impresión, notificaciones).
 */
type Client = 'c1' | 'c2'
type Content = 'A' | 'B'
type Step = 'IDLE' | 'CHECKED' | 'REPLAYED' | 'APPLIED' | 'CONFLICT'
const MAX_CRASHES = 2

/** Contenido guardado con la clave. */
let stored: 'NONE' | Content = 'NONE'
/** Veces que el efecto de negocio quedó confirmado (dinero, stock, asiento). */
let effects = 0
let step1: Step = 'IDLE'
let step2: Step = 'IDLE'
/** Contenido que envía el segundo cliente con la misma clave; el modelo explora ambos. */
let content2: Content
let crashes = 0

const contentOf = (client: Client): Content => client === 'c1' ? 'A' : content2
const stepOf = (client: Client): Step => client === 'c1' ? step1 : step2
const setStep = (client: Client, step: Step): void => { if (client === 'c1') step1 = step; else step2 = step }

/**
 * Búsqueda de la clave al iniciar (o reintentar) la petición.
 * @fair
 */
export function begin (client: Client) {
  if (stepOf(client) !== 'IDLE') return
  if (stored === 'NONE') setStep(client, 'CHECKED')
  else setStep(client, stored === contentOf(client) ? 'REPLAYED' : 'CONFLICT')
}

/**
 * Efecto + inserción + commit. Si otra transacción ya insertó la clave, el índice único revierte todo y el cliente reintenta.
 * @fair
 */
export function commit (client: Client) {
  if (stepOf(client) !== 'CHECKED') return
  if (stored !== 'NONE') { setStep(client, 'IDLE'); return }
  stored = contentOf(client)
  effects += 1
  setStep(client, 'APPLIED')
}

/** El proceso muere con la transacción abierta: nada queda confirmado y el cliente reintenta. */
export function crash (client: Client) {
  if (stepOf(client) !== 'CHECKED' || crashes >= MAX_CRASHES) return
  crashes += 1
  setStep(client, 'IDLE')
}

/** El efecto se aplica como mucho una vez por clave. */
export const effectAppliedAtMostOnce = () => effects <= 1
/** Solo un cliente figura como autor del efecto y solo si el efecto existe. */
export const singleAuthor = () => (step1 === 'APPLIED' ? 1 : 0) + (step2 === 'APPLIED' ? 1 : 0) === effects
/** Una repetición o un conflicto solo se responden contra un documento ya guardado. */
export const answersComeFromStoredDocument = () =>
  (step1 !== 'REPLAYED' || stored === 'A') && (step2 !== 'REPLAYED' || stored === content2) && (step2 !== 'CONFLICT' || (stored !== 'NONE' && stored !== content2)) && (step1 !== 'CONFLICT' || stored === 'B')
/** Mismo contenido nunca termina en conflicto. */
export const sameContentNeverConflicts = () => content2 !== 'A' || (step1 !== 'CONFLICT' && step2 !== 'CONFLICT')

const settled = (step: Step): boolean => step === 'REPLAYED' || step === 'APPLIED' || step === 'CONFLICT'
/**
 * Con reintentos, toda petición termina respondida y el efecto queda aplicado exactamente una vez.
 * @eventually
 */
export const everyRequestIsAnswered = () => settled(step1) && settled(step2) && effects === 1
