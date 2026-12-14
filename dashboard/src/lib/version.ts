const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.+-]*)?$/

/** Development builds: `dev` (core without HOSTLEDGER_VERSION) and `0.0.0`, with or without a suffix. */
const isDev = (v: string) => v === 'dev' || /^0\.0\.0(?:[-+]|$)/.test(v)

/**
 * Whether this dashboard version can be expected to work with this core version: same major, and same minor while
 * the major is 0. A pre-release or build suffix (`1.2.0-rc.1`, `1.2.0+abc`) is ignored; a dev build on either side is
 * compatible. A malformed version is NOT compatible: the banner then shows the raw string, so an unknown core is
 * visible instead of silently trusted.
 */
export function isCompatible(dashboard: string, core: string): boolean {
  if (isDev(dashboard) || isDev(core)) return true
  const a = SEMVER.exec(dashboard)
  const b = SEMVER.exec(core)
  if (!a || !b) return false
  return a[1] === b[1] && (a[1] !== '0' || a[2] === b[2])
}
