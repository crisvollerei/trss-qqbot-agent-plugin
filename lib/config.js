import { readFile, writeFile, link, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

export const configFile = fileURLToPath(new URL('../config.local.json', import.meta.url))
export const bindingFile = fileURLToPath(new URL('../account.local.json', import.meta.url))
export const qrFile = fileURLToPath(new URL('../qqbot-bind.png', import.meta.url))
export const identityFile = fileURLToPath(new URL('../identity.local.json', import.meta.url))

function credentials(appId, appSecret) {
  if (typeof appId !== 'string' || !/^\d+$/.test(appId) ||
      typeof appSecret !== 'string' || !appSecret.trim()) {
    throw new Error('AppID 应为数字字符串，AppSecret 应为非空字符串。请成对配置。')
  }
  return { appId, appSecret: appSecret.trim() }
}

async function jsonFile(file) {
  try {
    const data = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error()
    return data
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`无法读取 ${file}，请检查权限和 JSON 格式。`)
    return null
  }
}

export async function readConfig(env = process.env, file = configFile, savedFile = join(dirname(file), 'account.local.json')) {
  const config = await jsonFile(file) ?? {}
  const useEnv = env.QQBOT_APP_ID !== undefined || env.QQBOT_APP_SECRET !== undefined
  const transport = config.transport ?? 'websocket'
  if (!['websocket', 'webhook'].includes(transport)) throw new Error('transport 应为 websocket 或 webhook。')
  const port = config.webhook?.port ?? 18766
  const path = config.webhook?.path ?? '/qqbot/events'
  if (transport === 'webhook' && (!Number.isInteger(port) || port < 1 || port > 65535 || typeof path !== 'string' || !/^\/[\w/-]+$/.test(path))) {
    throw new Error('请检查 webhook.port 和 webhook.path。')
  }
  const stored = useEnv ? { appId: env.QQBOT_APP_ID, appSecret: env.QQBOT_APP_SECRET }
    : ('appId' in config || 'appSecret' in config) ? config : await jsonFile(savedFile)
  if (!stored) return null
  return { ...credentials(stored.appId, stored.appSecret), transport, ...(transport === 'webhook' && { webhook: { port, path } }) }
}

export async function saveBinding(account, file = bindingFile) {
  const body = JSON.stringify(credentials(account.appId, account.appSecret), null, 2)
  const temp = `${file}.${randomUUID()}.tmp`
  await writeFile(temp, `${body}\n`, { flag: 'wx', mode: 0o600 })
  try {
    // Publish a complete file only if this is still the first binding.
    await link(temp, file)
  } finally {
    await unlink(temp)
  }
}
