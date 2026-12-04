import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { validId } from './messages.js'

// Apply aliases to the framework's cached configuration before permission checks.
// Re-reading it for each event also covers a YAML watcher refresh or #设置主人.
export function normalizeIdentityConfig(config, appId, blockedOpenids = new Set(), cache = config) {
  const account = `qqbot_${appId}`
  const prefix = `${account}_member_`
  const user = value => {
    if (typeof value !== 'string' || !value.startsWith(prefix)) return value
    const openid = value.slice(prefix.length)
    return validId(openid) && !blockedOpenids.has(openid) ? `${account}_c2c_${openid}` : value
  }
  for (const key of ['master', 'masterQQ', 'blackUser', 'whiteUser']) {
    const original = config[key]
    if (original == null) continue
    const values = Array.isArray(original) ? original : [original]
    const normalized = values.map(value => {
      if (key !== 'master') return user(value)
      const head = `${account}:`
      return typeof value === 'string' && value.startsWith(head) ? head + user(value.slice(head.length)) : value
    })
    if (normalized.every((value, index) => value === values[index])) continue
    config[key] = [...new Set(normalized)]
    if (key === 'master') { delete config.masters; delete cache.masters }
    if (key === 'masterQQ') { delete config.masterQQs; delete cache.masterQQs }
  }
}

export async function identityConfig(appId, blockedOpenids, root = process.cwd()) {
  const file = join(root, 'lib/config/config.js')
  try { await access(file) } catch (error) {
    if (error.code === 'ENOENT') return () => {}
    throw error
  }
  const { default: cfg } = await import(pathToFileURL(file).href)
  return () => {
    const config = cfg.getConfig('other')
    normalizeIdentityConfig(config, appId, blockedOpenids)
    normalizeIdentityConfig(cfg.getdefSet('other'), appId, blockedOpenids, config)
  }
}
