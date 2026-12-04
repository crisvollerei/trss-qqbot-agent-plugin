import { rm } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { QQAccount } from './account.js'
import { readConfig, saveBinding, qrFile } from './config.js'
import { scanAccount } from './pairing.js'
import { runtime } from './runtime.js'
import { prepareIdentity } from './identity-migration.js'
import { identityConfig } from './identity-config.js'

export function createAdapter(host, { config = readConfig, persist = saveBinding, scan = scanAccount,
  file = qrFile, createClient, retryMs = 30000, prepare = prepareIdentity } = {}) {
  let client, task, controller
  const log = (level, message) => host.makeLog(level, message, 'QQBot-Agent')
  const adapter = {
    id: 'QQBot-Agent', name: 'QQ 官方机器人', path: 'data/QQBot-Agent/', version: '0.2.3',
    load() {
      if (task) return
      controller = new AbortController()
      const { signal } = controller
      // Binding, installing dependencies and the gateway itself all run in the background.
      task = launch(signal).catch(error => {
        if (!signal.aborted) log('error', `启动失败。${error.message}`)
      }).finally(() => { task = undefined })
    },
    async stop() {
      controller?.abort()
      client?.stop()
      await task
    },
  }

  async function launch(signal) {
    await rm(file, { force: true })
    let accountConfig = await config()
    while (!accountConfig) {
      signal.throwIfAborted()
      let account
      try { account = await scan({ signal, log, file }) } catch (err) {
        signal.throwIfAborted()
        log('warn', `获取绑定二维码失败，${Math.ceil(retryMs / 1000)} 秒后重试。${err.message}`)
        await delay(retryMs, undefined, { signal })
      }
      if (account) {
        signal.throwIfAborted()
        try { await persist(account) } catch (err) { if (err.code !== 'EEXIST') throw err }
      }
      accountConfig = await config()
    }
    signal.throwIfAborted()
    const blockedOpenids = await prepare(accountConfig.appId, { log })
    const prepareEvent = await identityConfig(accountConfig.appId, blockedOpenids)
    prepareEvent()
    signal.throwIfAborted()
    const options = { ...accountConfig, baseUrl: 'https://api.bot.qq.com', tokenBaseUrl: 'https://api.bot.qq.com',
      intents: 1 << 25, userAgent: `trss-qqbot-agent/${adapter.version}` }
    const sdk = createClient ? createClient(options) : new (await runtime(log)).QQBot(options)
    signal.throwIfAborted()
    const account = new QQAccount(host, adapter, sdk, { blockedOpenids, prepareEvent })
    const id = account.uin
    let online = false
    const accounts = host.bots
    function disconnect() {
      if (accounts[id] !== account) return
      delete accounts[id]
      const i = host.uin.indexOf(id)
      if (i >= 0) host.uin.splice(i, 1)
      online = false
    }
    function connect(data) {
      if (accounts[id] && accounts[id] !== account) {
        log('error', `${id} 已被其他适配器占用，请检查重复配置。`)
        sdk.stop()
        return
      }
      if (data?.user?.id) account.botUserId = data.user.id
      if (data?.user?.username) account.nickname = data.user.username
      if (online) return
      accounts[id] = account
      online = true
      log('mark', `${id} 已就绪 (${accountConfig.transport})`)
      host.em(`connect.${id}`, { self_id: id })
    }
    const safeMessage = error => String(error?.message ?? error).replaceAll(accountConfig.appSecret, '[已隐藏]')
    sdk.on('ready', connect).on('resumed', connect)
    sdk.on('message', (_ctx, msg) => { if (online) account.receive(msg) })
    sdk.on('error', error => log('error', `${id} ${safeMessage(error)}`))
    sdk.on('disconnected', event => {
      disconnect()
      log('warn', `${id} 连接中断，${event.willReconnect ? 'SDK 正在重连' : '连接已停止'} (${event.code ?? event.reason})`)
    })
    client = sdk
    await sdk.start(signal).catch(error => log('error', `${id} 启动或运行失败。${safeMessage(error)}`)).finally(() => {
      disconnect()
      client = undefined
    })
  }
  return adapter
}
