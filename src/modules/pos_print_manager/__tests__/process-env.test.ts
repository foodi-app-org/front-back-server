/** @jest-environment node */
import { run } from '../infrastructure/process'

it('print processes never receive the fiscal master key', async () => {
  const saved = process.env.POS_FISCAL_MASTER_KEY

  process.env.POS_FISCAL_MASTER_KEY = 'secret'
  try {
    expect(await run(process.execPath, ['-e', 'process.stdout.write(String(process.env.POS_FISCAL_MASTER_KEY) + process.env.LC_ALL)'])).toBe('undefinedC')
  } finally {
    if (saved === undefined) delete process.env.POS_FISCAL_MASTER_KEY
    else process.env.POS_FISCAL_MASTER_KEY = saved
  }
})
