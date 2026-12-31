/**
 * Reads `POS_<name>`. Servers configured before the prefix became neutral still define the same
 * setting under another prefix (`<PREFIX>_<name>`): it keeps applying, so a cash rule is never
 * switched off by a renamed variable.
 */
export const posEnv = (name: string, env: NodeJS.ProcessEnv = process.env): string | undefined => {
  const current = env[`POS_${name}`]

  if (current !== undefined) return current
  const legacy = Object.keys(env).find(key => key.endsWith(`_${name}`) && /^[A-Z]+$/.test(key.slice(0, -name.length - 1)))

  return legacy === undefined ? undefined : env[legacy]
}
