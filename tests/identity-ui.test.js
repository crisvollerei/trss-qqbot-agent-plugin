import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IdentityStore } from '../lib/identity-store.js'
import { handleIdentity, identityCommand } from '../lib/identity-ui.js'

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'qqbot-ui-'))
  let now = Date.now()
  const store = await IdentityStore.open(join(directory, 'identity.json'), { now: () => now, debounceMs: 60000 })
  t.after(async () => { await store.close(); await rm(directory, { recursive: true, force: true }) })
  const account = { appId: '123', adapter: { id: 'QQBot-Agent' }, identityStore: store, refreshes: 0,
    async refreshIdentity() { this.refreshes++ } }
  const another = { ...account, appId: '456' }
  const host = { bots: { qqbot_123: account, qqbot_456: another } }
  store.observe('123', { userOpenid: 'alice', groupOpenid: 'group-a',
    sender: { nickname: '阿明', card: '测试群名片', role: 'admin', avatar: 'https://example.org/a.jpg' },
    group: { group_name: '朋友测试群', member_count: 12 } })
  store.observe('123', { userOpenid: 'bob', groupOpenid: 'group-a', sender: { nickname: '小白', role: 'member' } })
  async function send(message, overrides = {}) {
    const replies = []
    const e = { msg: message, self_id: 'qqbot_123', user_id: 'qqbot_123_c2c_alice', message_type: 'private',
      isPrivate: true, isMaster: false, bot: account,
      qqbot: { appId: '123', userOpenid: 'alice', userId: 'qqbot_123_c2c_alice' },
      reply: async value => { replies.push(value) }, ...overrides }
    const handled = await handleIdentity(e, host)
    return { e, handled, replies, text: replies.flat().filter(value => typeof value === 'string').join('\n'),
      buttons: replies.flat().filter(value => value?.type === 'button').flatMap(value => value.data.flat()) }
  }
  const owner = { isMaster: true, user_id: 'owner', qqbot: { appId: '123', userOpenid: 'owner' } }
  const onebot = { bot: { adapter: { id: 'QQ', name: 'OneBotv11' } }, self_id: '99887766', user_id: '123456789', qqbot: undefined }
  return { store, account, host, send, owner, onebot, advance(ms) { now += ms } }
}

test('普通用户从私聊按钮申请自身QQ，原QQ的OneBot私聊确认后立即刷新', async t => {
  const f = await fixture(t)
  const home = await f.send('#QQ身份')
  assert.ok(home.buttons.some(action => action.input === '#QQ绑定'))
  const requested = await f.send('#QQ绑定123456789')
  const [ticket] = f.store.pending('123', 'user')
  assert.equal(ticket.targetOpenid, 'alice')
  assert.match(requested.text, /QQ 123456789 正在等待确认/)
  assert.match(requested.text, new RegExp(`#QQ确认绑定 ${ticket.code}`))
  assert.equal(f.store.resolve('123', 'user', 'alice'), undefined)
  const confirmed = await f.send(`#QQ确认绑定 ${ticket.code}`, f.onebot)
  assert.match(confirmed.text, /已绑定QQ 123456789/)
  assert.equal(f.store.resolve('123', 'user', 'alice'), '123456789')
  assert.equal(f.account.refreshes, 1)
  assert.match((await f.send('#QQ身份')).text, /当前已绑定 QQ 123456789/)
  assert.match((await f.send(`#QQ确认绑定 ${ticket.code}`, f.onebot)).text, /已完成/)
  assert.equal(f.account.refreshes, 1)
})

test('自证必须是原QQ的真实OneBot私聊，其他协议及错误用户不能批准', async t => {
  const f = await fixture(t)
  await f.send('#QQ绑定123456789')
  const [ticket] = f.store.pending('123')
  for (const override of [
    { ...f.onebot, user_id: '987654321' },
    { ...f.onebot, bot: { adapter: { id: 'QQ', name: 'OtherProtocol' } } },
    { ...f.onebot, bot: { adapter: { id: 'other', name: 'OneBotv11' } } },
    { user_id: '123456789' },
  ]) {
    assert.match((await f.send(`#QQ确认绑定 ${ticket.code}`, override)).text, /私聊旧 OneBot/)
    assert.equal(f.store.resolve('123', 'user', 'alice'), undefined)
  }
  const inGroup = await f.send(`#QQ确认绑定 ${ticket.code}`, { ...f.onebot, message_type: 'group', group_id: '12345' })
  assert.match(inGroup.text, /请私聊/)
  assert.equal(f.store.resolve('123', 'user', 'alice'), undefined)
})

test('主人私聊审批展示昵称与已知群，普通用户及群场景不能读取详情或批准', async t => {
  const f = await fixture(t)
  await f.send('#QQ绑定123456789')
  const [ticket] = f.store.pending('123')
  const menu = await f.send('#QQ绑定管理', f.owner)
  assert.match(menu.text, /阿明.*123456789/)
  const detail = await f.send(`#QQ申请详情 ${ticket.code}`, f.owner)
  assert.match(detail.text, /测试群名片/)
  assert.match(detail.text, /朋友测试群/)
  assert.match(detail.text, /申请来源.*官方机器人私聊.*AppID 123/)
  assert.match(detail.text, /用户标识 alice/)
  assert.match(detail.text, /提交时间.*尚待原 QQ 号或主人确认/)
  assert.ok(detail.buttons.some(action => action.callback === `#QQ批准绑定 ${ticket.code}`))
  const denied = await f.send(`#QQ申请详情 ${ticket.code}`)
  assert.match(denied.text, /需要主人/)
  assert.doesNotMatch(denied.text, /123456789|阿明/)
  const group = await f.send(`#QQ批准绑定 ${ticket.code}`, { ...f.owner, message_type: 'group', group_id: 'abc' })
  assert.match(group.text, /请私聊/)
  assert.equal(f.store.resolve('123', 'user', 'alice'), undefined)
  assert.match((await f.send(`#QQ批准绑定 ${ticket.code}`, f.owner)).text, /已绑定QQ/)
})

test('主人从旧OneBot私聊管理时提供可复制命令，群号需先预览再确认', async t => {
  const f = await fixture(t)
  const owner = { ...f.onebot, isMaster: true }
  const menu = await f.send('#QQ群管理', owner)
  assert.match(menu.text, /朋友测试群/)
  assert.match(menu.text, /#QQ查看群 123 group-a/)
  assert.equal(menu.buttons.length, 0)
  const details = await f.send('#QQ查看群 123 group-a', owner)
  assert.match(details.text, /12/)
  assert.match(details.text, /阿明.*测试群名片.*管理员/)
  assert.match(details.text, /小白/)
  assert.match(details.text, /最近出现/)
  assert.match(details.text, /#QQ绑定群 123 group-a/)
  const preview = await f.send('#QQ绑定群 123 group-a 99887766', owner)
  assert.match(preview.text, /申请绑定群号 99887766/)
  assert.equal(f.store.resolve('123', 'group', 'group-a'), undefined)
  const [ticket] = f.store.pending('123', 'group')
  assert.match(preview.text, new RegExp(`#QQ批准绑定 ${ticket.code}`))
  assert.match((await f.send(`#QQ确认绑定 ${ticket.code}`, { ...f.onebot, user_id: '99887766' })).text, /私聊旧 OneBot/)
  await f.send(`#QQ批准绑定 ${ticket.code}`, owner)
  assert.equal(f.store.resolve('123', 'group', 'group-a'), '99887766')
})

test('主人菜单与成员分页保留所有条目，键盘始终不超过五行', async t => {
  const f = await fixture(t)
  for (let i = 0; i < 8; i++) {
    f.store.observe('123', { userOpenid: `user-${i}`, groupOpenid: `group-${i}`, sender: { nickname: `成员${i}` }, group: { name: `群${i}` } })
    f.store.observe('123', { userOpenid: `user-${i}`, groupOpenid: 'group-a', sender: { nickname: `成员${i}` } })
    await f.store.request({ appId: '123', kind: 'user', requesterOpenid: `user-${i}`, targetOpenid: `user-${i}`, number: `12345678${i}` })
  }
  for (const command of ['#QQ绑定管理', '#QQ绑定管理 2', '#QQ群管理', '#QQ群管理 2', '#QQ群成员 123 group-a', '#QQ群成员 123 group-a 2']) {
    const result = await f.send(command, f.owner)
    assert.ok(result.buttons.length)
    for (const reply of result.replies.flat().filter(value => value?.type === 'button')) {
      assert.ok(reply.data.length <= 5)
      assert.ok(reply.data.every(row => row.length <= 5))
    }
  }
  assert.match((await f.send('#QQ绑定管理 2', f.owner)).text, /第 2\/2 页/)
  assert.match((await f.send('#QQ群成员 123 group-a 2', f.owner)).text, /第 2\/2 页/)
})

test('申请过期、拒绝与本人取消均不能后续批准，别人不能取消', async t => {
  const f = await fixture(t)
  await f.send('#QQ绑定123456789')
  let [ticket] = f.store.pending('123')
  assert.match((await f.send(`#QQ取消绑定 ${ticket.code}`, { qqbot: { appId: '123', userOpenid: 'bob' } })).text, /提交申请/)
  await f.send(`#QQ取消绑定 ${ticket.code}`)
  assert.equal(f.store.ticket(ticket.code).status, 'cancelled')
  assert.match((await f.send(`#QQ批准绑定 ${ticket.code}`, f.owner)).text, /已取消/)
  await f.send('#QQ绑定123456789')
  ;[ticket] = f.store.pending('123')
  await f.send(`#QQ拒绝绑定 ${ticket.code}`, f.owner)
  assert.match((await f.send(`#QQ确认绑定 ${ticket.code}`, f.onebot)).text, /已拒绝/)
  await f.send('#QQ绑定123456789')
  ;[ticket] = f.store.pending('123')
  f.advance(24 * 3600000 + 1)
  assert.match((await f.send(`#QQ批准绑定 ${ticket.code}`, f.owner)).text, /已过期/)
  assert.equal(f.store.resolve('123', 'user', 'alice'), undefined)
})

test('用户解绑采用同一原始身份的二次确认，重放与其他用户均不能解除', async t => {
  const f = await fixture(t)
  await f.send('#QQ绑定123456789')
  const [ticket] = f.store.pending('123')
  await f.send(`#QQ批准绑定 ${ticket.code}`, f.owner)
  const preview = await f.send('#QQ解绑', { user_id: '123456789' })
  const action = preview.buttons.find(button => button.callback?.startsWith('#QQ确认解绑'))
  assert.equal(f.store.resolve('123', 'user', 'alice'), '123456789')
  assert.match((await f.send(action.callback, { qqbot: { appId: '123', userOpenid: 'bob' } })).text, /发起解除操作/)
  await f.send(action.callback, { user_id: '123456789' })
  assert.equal(f.store.resolve('123', 'user', 'alice'), undefined)
  assert.match((await f.send(action.callback)).text, /已过期/)
  assert.match((await f.send(`#QQ批准绑定 ${ticket.code}`, f.owner)).text, /已取消|已完成/)
  assert.equal(f.store.resolve('123', 'user', 'alice'), undefined)
})

test('群解绑只由发起操作的主人私聊确认，撤销主人权限后确认失败', async t => {
  const f = await fixture(t)
  await f.send('#QQ绑定群 123 group-a 99887766', f.owner)
  const [ticket] = f.store.pending('123', 'group')
  await f.send(`#QQ批准绑定 ${ticket.code}`, f.owner)
  const preview = await f.send('#QQ解绑群 123 group-a', f.owner)
  const action = preview.buttons.find(button => button.callback?.startsWith('#QQ确认解绑'))
  assert.match((await f.send(action.callback, { ...f.owner, isMaster: false })).text, /发起解除操作/)
  assert.equal(f.store.resolve('123', 'group', 'group-a'), '99887766')
  await f.send(action.callback, f.owner)
  assert.equal(f.store.resolve('123', 'group', 'group-a'), undefined)
})

test('未知账号和格式错误给出可操作提示，绑定命令仅处理自身前缀', async t => {
  const f = await fixture(t)
  for (const command of ['#QQ身份', '#QQ绑定123456789', '#QQ绑定管理 2', '#QQ确认解绑 abc']) {
    assert.ok(new RegExp(identityCommand).test(command))
  }
  assert.equal((await f.send('#绑定uid123456789')).handled, false)
  assert.equal((await f.send('#QQ身份其他')).handled, false)
  assert.match((await f.send('#QQ查看群 999 group-a', f.owner)).text, /当前不可用/)
  assert.match((await f.send('#QQ查看群 123 unknown', f.owner)).text, /尚未记录/)
  assert.match((await f.send('#QQ绑定12')).text, /自己的 QQ 号/)
  assert.match((await f.send('#QQ申请详情 __proto__', f.owner)).text, /编号无效/)
})

test('刷新失败明确告知绑定已经保存，避免重复提交误以为未绑定', async t => {
  const f = await fixture(t)
  await f.send('#QQ绑定123456789')
  const [ticket] = f.store.pending('123')
  f.account.refreshIdentity = async () => { throw new Error('synthetic failure') }
  const result = await f.send(`#QQ批准绑定 ${ticket.code}`, f.owner)
  assert.match(result.text, /绑定已保存/)
  assert.match(result.text, /重启云崽/)
  assert.equal(f.store.resolve('123', 'user', 'alice'), '123456789')
})

test('身份冲突预检查在申请和批准前执行，失败时保持申请与映射原状', async t => {
  const f = await fixture(t)
  let checks = 0
  f.account.validateIdentityBinding = async request => {
    checks++
    assert.equal(request.appId, '123')
    assert.equal(request.targetOpenid, 'alice')
    assert.equal(request.kind, 'user')
    assert.equal(request.number, '123456789')
    throw new Error('请先解决已有主账号冲突。')
  }
  assert.match((await f.send('#QQ绑定123456789')).text, /主账号冲突/)
  assert.equal(f.store.pending('123').length, 0)
  const ticket = await f.store.request({ appId: '123', kind: 'user', requesterOpenid: 'alice', targetOpenid: 'alice', number: '123456789' })
  assert.match((await f.send(`#QQ批准绑定 ${ticket.code}`, f.owner)).text, /主账号冲突/)
  assert.equal(f.store.ticket(ticket.code).status, 'pending')
  assert.equal(f.store.resolve('123', 'user', 'alice'), undefined)
  assert.match((await f.send(`#QQ确认绑定 ${ticket.code}`, f.onebot)).text, /主账号冲突/)
  assert.equal(f.store.ticket(ticket.code).status, 'pending')
  assert.equal(f.account.refreshes, 0)
  assert.equal(checks, 3)
})

test('主人按 QQ 查询每个应用的现有绑定，选定应用只能由本人在私聊二次确认解除', async t => {
  const f = await fixture(t)
  const number = '123456789'
  for (const [appId, openid, nickname] of [['123', 'alice', '阿明'], ['456', 'other', '另一位用户']]) {
    f.store.observe(appId, { userOpenid: openid, sender: { nickname } })
    const ticket = await f.store.request({ appId, kind: 'user', targetOpenid: openid, requesterOpenid: openid, number })
    await f.store.approve(ticket.code, { actor: 'fixture' })
  }
  assert.ok((await f.send('#QQ绑定管理', f.owner)).buttons.some(b => b.input?.trim() === '#QQ查绑定'))
  const query = `#QQ查绑定 ${number}`
  const lookup = await f.send(query, f.owner)
  assert.match(lookup.text, /AppID 123 · 阿明\n最近活动 \d/)
  assert.match(lookup.text, /AppID 456 · 另一位用户\n最近活动 \d/)
  const open = lookup.buttons.find(b => b.callback?.startsWith('#QQ纠正绑定 123 ')).callback
  for (const cmd of [query, open]) {
    const denied = await f.send(cmd)
    assert.match(denied.text, /主人/)
    assert.doesNotMatch(denied.text, /阿明|123456789/)
  }
  const preview = await f.send(open, f.owner)
  assert.match(preview.text, /AppID 123 · 用户 阿明/)
  const confirm = preview.buttons.find(b => b.text === '确认解除').callback
  for (const other of [{ ...f.owner, isMaster: false }, { ...f.owner, qqbot: { appId: '123', userOpenid: 'different-owner' } },
    { ...f.owner, message_type: 'group', group_id: 'group-a' }]) {
    await f.send(confirm, other)
    assert.equal(f.store.reverse('123', 'user', number), 'alice')
  }
  assert.match((await f.send(confirm, f.owner)).text, /已解除QQ 123456789/)
  assert.equal(f.store.reverse('123', 'user', number), undefined)
  assert.equal(f.store.reverse('456', 'user', number), 'other')
  assert.equal(f.account.refreshes, 1)
  assert.match((await f.send(confirm, f.owner)).text, /已过期/)
  assert.match((await f.send(open, f.owner)).text, /已变化/)
  const legacy = await f.send(query, { ...f.onebot, isMaster: true })
  assert.match(legacy.text, /#QQ纠正绑定 456 other 123456789/)
  assert.match((await f.send('#QQ查绑定 234567890', f.owner)).text, /0 个绑定/)
  assert.match((await f.send('#QQ查绑定 xx', f.owner)).text, /请输入/)
})

test('旧的主人解除确认不会改动同一用户随后绑定的新号码', async t => {
  const f = await fixture(t)
  await f.send('#QQ绑定123456789')
  const [first] = f.store.pending('123')
  await f.send(`#QQ批准绑定 ${first.code}`, f.owner)
  const preview = await f.send('#QQ纠正绑定 123 alice 123456789', f.owner)
  const confirm = preview.buttons.find(b => b.text === '确认解除').callback
  const self = await f.send('#QQ解绑')
  await f.send(self.buttons.find(b => b.text === '确认解除').callback)
  await f.send('#QQ绑定234567890')
  const [second] = f.store.pending('123')
  await f.send(`#QQ批准绑定 ${second.code}`, f.owner)
  assert.match((await f.send(confirm, f.owner)).text, /已变化/)
  assert.equal(f.store.resolve('123', 'user', 'alice'), '234567890')
})

test('未具名群显示两位近期成员及群标识短尾，资料不足时说明如何补齐', async t => {
  const f = await fixture(t)
  const group = 'firstroom_ABCDEF'
  f.store.observe('123', { userOpenid: 'one', groupOpenid: group, sender: { nickname: '较早的人' }, group: { name: `qqbot_123_group_${group}` } })
  f.advance(10)
  f.store.observe('123', { userOpenid: 'two', groupOpenid: group, sender: { nickname: '第二位' } })
  f.advance(10)
  f.store.observe('123', { userOpenid: 'three', groupOpenid: group, sender: { card: '最新的群员' } })
  f.store.observe('123', { groupOpenid: 'other_123456' })
  const list = await f.send('#QQ群管理', f.owner)
  assert.ok(list.buttons.some(b => b.text === '最新的群员、第二位 · ABCDEF'))
  assert.ok(list.buttons.some(b => b.text.includes('未具名群 · 123456')))
  assert.doesNotMatch(list.text, /qqbot_123_group_/)
  assert.match((await f.send('#QQ查看群 123 other_123456', f.owner)).text, /熟悉的群员.*#QQ接入信息/)
  assert.doesNotMatch((await f.send(`#QQ查看群 123 ${group}`, f.owner)).text, /缺少可辨认/)
})

test('私聊核对资料中的昵称名片和群名始终为单行文字', async t => {
  const f = await fixture(t)
  f.store.observe('123', { userOpenid: 'alice', groupOpenid: 'group-a', sender: { nickname: '名字\u2028第二行',
    card: '<qqbot-at-everyone />' }, group: { name: '[CQ:at,qq=all] @全体' } })
  await f.send('#QQ绑定123456789')
  const [ticket] = f.store.pending('123')
  for (const owner of [f.owner, { ...f.onebot, isMaster: true }]) {
    const details = await f.send(`#QQ申请详情 ${ticket.code}`, owner)
    assert.match(details.text, /名字 第二行/)
    assert.match(details.text, /＜qqbot-at-everyone \/＞/)
    assert.match(details.text, /［CQ:at,qq=all］ ＠全体/)
    assert.doesNotMatch(details.text, /[<>\u2028]|\[CQ:|@全体/)
  }
})
