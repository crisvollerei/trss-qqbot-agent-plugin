import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import QRCode from 'qrcode'
import { scanAccount } from '../lib/pairing.js'
import { createAdapter } from '../lib/adapter.js'
import { readConfig, saveBinding } from '../lib/config.js'
import { IdentityStore } from '../lib/identity-store.js'

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'qqbot-pair-'))
  const identities = await IdentityStore.open(join(dir, 'identity.json'))
  const file = join(dir, 'qr.png'), configFile = join(dir, 'config.local.json'), binding = join(dir, 'account.local.json')
  const events = new EventEmitter()
  const host = Object.assign(events, { bots: {}, uin: [], makeLog: (level, text) => events.emit(level, text), em: (...args) => events.emit(...args) })
  let callbacks, scans = 0
  const dependencies = async () => ({ QRCode, startQrConnect(cb, opts) {
    assert.equal(opts.displayQrCodeToConsole, false)
    callbacks = cb; scans++
    cb.onQrDisplayed(`https://example.org/task/${scans}`)
  } })
  const scan = options => scanAccount({ ...options, dependencies })
  const adapter = createAdapter(host, { file, config: () => readConfig({}, configFile), persist: a => saveBinding(a, binding), scan,
    identities: () => identities,
    createClient: options => Object.assign(new EventEmitter(), { appId: options.appId,
      async start(signal) { this.emit('ready', {}); await once(signal, 'abort') }, stop() {} }) })
  t.after(async () => {
    try { await adapter.stop() } finally {
      try { await identities.close() } finally { await rm(dir, { recursive: true, force: true }) }
    }
  })
  const next = name => once(events, name, { signal: AbortSignal.timeout(3000) })
  return { adapter, next, file, configFile, binding, get cb() { return callbacks }, get scans() { return scans } }
}

test('扫码文件换码，绑定立即登录，重启沿用账号和 Webhook 配置', async t => {
  const f = await fixture(t)
  await writeFile(f.configFile, JSON.stringify({ transport: 'webhook' }))
  await writeFile(f.file, 'stale')
  const first = f.next('info'); f.adapter.load(); f.adapter.load(); await first
  const png = await readFile(f.file)
  assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a')
  const second = f.next('info'); f.cb.onQrExpired(); f.cb.onQrDisplayed('https://example.org/task/replacement'); await second
  assert.notDeepEqual(await readFile(f.file), png)
  const ready = f.next('connect.qqbot_123'); f.cb.onSuccess([{ appId: '123', appSecret: 'fixture-only' }]); await ready
  assert.equal(JSON.parse(await readFile(f.binding)).appId, '123')
  assert.equal((await readConfig({}, f.configFile)).transport, 'webhook')
  await assert.rejects(readFile(f.file), { code: 'ENOENT' })
  await f.adapter.stop()
  const again = f.next('connect.qqbot_123'); f.adapter.load(); await again
  assert.equal(f.scans, 1)
  await assert.rejects(readFile(f.file), { code: 'ENOENT' })
})

test('未绑定重启自动换码，旧任务的迟到回调不能覆盖新码', async t => {
  const f = await fixture(t)
  const first = f.next('info'); f.adapter.load(); await first
  const previous = f.cb, png = await readFile(f.file)
  await f.adapter.stop()
  const second = f.next('info'); f.adapter.load(); await second
  const current = await readFile(f.file)
  assert.notDeepEqual(current, png)
  previous.onQrDisplayed('https://example.org/late'); previous.onQrExpired(); previous.onSuccess([{ appId: '8', appSecret: 'late' }])
  await delay(20)
  assert.deepEqual(await readFile(f.file), current)
  await assert.rejects(readFile(f.binding), { code: 'ENOENT' })
})

test('已有旧版凭据清理旧码，配置损坏不会静默更换账号', async t => {
  const f = await fixture(t)
  await writeFile(f.configFile, JSON.stringify({ appId: '123', appSecret: 'existing' }))
  await writeFile(f.file, 'stale')
  const first = f.next('connect.qqbot_123'); f.adapter.load(); await first
  assert.equal(f.scans, 0)
  await assert.rejects(readFile(f.file), { code: 'ENOENT' })
  await f.adapter.stop(); await writeFile(f.configFile, '{')
  const failure = f.next('error'); f.adapter.load(); await failure
  assert.equal(f.scans, 0)
})
