import { PartitionCatalog, PartitionRouter, PartitionRegistry, PartitionLifecycle, PartitionHealthCheck } from '@shared/infrastructure/persistence/partitioning'
import { saleHistoryGroup } from '@modules/status_order/infrastructure/persistence/sale-history.partitions'

/**
 * Composition root of partitioning: the groups each module declares, and the services built on them.
 * One instance per process; the registry state lives in each tenant's database.
 */
export const partitionCatalog = new PartitionCatalog([saleHistoryGroup])
export const partitionRegistry = new PartitionRegistry()
export const partitionRouter = new PartitionRouter(partitionCatalog, partitionRegistry)
export const partitionLifecycle = new PartitionLifecycle(partitionCatalog, partitionRouter, partitionRegistry)
export const partitionHealth = new PartitionHealthCheck(partitionCatalog, partitionRegistry)
