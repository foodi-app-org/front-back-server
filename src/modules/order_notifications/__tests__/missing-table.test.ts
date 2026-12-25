import { isMissingTable } from '../infrastructure/missing-table'

it.each([
  ['SQLITE_ERROR: no such table: tenant_x.order_notifications', true], ['relation "tenant_x.order_notifications" does not exist', true], ['schema "tenant_x" does not exist', true],
  ['column "optedOut" does not exist', false], ['column "optedOut" of relation "order_notification_optouts" does not exist', false], ['SQLITE_ERROR: no such column: optedOut', false]
])('%s → %s', (message, missing) => { expect(isMissingTable(new Error(message))).toBe(missing) })
