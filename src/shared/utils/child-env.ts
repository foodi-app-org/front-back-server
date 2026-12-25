/** Environment for child processes: the fiscal master key and grants stay in this process. */
export const childEnv = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !name.toUpperCase().startsWith('POS_FISCAL_'))) as NodeJS.ProcessEnv
