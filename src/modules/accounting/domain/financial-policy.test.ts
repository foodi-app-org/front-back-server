import { assertValidConfigurationValue } from '@modules/app_configurations/domain/configuration-schema'
import { ConfigurationScope } from '@modules/app_configurations/domain/entities/app-configuration.entity'

import { assertFinancialPolicyProposal } from './financial-policy'
const proposal = () => ({ version: 1, status: 'DRAFT', accountingGroup: null, businessType: null, evidence: '', inventoryAccounts: [{ nature: 'RAW_MATERIAL', accountId: null }, { nature: 'MERCHANDISE', accountId: null }], withholdingRules: [] })

it.each(['1', '2', '3', null])('admite grupo %s sin aprobarlo automáticamente', accountingGroup => {
  expect(() => assertFinancialPolicyProposal({ ...proposal(), accountingGroup })).not.toThrow()
})
it('no admite política global, de usuario ni autoaprobación', () => {
  for (const scope of [ConfigurationScope.APP, ConfigurationScope.USER]) expect(() => assertValidConfigurationValue({ scope, componentName: 'FinancialPolicies', key: 'proposal', value: proposal() })).toThrow()
  expect(() => assertFinancialPolicyProposal({ ...proposal(), status: 'APPROVED' })).toThrow()
})
it('separa las retenciones por familia, dirección, territorio y vigencia', () => {
  const rule = { kind: 'ICA', direction: 'APPLIED', responsibility: 'AGENT', establishmentId: 'local-1', municipalityCode: '11001', activityCode: '5611', rate: '', validFrom: '', validTo: '', source: '' }

  expect(() => assertFinancialPolicyProposal({ ...proposal(), withholdingRules: [rule, { ...rule, kind: 'VAT', direction: 'RECEIVED', responsibility: 'PENDING' }] })).not.toThrow()
  expect(() => assertFinancialPolicyProposal({ ...proposal(), withholdingRules: [{ ...rule, municipalityCode: '' }] })).toThrow()
  expect(() => assertFinancialPolicyProposal({ ...proposal(), withholdingRules: [{ ...rule, rate: '-1' }] })).toThrow()
})
