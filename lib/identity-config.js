import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { validId } from './messages.js'

const configurations = new WeakMap()
const groupRegistry = Symbol.for('QQBot-Agent.identityGroupConfig')
const fields = ['master', 'masterQQ', 'blackUser', 'whiteUser', 'blackGroup', 'whiteGroup']

function numeric(value) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return value
  const number = Number(value)
  return Number.isSafeInteger(number) ? number : value
}

function transform(value, key, account, { blocked, mapping }) {
  const user = id => {
    if (typeof id !== 'string') return id
    const memberPrefix = `${account}_member_`
    const privatePrefix = `${account}_c2c_`
    let canonical = id
    if (id.startsWith(memberPrefix)) {
      const openid = id.slice(memberPrefix.length)
      if (!validId(openid)) return id
      if (!blocked.has(openid)) canonical = privatePrefix + openid
    } else if (!id.startsWith(privatePrefix) || !validId(id.slice(privatePrefix.length))) return id
    return mapping.user?.(canonical) ?? canonical
  }
  if (key === 'master') {
    const head = `${account}:`
    return typeof value === 'string' && value.startsWith(head) ? head + user(value.slice(head.length)) : value
  }
  if (key === 'blackGroup' || key === 'whiteGroup') {
    const prefix = `${account}_group_`
    return typeof value === 'string' && value.startsWith(prefix) && validId(value.slice(prefix.length))
      ? mapping.group?.(value) ?? value : value
  }
  return user(value)
}

function applyListEdits(current, field) {
  // A visible item may represent both an OpenID and an explicitly configured number.
  // Use the previous render because bindings may have changed since these edits were made.
  const originals = Array.isArray(field.original) ? field.original : [field.original]
  const sources = new Map()
  field.mapped.forEach((visible, index) => {
    if (!sources.has(visible)) sources.set(visible, [])
    sources.get(visible).push(originals[index])
  })
  return current.flatMap(value => {
    const previous = sources.get(value)
    if (!previous?.length) return [structuredClone(value)]
    if (!field.collapsed) return [previous.shift()]
    sources.delete(value)
    return previous
  })
}

// Apply aliases to the framework's cached configuration before permission checks.
// Keep the file's original values so removing a binding also removes its derived grant.
export function normalizeIdentityConfig(config, appId, blockedOpenids = new Set(), cache = config, mapping = {}) {
  let state = configurations.get(config)
  if (!state) {
    state = { fields: new Map(), accounts: new Map() }
    configurations.set(config, state)
  }
  const account = `qqbot_${appId}`
  state.accounts.set(account, { blocked: blockedOpenids, mapping })
  for (const key of fields) {
    const current = config[key]
    const snapshot = JSON.stringify(current)
    let field = state.fields.get(key)
    const edited = field && (current !== field.derived || snapshot !== field.snapshot)
    // A replaced array (for example from YAML) supplies the full new baseline.
    if (!field || edited) {
      const original = Array.isArray(current) && current === field?.derived
        ? applyListEdits(current, field) : structuredClone(current)
      field = { original, derived: current, snapshot }
      state.fields.set(key, field)
    }
    if (edited) {
      if (key === 'master') { delete config.masters; delete cache.masters }
      if (key === 'masterQQ') { delete config.masterQQs; delete cache.masterQQs }
    }
    if (field.original == null) continue
    const values = Array.isArray(field.original) ? field.original : [field.original]
    const mapped = values.map(value => {
      for (const [bot, options] of state.accounts) value = transform(value, key, bot, options)
      return key === 'master' ? value : numeric(value)
    })
    const unchanged = mapped.every((value, index) => value === values[index])
    field.mapped = mapped
    field.collapsed = !unchanged
    const result = unchanged ? field.original : [...new Set(mapped)]
    const resultSnapshot = JSON.stringify(result)
    if (resultSnapshot !== snapshot) {
      config[key] = structuredClone(result)
      if (key === 'master') { delete config.masters; delete cache.masters }
      if (key === 'masterQQ') { delete config.masterQQs; delete cache.masterQQs }
    }
    field.derived = config[key]
    field.snapshot = resultSnapshot
  }
}

function installGroupAliases(cfg, appId, mapping) {
  let registry = Object.getOwnPropertyDescriptor(cfg, groupRegistry)?.value
  if (!registry) {
    registry = { original: cfg.getGroup, accounts: new Map() }
    Object.defineProperty(cfg, groupRegistry, { value: registry })
    cfg.getGroup = function (botId = '', groupId = '') {
      const result = registry.original.call(this, botId, groupId)
      const alias = registry.accounts.get(String(botId))?.groupAlias?.(groupId)
      const prefix = `${botId}_group_`
      if (typeof alias !== 'string' || !alias.startsWith(prefix) ||
          !validId(alias.slice(prefix.length)) || alias === String(groupId)) return result
      const config = this.getAllCfg('group')
      return { ...result, ...config[alias], ...config[`${botId}:${alias}`],
        ...config[groupId], ...config[`${botId}:${groupId}`] }
    }
  }
  registry.accounts.set(`qqbot_${appId}`, mapping)
}

export async function identityConfig(appId, blockedOpenids, root = process.cwd(), mapping = {}) {
  const file = join(root, 'lib/config/config.js')
  try { await access(file) } catch (error) {
    if (error.code === 'ENOENT') return () => {}
    throw error
  }
  const { default: cfg } = await import(pathToFileURL(file).href)
  installGroupAliases(cfg, appId, mapping)
  return () => {
    const config = cfg.getConfig('other')
    normalizeIdentityConfig(config, appId, blockedOpenids, config, mapping)
    normalizeIdentityConfig(cfg.getdefSet('other'), appId, blockedOpenids, config, mapping)
  }
}
