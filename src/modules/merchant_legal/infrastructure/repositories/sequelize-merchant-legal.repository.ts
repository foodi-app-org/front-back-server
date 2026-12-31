import { Op } from 'sequelize'
import { MigrationFolder } from '@shared/infrastructure/db/sequelize/migrations/umzug.config'

import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'
import { EconomicActivity } from '../../domain/entities/economic-activity.entity'
import {
 StoreFiscalChangeResult, StoreFiscalSnapshot, StoreLegalProfile, StoreLegalProfileView, StoreTaxProfileVersion
} from '../../domain/entities/store-legal-profile.entity'
import { LegalProfileError, TAX_PROFILE_CHANGED_MESSAGE } from '../../domain/errors/legal-profile.error'
import {
  EconomicActivityRepository,
  StoreLegalProfileRepository
} from '../../domain/repositories/merchant-legal.repository'
import { fiscalResponsibilityErrors, fiscalVersionStatus } from '../../domain/rules/legal-profile.rules'
import { StateEconomicActivityEnum } from '../db/sequelize/models/sequelize-economic-activity.model'

export class SequelizeEconomicActivityRepository implements EconomicActivityRepository {
  constructor(private readonly tenant: string = MigrationFolder.Public) { }

  async getAllActive(search?: string | null): Promise<EconomicActivity[]> {
    const term = String(search ?? '').trim()
    // Postgres LIKE is case-sensitive; SQLite LIKE already is not.
    const like = models.EconomicActivity.sequelize?.getDialect() === 'postgres' ? Op.iLike : Op.like
    const where = term
      ? {
        eaState: StateEconomicActivityEnum.ACTIVE,
        [Op.or]: [
          { eaCode: { [like]: `${term}%` } },
          { eaName: { [like]: `%${term}%` } }
        ]
      }
      : { eaState: StateEconomicActivityEnum.ACTIVE }
    const data = await models.EconomicActivity.schema(this.tenant).findAll({
      where,
      order: [['eaCode', 'ASC']],
      raw: true
    })

    return data as unknown as EconomicActivity[]
  }

  async findActiveByCodes(codes: string[]): Promise<EconomicActivity[]> {
    if (!codes.length) return []
    const data = await models.EconomicActivity.schema(this.tenant).findAll({
      where: { eaState: StateEconomicActivityEnum.ACTIVE, eaCode: { [Op.in]: codes } },
      raw: true
    })

    return data as unknown as EconomicActivity[]
  }
}

const parseFiscalSnapshot = (value: unknown): StoreFiscalSnapshot | null => {
  const parsed = typeof value === 'string' ? JSON.parse(value) as unknown : value

  return parsed && typeof parsed === 'object' ? parsed as StoreFiscalSnapshot : null
}
const sameFiscal = (row: StoreLegalProfile, snapshot: StoreFiscalSnapshot): boolean =>
  row.taxRegime === snapshot.taxRegime && (row.isFranchise === true) === (snapshot.isFranchise === true) &&
  (row.tradeName ?? null) === (snapshot.tradeName ?? null) && (row.incResponsible ?? null) === (snapshot.incResponsible ?? null) &&
  (row.vatResponsible ?? null) === (snapshot.vatResponsible ?? null) &&
  (row.exemptProducer ?? null) === (snapshot.exemptProducer ?? null)

export class SequelizeStoreLegalProfileRepository implements StoreLegalProfileRepository {
  constructor(private readonly tenant: string = MigrationFolder.Public) { }

  async save(
    profile: Omit<StoreLegalProfile, 'slpId' | 'createdAt' | 'updatedAt'>,
    activities: Array<{ eaId: string, isPrimary: boolean }>
  ): Promise<StoreLegalProfile> {
    const Profile = models.StoreLegalProfile.schema(this.tenant)
    const Activity = models.StoreEconomicActivity.schema(this.tenant)
    const db = models.StoreLegalProfile.sequelize

    if (!db) throw new Error('Database connection not initialized')

    return db.transaction(async transaction => {
      const existing = await Profile.findOne({ where: { idStore: profile.idStore }, transaction })
      const saved = existing
        ? await existing.update({ ...profile, updatedAt: new Date() }, { transaction })
        : await Profile.create(profile, { transaction })

      await Activity.destroy({ where: { idStore: profile.idStore }, transaction })
      await Activity.bulkCreate(
        activities.map(a => ({ idStore: profile.idStore, eaId: a.eaId, isPrimary: a.isPrimary })),
        { transaction }
      )

      return saved.get({ plain: true }) as StoreLegalProfile
    })
  }

  /**
   * Reglas (R4.04, H4/H5):
   * - La versión vigente en `now` es la de mayor `effectiveFrom <= now` no reemplazada (desempate: la
   *   creada después), igual que `readLegal` en `taxes/infrastructure/load-tax-profile.ts`.
   * - `store_legal_profiles` se materializa perezosamente: si una programada ya entró en vigencia, se
   *   copia a la fila aquí, bajo el lock, antes de registrar el cambio nuevo.
   * - `previousSnapshot` es el perfil vigente en `now` (no la fila, que puede estar atrasada).
   * - Un cambio inmediato reemplaza (`supersededAt`/`supersededBy`) las programadas pendientes: si no,
   *   el día de su vigencia revertirían la corrección en silencio. Un programado no reemplaza a otro.
   */
  async applyFiscalChange(
    idStore: string,
    snapshot: StoreFiscalSnapshot,
    meta: { effectiveFrom: Date, actorId: string, reason: string },
    now: Date,
    expectedVersionId?: string | null
  ): Promise<StoreFiscalChangeResult> {
    const Profile = models.StoreLegalProfile.schema(this.tenant)
    const Version = models.StoreTaxProfileVersion.schema(this.tenant)
    const db = models.StoreLegalProfile.sequelize

    if (!db) throw new Error('Database connection not initialized')

    return db.transaction(async transaction => {
      // Bloqueo de fila: dos cambios simultáneos no leen el mismo `previousSnapshot`.
      const existing = await Profile.findOne({ where: { idStore }, transaction, lock: transaction.LOCK.UPDATE })

      if (!existing) throw new LegalProfileError('El comercio no tiene perfil legal registrado')
      const current = existing.get({ plain: true }) as StoreLegalProfile
      // C2: se valida con el tipo de persona leído bajo el bloqueo; nada se escribe si la regla falla.
      const responsibilityErrors = fiscalResponsibilityErrors(current.personType, snapshot)

      if (responsibilityErrors.length) throw new LegalProfileError(responsibilityErrors.join('. '))
      const effective = await Version.findOne({
        where: { idStore, effectiveFrom: { [Op.lte]: now }, supersededAt: null },
        order: [['effectiveFrom', 'DESC'], ['createdAt', 'DESC']],
        transaction
      })

      // Concurrencia optimista: el formulario partió de otra versión (otra sesión cambió el perfil). Se compara bajo
      // el bloqueo de la fila del perfil, así dos guardados basados en la misma versión no pasan los dos.
      if (expectedVersionId !== undefined && (effective ? effective.get('stpvId') as string : null) !== expectedVersionId) {
        throw new LegalProfileError(TAX_PROFILE_CHANGED_MESSAGE)
      }
      const effectiveSnapshot = effective ? parseFiscalSnapshot(effective.get('snapshot')) : null
      const previousSnapshot: StoreFiscalSnapshot = effectiveSnapshot ?? {
        taxRegime: current.taxRegime,
        isFranchise: current.isFranchise === true,
        tradeName: current.tradeName ?? null,
        incResponsible: current.incResponsible ?? null,
        vatResponsible: current.vatResponsible ?? null,
        exemptProducer: current.exemptProducer ?? null
      }
      const immediate = meta.effectiveFrom.getTime() <= now.getTime()

      if (!immediate && effectiveSnapshot && !sameFiscal(current, effectiveSnapshot)) {
        await existing.update({ ...effectiveSnapshot, updatedAt: now }, { transaction })
      }
      const version = await Version.create({ idStore, ...meta, snapshot, previousSnapshot }, { transaction })
      let supersededCount = 0

      if (immediate) {
        await existing.update({ ...snapshot, updatedAt: now }, { transaction })
        const stpvId = version.get('stpvId') as string

        ;[supersededCount] = await Version.update(
          { supersededAt: now, supersededBy: stpvId },
          { where: { idStore, effectiveFrom: { [Op.gt]: now }, supersededAt: null, stpvId: { [Op.ne]: stpvId } }, transaction }
        )
      }

      return { version: version.get({ plain: true }) as StoreTaxProfileVersion, supersededCount }
    })
  }

  async findFiscalView(idStore: string, now: Date, limit: number): Promise<StoreLegalProfileView | null> {
    const Profile = models.StoreLegalProfile.schema(this.tenant)
    const Version = models.StoreTaxProfileVersion.schema(this.tenant)
    const row = await Profile.findOne({ where: { idStore } })

    if (!row) return null
    const profile = row.get({ plain: true }) as StoreLegalProfile
    // Misma regla que loadTaxProfile: rige la versión no reemplazada con mayor `effectiveFrom <= now`.
    const effective = await Version.findOne({
      where: { idStore, effectiveFrom: { [Op.lte]: now }, supersededAt: null },
      order: [['effectiveFrom', 'DESC'], ['createdAt', 'DESC']]
    })
    const currentId = effective ? effective.get('stpvId') as string : null
    const snapshot = effective ? parseFiscalSnapshot(effective.get('snapshot')) : null
    const rows = await Version.findAll({ where: { idStore }, order: [['createdAt', 'DESC'], ['effectiveFrom', 'DESC']], limit })

    return {
      personType: profile.personType,
      documentType: profile.documentType,
      businessName: profile.businessName,
      current: {
        taxRegime: snapshot?.taxRegime ?? profile.taxRegime,
        isFranchise: (snapshot ? snapshot.isFranchise : profile.isFranchise) === true,
        tradeName: (snapshot ? snapshot.tradeName : profile.tradeName) ?? null,
        incResponsible: (snapshot ? snapshot.incResponsible : profile.incResponsible) ?? null,
        vatResponsible: (snapshot ? snapshot.vatResponsible : profile.vatResponsible) ?? null,
        exemptProducer: (snapshot ? snapshot.exemptProducer : profile.exemptProducer) ?? null
      },
      currentVersionId: currentId,
      versions: rows.map(item => {
        const version = item.get({ plain: true }) as StoreTaxProfileVersion

        return {
          ...version,
          snapshot: parseFiscalSnapshot(version.snapshot) ?? version.snapshot,
          previousSnapshot: parseFiscalSnapshot(version.previousSnapshot),
          status: fiscalVersionStatus(version, now, currentId)
        }
      })
    }
  }

  async cancelScheduledVersion(idStore: string, stpvId: string, now: Date): Promise<StoreTaxProfileVersion> {
    const Profile = models.StoreLegalProfile.schema(this.tenant)
    const Version = models.StoreTaxProfileVersion.schema(this.tenant)
    const db = models.StoreLegalProfile.sequelize

    if (!db) throw new Error('Database connection not initialized')

    return db.transaction(async transaction => {
      // Mismo lock que applyFiscalChange: no se cancela mientras otro cambio lee las pendientes.
      await Profile.findOne({ where: { idStore }, transaction, lock: transaction.LOCK.UPDATE })
      const pending = await Version.findOne({
        where: { stpvId, idStore, effectiveFrom: { [Op.gt]: now }, supersededAt: null },
        transaction
      })

      if (!pending) throw new LegalProfileError('No existe un cambio programado pendiente con ese identificador')
      await pending.update({ supersededAt: now, supersededBy: null }, { transaction })

      return pending.get({ plain: true }) as StoreTaxProfileVersion
    })
  }
}
