import { bogotaDate } from '@modules/third_parties/domain/third-party'

import { supplierIdOf } from '../../application/supplier-import.processor'
import { SupplierImportService } from '../../application/supplier-import.service'
import { enqueueSupplierImport } from '../../infrastructure/processing/supplier-import-runner'
import { SequelizeSupplierDirectory } from '../../infrastructure/repositories/sequelize-supplier-directory'
import { SequelizeSupplierImportRepository } from '../../infrastructure/repositories/sequelize-supplier-import.repository'

/** Casos de uso de la importación de proveedores del comercio de la sesión. */
export const supplierImports = (storeId: string): SupplierImportService => new SupplierImportService(
  new SequelizeSupplierImportRepository(storeId), new SequelizeSupplierDirectory(storeId), { enqueue: jobId => { enqueueSupplierImport(storeId, jobId) } }, () => bogotaDate(), supplierIdOf
)
