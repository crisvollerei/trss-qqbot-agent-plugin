import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { QQAccount } from '../lib/account.js'
import { readConfig, saveBinding } from '../lib/config.js'

function fixture() {
  const events = [], calls = [], uploads = []
  const bot = new QQAccount({ em(name, e) { events.push(e) } }, {}, {
    appId: '123', async send(options) { calls.push(options); return { id: `sent${calls.length}`, ext_info: { ref_idx: `ref${calls.length}` } } },
    async uploadMedia(options) { uploads.push(options); return { file_info: 'material' } },
  })
  const receive = (extra = {}) => bot.receive({ kind: 'group', rawEventType: 'GROUP_AT_MESSAGE_CREATE', messageId: 'in1',
    content: 'hello', author: { id: 'alice' }, groupOpenid: 'chat', ...extra })
  return { bot, receive, events, calls, uploads }
}

test('同一群的回复始终绑定触发消息，并识别 @ 与不同作用域的 ID', async () => {
  const { receive, calls, events, bot } = fixture()
  receive({ content: '<@botUid> #测试 <@userUid>', mentions: [{ id: 'botUid', is_you: true }, { id: 'userUid', member_openid: 'bob' }] })
  receive({ messageId: 'in2', msgIdx: 'idx2', rawEventType: 'GROUP_MESSAGE_CREATE' })
  assert.deepEqual(events[0].message.filter(m => m.type === 'at').map(m => m.qq), [bot.uin, 'qqbot_123_member_bob'])
  assert.equal(events[1].message.some(m => m.type === 'at'), false)
  await Promise.all([events[1].reply([{ type: 'reply', id: 'in2' }, 'second']), events[0].group.sendMsg('first'), events[0].reply('another')])
  assert.deepEqual(calls.map(c => [c.target.msgId, c.extra.msg_seq]), [['in2', 1], ['in1', 1], ['in1', 2]])
  assert.deepEqual(calls[0].messageReference, { message_id: 'idx2' })
  await assert.rejects(bot.pickFriend(events[0].user_id).sendMsg('test'), /c2c OpenID/)
  receive({ kind: 'c2c', rawEventType: 'C2C_MESSAGE_CREATE' })
  await events[2].friend.sendMsg('private')
  assert.equal(calls.at(-1).target.scope, 'c2c')
  assert.notEqual(events[2].user_id, events[0].user_id)
})

test('引用按会话查询，支持出站回执与 QQ 随事件提供的原文', async () => {
  const { receive, events, bot } = fixture()
  receive(); await events[0].reply('先前的回答')
  receive({ messageId: 'in2', refMsgIdx: 'ref1' })
  assert.equal(events[1].source.user_id, bot.uin)
  assert.equal(events[1].group.getMsg('sent1').raw_message, '先前的回答')
  receive({ messageId: 'in3', groupOpenid: 'other', refMsgIdx: 'ref1', msgElements: [{ msg_idx: 'ref1', content: '对方的引文' }] })
  assert.equal(events[2].group.getMsg('ref1').raw_message, '对方的引文')
  assert.equal(events[2].source.user_id, undefined)
  assert.equal(events[2].group.getMsg('sent1'), undefined)
})

test('去重、自身回声和不支持的事件不会进入云崽', () => {
  const { receive, events } = fixture()
  receive(); receive(); receive({ kind: 'guild' }); receive({ messageId: 'bad', author: { id: 'self', isBot: true } })
  assert.equal(events.length, 1)
  receive({ groupOpenid: 'other' })
  assert.equal(events.length, 2)
  for (let i = 0; i < 70; i++) receive({ messageId: `next${i}` })
  receive()
  assert.equal(events.length, 72)
})

test('按钮菜单保留行顺序和正文，只展开公开指令与链接', async () => {
  const { receive, events, calls } = fixture()
  receive()
  const menu = { type: 'button', data: [
    [{ text: '绑定', input: '#绑定uid' }, { text: '说明', link: 'https://example.org/help' }],
    [{ text: '确认', callback: 'private-token' }, { text: '管理', input: '#internal', permission: 'admin' }],
    [null, {}],
  ] }
  await events[0].reply([menu, '请选择', { type: 'button', data: [] }])
  assert.equal(calls[0].content, '绑定：#绑定uid\n说明：https://example.org/help\n确认（需交互按钮）\n管理（需交互按钮）\n请选择')
  await events[0].reply(['附件', { type: 'image', file: Buffer.from('png') }, menu])
  assert.deepEqual(calls.slice(1).map(call => call.media ? 'media' : call.content.trimEnd()),
    ['附件', 'media', '绑定：#绑定uid\n说明：https://example.org/help\n确认（需交互按钮）\n管理（需交互按钮）'])
})

test('附件、节点、Markdown、混合消息发送顺序与部分失败回执', async () => {
  const { receive, events, calls, uploads } = fixture()
  receive({ attachments: [{ url: '//cdn.example/image', content_type: 'image/png' }] })
  assert.equal(events[0].message.at(-1).url, 'https://cdn.example/image')
  const result = await events[0].reply([{ type: 'node', data: [{ message: 'a' }, { message: 'b' }] },
    { type: 'image', file: 'base64://aGk=' }, { type: 'markdown', data: '**ok**' }])
  assert.equal(calls[0].content, 'a\nb')
  assert.equal(uploads[0].buffer.toString(), 'hi')
  assert.equal(calls[1].media.file_info, 'material')
  assert.equal(calls[2].markdown.content, '**ok**')
  assert.deepEqual(result.message_ids, ['sent1','sent2','sent3'])
  await assert.rejects(events[0].reply(['text', { type: 'unsupported' }]), /不支持/)
  assert.equal(calls.length, 3)
  const bot = new QQAccount({ em(_name, event) { events.push(event) } }, {}, { appId: '123',
    async send() { return { id: 'ok' } }, async uploadMedia() { throw new Error('失败') } })
  bot.receive({ kind: 'c2c', messageId: 'in', author: { id: 'x' } })
  await assert.rejects(events.at(-1).reply(['ok', { type: 'file', file: Buffer.from('a') }]), e => e.message_ids[0] === 'ok')
})

test('配置文件和环境凭据，扫码原子写入并保护已有配置', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'trss-qqbot-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'config.json')
  assert.equal(await readConfig({}, file), null)
  const results = await Promise.allSettled([saveBinding({ appId: '1', appSecret: 'one' }, file), saveBinding({ appId: '2', appSecret: 'two' }, file)])
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1)
  const account = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(await readConfig({}, file), { ...account, transport: 'websocket' })
  await assert.rejects(readConfig({ QQBOT_APP_ID: '9' }, file), /成对/)
  await writeFile(file, JSON.stringify({ transport: 'webhook' }))
  const conf = await readConfig({ QQBOT_APP_ID: '9', QQBOT_APP_SECRET: 'test' }, file)
  assert.equal(conf.webhook.port, 18766)
  await writeFile(file, '{"sensitiveInvalidValue":verySecret}')
  await assert.rejects(readConfig({}, file), e => !e.message.includes('verySecret'))
})
