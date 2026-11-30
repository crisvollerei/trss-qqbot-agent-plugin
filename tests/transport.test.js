import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { EventEmitter, once } from 'node:events'
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { WebSocketServer } from 'ws'
import { QQBot } from '@tencent-connect/qqbot-nodejs'
import { createAdapter } from '../lib/adapter.js'

const secret = '12345678901234567890123456789012'
const event = { op: 0, s: 2, t: 'GROUP_AT_MESSAGE_CREATE', d: { id: 'in1', group_openid: 'chat',
  author: { member_openid: 'member1' }, content: '#QQ接入信息', timestamp: '2026-11-30T00:00:00Z',
  message_scene: { ext: ['msg_idx=refInbound'] } } }

async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}

async function setup(t, config) {
  const dir = await mkdtemp(join(tmpdir(), 'qqbot-transport-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const requests = []
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = chunks.length && JSON.parse(Buffer.concat(chunks))
    requests.push({ path: req.url, authorization: req.headers.authorization, body })
    let result
    if (req.url === '/app/getAppAccessToken') result = { access_token: 'mock-token', expires_in: 3600 }
    else if (req.url === '/gateway') result = { url: `ws://127.0.0.1:${server.address().port}` }
    else if (req.url.endsWith('/files')) result = { file_info: 'uploaded', file_uuid: '123', ttl: 60 }
    else result = { id: 'out1', timestamp: Date.now() }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(result))
  })
  const port = await listen(server)
  const host = Object.assign(new EventEmitter(), { bots: {}, uin: [], makeLog() {}, em(name, e) { this.emit(name, e) } })
  const adapter = createAdapter(host, { file: join(dir, 'qqbot-bind.png'), config: async () => ({ appId: '123', appSecret: secret, ...config }),
    createClient(options) {
      assert.equal(options.baseUrl, 'https://api.bot.qq.com')
      assert.equal(options.tokenBaseUrl, 'https://api.bot.qq.com')
      const url = `http://127.0.0.1:${port}`
      return new QQBot({ ...options, baseUrl: url, tokenBaseUrl: url })
    } })
  t.after(async () => { await adapter.stop(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })
  return { host, adapter, requests, server }
}

function next(host, name) { return once(host, name, { signal: AbortSignal.timeout(6000) }).then(([data]) => data) }

test('真实 SDK 通过 WebSocket 鉴权、群消息、素材上传、被动回复及断线恢复', async t => {
  const { host, adapter, requests, server } = await setup(t, { transport: 'websocket' })
  const ws = new WebSocketServer({ server })
  let peer, identifies = 0, resumes = 0
  ws.on('connection', sock => {
    peer = sock
    sock.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 8000 } }))
    sock.on('message', frame => {
      const { op, d } = JSON.parse(frame)
      if (op === 2) {
        identifies++
        assert.equal(d.intents, 1 << 25)
        assert.equal(d.token, 'QQBot mock-token')
        sock.send(JSON.stringify({ op: 0, s: 1, t: 'READY', d: { session_id: 's1', user: { id: 'bot-id', username: '测试助手' } } }))
      } else if (op === 6) {
        resumes++
        assert.equal(d.session_id, 's1')
        sock.send(JSON.stringify({ op: 0, s: 3, t: 'RESUMED', d: {} }))
      } else if (op === 1) sock.send(JSON.stringify({ op: 11 }))
    })
  })
  const ready = next(host, 'connect.qqbot_123')
  await Promise.all([adapter.load(), adapter.load()]); await ready
  assert.equal(host.bots.qqbot_123.nickname, '测试助手')
  const incoming = next(host, 'message.group.normal')
  peer.send(JSON.stringify(event))
  const e = await incoming
  assert.equal(e.message[0].qq, e.self_id)
  await e.reply([{ type: 'reply', id: e.message_id }, { type: 'image', file: Buffer.from('png') }])
  assert.deepEqual(requests[0].body, { appId: '123', clientSecret: secret })
  assert.equal(requests.at(-2).path, '/v2/groups/chat/files')
  assert.equal(requests.at(-1).authorization, 'QQBot mock-token')
  assert.deepEqual(requests.at(-1).body, { msg_type: 7, msg_id: 'in1', msg_seq: 1,
    media: { file_info: 'uploaded' }, message_reference: { message_id: 'refInbound' } })
  const reconnected = next(host, 'connect.qqbot_123')
  peer.close(1001)
  await reconnected
  assert.deepEqual([identifies, resumes], [1, 1])
  await adapter.stop()
  assert.deepEqual(host.bots, {})
})

test('真实 SDK 的 Webhook 地址验证、签名、私聊回复和重复投递', async t => {
  const reservation = http.createServer(), port = await listen(reservation)
  await new Promise(resolve => reservation.close(resolve))
  const { host, adapter, requests } = await setup(t, { transport: 'webhook', webhook: { port, path: '/events' } })
  const ready = next(host, 'connect.qqbot_123'); await adapter.load(); await ready
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(secret)]), format: 'der', type: 'pkcs8' })
  const ts = String(Math.floor(Date.now() / 1000))
  const post = (body, signed = false) => fetch(`http://127.0.0.1:${port}/events`, { method: 'POST', body,
    headers: signed ? { 'x-signature-timestamp': ts, 'x-signature-ed25519': sign(null, Buffer.from(ts + body), key).toString('hex') } : {} })
  const challenge = await (await post(JSON.stringify({ op: 13, d: { plain_token: 'hello', event_ts: ts } }))).json()
  assert.ok(verify(null, Buffer.from(ts + 'hello'), createPublicKey(key), Buffer.from(challenge.signature, 'hex')))
  let delivered = 0
  host.on('message.private.friend', () => delivered++)
  const body = JSON.stringify({ op: 0, t: 'C2C_MESSAGE_CREATE', d: { id: 'c1', author: { user_openid: 'u1' }, content: '#更新面板' } })
  assert.equal((await post(body)).status, 401)
  const incoming = next(host, 'message.private.friend')
  assert.deepEqual(await (await post(body, true)).json(), { op: 12, d: 0 })
  const e = await incoming
  await e.reply('收到了')
  assert.equal(requests.at(-1).path, '/v2/users/u1/messages')
  assert.deepEqual(requests.at(-1).body, { msg_id: 'c1', msg_seq: 1, msg_type: 0, content: '收到了' })
  const button = { type: 'button', data: [[{ text: '绑定UID', input: '#绑定uid' }]] }
  const prompts = ['请先#绑定uid', '请先发送【#绑定+你的UID】来绑定查询目标\n星铁请使用【#星铁绑定+UID】']
  for (const [i, prompt] of prompts.entries()) {
    const previous = requests.length
    await e.reply([prompt, button])
    assert.equal(requests.length, previous + 1)
    assert.equal(requests.at(-1).path, '/v2/users/u1/messages')
    assert.deepEqual(requests.at(-1).body, { msg_id: 'c1', msg_seq: i + 2, msg_type: 0,
      content: `${prompt}\n绑定UID：#绑定uid\n` })
  }
  await post(body, true)
  assert.equal(delivered, 1)
})
