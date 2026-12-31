import type { PermissionMap } from '@shared/infrastructure/authorization/permission-catalog'

import {
  canAccessReport,
  getCatalogGroupedByCategory,
  REPORT_DEFINITIONS
} from '../domain/catalog/report-catalog'
import {
  ReportCatalogCategory,
  ReportDefinition
} from '../domain/types'

/**
 * Serves the backend-owned report catalog. The frontend builds its UI from this
 * data, so new reports can be added in the catalog without frontend changes.
 */
export class ReportCatalogService {
  /**
   * Returns the full flat catalog.
   *
   * @returns All report definitions.
   */
  getAll(): ReportDefinition[] {
    return REPORT_DEFINITIONS
  }

  /**
   * Returns the catalog grouped by category for grouped rendering, limited to
   * the reports whose data permission the member holds (see `reportGrants`).
   *
   * @param permissions - Effective permissions of the member (null = none).
   * @returns Categories with their reports; empty categories are omitted.
   */
  getGrouped(permissions: PermissionMap | null | undefined): ReportCatalogCategory[] {
    return getCatalogGroupedByCategory()
      .map(group => ({ ...group, reports: group.reports.filter(def => canAccessReport(permissions, def.id)) }))
      .filter(group => group.reports.length > 0)
  }
}
