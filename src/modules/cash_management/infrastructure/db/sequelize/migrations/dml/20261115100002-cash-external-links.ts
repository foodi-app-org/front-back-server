import type { QueryInterface } from 'sequelize'

import { cashDialect,schemaPort } from '../cash-migration-port'
import { repairCashSchema } from '../cash-schema-health'
export async function up(q:QueryInterface,schema:string){
  if(schema==='public')return
  const db=q.sequelize,d=cashDialect(db)

  await db.transaction(async tx=>{await repairCashSchema(schemaPort(db,tx),d,schema)})
}
export async function down(){throw Error('Forward-only financial migration; no deletions')}
