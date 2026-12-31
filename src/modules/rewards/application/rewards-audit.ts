import type { TransactionPort } from '../../cash_management/domain/repositories/cash.repository'
import { eligibilityState } from '../domain/eligibility'
import { type ProgramDefinition,projectProgramLevel } from '../domain/program'
import { readRewardsStanding, readRewardsXpBalance } from './progress'

/**
 * Read-only reconciliation of Rewards projections against their own invariants and the store's
 * facts. It never reads or writes financial records beyond the facts Rewards already consumes,
 * and never corrects anything: corrections are re-evaluations of the projection (the idempotent
 * achievements runner), triggered by the caller after reviewing this report.
 */
export type RewardsAuditFinding = {
  code:
    | 'XP_NEGATIVE' | 'XP_WITHOUT_MEDAL' | 'MEDAL_WITHOUT_XP' | 'LEVEL_DRIFT'
    | 'MEDAL_UNBACKED' | 'BENEFIT_RESTRICTED' | 'LEGACY_BENEFIT_UNBACKED' | 'GRANDFATHERED_WITHOUT_EVIDENCE'
    | 'CAMPAIGN_OUTSTANDING' | 'COINS_NEGATIVE' | 'MERCHANT_AUTHORED_XP'
  severity: 'info' | 'warning' | 'critical'
  ref: string
  detail: string
}

export type RewardsAuditInput = {
  store: string
  program: ProgramDefinition
  now: Date
  /** Whether the store had commercial usage other than its owner (the grandfathering criterion). */
  hasUsage: boolean
  /** The wallet only exists in the central authority. */
  wallet: boolean
  /** Platform operator check; challenge versions published by anyone else granted self-defined XP. */
  isOperator?: (actorId: string) => boolean
}

type Row = Record<string, unknown>

export async function auditRewards(tx: TransactionPort, input: RewardsAuditInput): Promise<RewardsAuditFinding[]> {
  const { store, program, now } = input
  const findings: RewardsAuditFinding[] = []
  const q = <T = Row>(sql: string, params: Row = {}) => tx.query<T>(sql, { store, ...params })
  const xp = BigInt(await readRewardsXpBalance(tx, store))

  if (xp < 0n) findings.push({ code: 'XP_NEGATIVE', severity: 'critical', ref: 'xp', detail: `Saldo de XP ${xp}` })

  const achievements = await q<{ code: string; status: string; xp: number; unbackedSince: string | null }>(
    `SELECT "code","status","xp","unbackedSince" FROM ${tx.table('rewards_achievements')} WHERE "idStore"=:store`)
  const ledger = new Map((await q<{ ref: string; total: number }>(
    `SELECT "challengeId" AS "ref", SUM("delta") AS "total" FROM ${tx.table('rewards_xp_ledger')}
     WHERE "idStore"=:store AND "challengeId" LIKE 'ach:%' GROUP BY "challengeId"`)).map(r => [r.ref, Number(r.total)]))

  for (const a of achievements) {
    const total = ledger.get(`ach:${a.code}`.slice(0, 36)) ?? 0

    if (a.status === 'EARNED' && Number(a.xp) > 0 && total !== Number(a.xp)) {
      findings.push({ code: 'MEDAL_WITHOUT_XP', severity: 'warning', ref: a.code, detail: `XP esperado ${a.xp}, registrado ${total}` })
    }
    if (a.status !== 'EARNED' && total !== 0) findings.push({ code: 'XP_WITHOUT_MEDAL', severity: 'critical', ref: a.code, detail: `XP neto ${total} sin medalla vigente` })
    if (a.status === 'EARNED' && a.unbackedSince) findings.push({ code: 'MEDAL_UNBACKED', severity: 'info', ref: a.code, detail: `Histórica sin respaldo desde ${a.unbackedSince}` })
  }

  const [profile] = await q<{ currentLevel: string }>(`SELECT "currentLevel" FROM ${tx.table('rewards_profiles')} WHERE "idStore"=:store`)
  const standing = await readRewardsStanding(tx, store)
  const projected = projectProgramLevel(program.levels, standing.xp, standing.backed).current.code

  if (profile && profile.currentLevel !== projected) {
    findings.push({ code: 'LEVEL_DRIFT', severity: 'warning', ref: 'level', detail: `Guardado ${profile.currentLevel}, calculado ${projected}` })
  }

  const unbacked = new Set(achievements.filter(a => a.status === 'EARNED' && a.unbackedSince).map(a => a.code))
  const entitlements = await q<{ featureKey: string; status: string; source: string; sourceRef: string; policyVersion: number | null; vestedAt: string | null; backedSince: string | null; unbackedSince: string | null }>(
    `SELECT "featureKey","status","source","sourceRef","policyVersion","vestedAt","backedSince","unbackedSince" FROM ${tx.table('rewards_entitlements')} WHERE "idStore"=:store`)

  for (const e of entitlements) {
    if (e.status !== 'ACTIVE') continue
    const state = eligibilityState({ vestedAt: e.vestedAt, backedSince: e.backedSince, unbackedSince: e.unbackedSince }, now)

    if (state === 'RESTRICTED') findings.push({ code: 'BENEFIT_RESTRICTED', severity: 'info', ref: e.featureKey, detail: `Sin respaldo desde ${e.unbackedSince}` })
    if (e.source === 'ACHIEVEMENT' && Number(e.policyVersion ?? 0) === 0 && unbacked.has(e.sourceRef)) {
      findings.push({ code: 'LEGACY_BENEFIT_UNBACKED', severity: 'warning', ref: e.featureKey, detail: `Otorgado antes de la política de elegibilidad; su medalla ${e.sourceRef} ya no tiene respaldo. Requiere decisión comercial.` })
    }
    if (e.source === 'GRANDFATHERED' && !input.hasUsage) {
      findings.push({ code: 'GRANDFATHERED_WITHOUT_EVIDENCE', severity: 'warning', ref: e.featureKey, detail: 'Concedido como comercio existente sin ventas, empleados (distintos del dueño) ni WhatsApp. Requiere decisión comercial.' })
    }
  }

  if (input.isOperator) {
    const versions = await q<{ challengeId: string; version: number; xp: number; publishedBy: string }>(
      `SELECT "challengeId","version","xp","publishedBy" FROM ${tx.table('rewards_challenge_versions')} WHERE "idStore"=:store AND "xp">0`)

    for (const v of versions.filter(v => !input.isOperator?.(v.publishedBy))) {
      findings.push({ code: 'MERCHANT_AUTHORED_XP', severity: 'warning', ref: `${v.challengeId}:v${v.version}`, detail: `Reto con ${v.xp} XP publicado por ${v.publishedBy} (no operador). Desde 2026-12-05 solo la plataforma publica retos. Requiere decisión comercial; no se revierte solo.` })
    }
  }

  if (input.wallet) {
    const [coins] = await q<{ balance: number | null }>(`SELECT SUM("delta") AS "balance" FROM ${tx.table('rewards_coin_ledger')} WHERE "idStore"=:store`)

    if (Number(coins?.balance ?? 0) < 0) findings.push({ code: 'COINS_NEGATIVE', severity: 'critical', ref: 'coins', detail: `Saldo ${coins?.balance}` })
    const outstanding = await q<{ campaignId: string; factKey: string; outstandingCoins: number }>(
      `SELECT "campaignId","factKey","outstandingCoins" FROM ${tx.table('rewards_campaign_grants')} WHERE "idStore"=:store AND "outstandingCoins">0`)

    for (const g of outstanding) {
      findings.push({ code: 'CAMPAIGN_OUTSTANDING', severity: 'info', ref: `${g.campaignId}:${g.factKey}`, detail: `${g.outstandingCoins} monedas por compensar de créditos futuros` })
    }
  }

  return findings
}
