import { isTenantSchemaOutdated } from '@shared/infrastructure/db/sequelize/migrations/tenant-runner'
import { listStoreIds } from '@shared/infrastructure/db/sequelize/store-ids'

import { auditRewards, type RewardsAuditFinding } from '../../application/rewards-audit'
import { isCentralRewardsAvailable, isRewardPlatformOperator } from '../central-wallet.factory'
import { hasFeatureUsage } from '../lifetime-metrics.reader'
import { createRewardsAchievementsRunner, createRewardsProgramService } from '../program.factory'

/** Findings that a re-evaluation of the projection fixes (never a financial record). */
const PROJECTION_FIXABLE = new Set<RewardsAuditFinding['code']>(['LEVEL_DRIFT', 'MEDAL_WITHOUT_XP'])

/**
 * `npm run rewards:audit [-- --store <id>] [--apply]`
 * Default is a dry run: it prints one JSON line per store with its findings and changes nothing.
 * `--apply` only re-runs the idempotent achievements evaluation for stores with projection drift.
 * Benefits flagged for a business decision (legacy or grandfathered without evidence) are reported,
 * never revoked here.
 */
export async function runRewardsAudit(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const apply = argv.includes('--apply')
  const only = argv.includes('--store') ? argv[argv.indexOf('--store') + 1] : null
  const stores = only ? [only] : await listStoreIds()
  let critical = 0

  for (const store of stores) {
    if (isTenantSchemaOutdated(store)) { console.log(JSON.stringify({ store, skipped: 'TENANT_SCHEMA_OUTDATED' })); continue }
    const service = createRewardsProgramService(store)
    const findings = await service.read(async tx => {
      const program = await service.latestProgram(tx)

      if (!program) return null

      return auditRewards(tx, { store, program: program.definition, now: new Date(), hasUsage: await hasFeatureUsage(tx, store), wallet: isCentralRewardsAvailable(), isOperator: isRewardPlatformOperator })
    })

    if (!findings) { console.log(JSON.stringify({ store, skipped: 'NO_PROGRAM' })); continue }
    critical += findings.filter(f => f.severity === 'critical').length
    const fix = apply && findings.some(f => PROJECTION_FIXABLE.has(f.code))

    if (fix) await createRewardsAchievementsRunner(store).run(true)
    console.log(JSON.stringify({ store, mode: apply ? 'apply' : 'dry-run', reevaluated: fix, findings }))
  }

  return critical > 0 ? 2 : 0
}

if (require.main === module) {
  runRewardsAudit().then(code => process.exit(code)).catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1) })
}
