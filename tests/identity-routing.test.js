import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { QQAccount } from '../lib/account.js'
import { IdentityStore } from '../lib/identity-store.js'
import { handleIdentity } from '../lib/identity-ui.js'

const qq = 12345678
const groupNumber = 23456789

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'qqbot-routing-'))
  const store = await IdentityStore.open(join(dir, 'identity.local.json'))
  t.after(async () => {
    try { await store.close() } finally { await rm(dir, { recursive: true, force: true }) }
  })
  const events = [], sends = [], recalls = []
  const host = { bots: {}, em(_type, event) { events.push(event) } }
  let seq = 0
  function account(appId) {
    const bot = new QQAccount(host, { id: 'QQBot-Agent' }, { appId,
      async send(payload) { sends.push(payload); return { id: `sent-${sends.length}` } },
      async recallMessage(target, id) { recalls.push({ target, id }) },
    }, { identityStore: store })
    host.bots[bot.uin] = bot
    bot.refreshIdentity()
    return bot
  }
  function receive(bot, user, content, group, extra = {}) {
    const previous = events.length
    bot.receive({ kind: group ? 'group' : 'c2c', messageId: `in-${++seq}`, content,
      author: { id: user, name: `昵称-${user}` }, ...(group && { groupOpenid: group }), ...extra })
    return events[previous]
  }
  async function command(bot, user, cmd) {
    const event = receive(bot, user, cmd)
    assert.equal(await handleIdentity({ ...event, msg: cmd, bot, isMaster: user === 'owner' }, host), true)
    return sends.at(-1)
  }
  function action(payload, prefix) {
    const cmd = payload.keyboard?.content.rows.flatMap(row => row.buttons)
      .map(button => button.action.data).find(data => data.startsWith(prefix))
    assert.ok(cmd, `菜单缺少 ${prefix}`)
    return cmd
  }
  async function bindUser(bot, user) {
    await command(bot, user, `#QQ绑定${qq}`)
    const list = await command(bot, 'owner', '#QQ绑定管理')
    const details = await command(bot, 'owner', action(list, '#QQ申请详情 '))
    const result = await command(bot, 'owner', action(details, '#QQ批准绑定 '))
    assert.match(result.markdown.content, new RegExp(`已绑定QQ ${qq}`))
  }
  async function bindGroup(bot, group) {
    const details = await command(bot, 'owner', `#QQ绑定群 ${bot.appId} ${group} ${groupNumber}`)
    const result = await command(bot, 'owner', action(details, '#QQ批准绑定 '))
    assert.match(result.markdown.content, new RegExp(`已绑定群号 ${groupNumber}`))
  }
  async function unbind(bot, user, cmd) {
    const query = await command(bot, user, cmd)
    const result = await command(bot, user, action(query, '#QQ确认解绑 '))
    assert.match(result.markdown.content, /已解除/)
  }
  return { account, receive, bindUser, bindGroup, unbind, sends, recalls }
}

test('绑定生效后普通事件、联系人和名单返回数字，平台收发与按钮授权使用原始 OpenID', async t => {
  const { account, receive, bindUser, bindGroup, sends } = await fixture(t)
  const bot = account('100')
  const early = receive(bot, 'alice', '群消息', 'home')
  await bindUser(bot, 'alice')
  await bindGroup(bot, 'home')
  const dm = receive(bot, 'alice', '私聊消息')
  const group = receive(bot, 'alice', '<@u> 你好', 'home', { mentions: [{ id: 'u', member_openid: 'alice' }] })
  assert.equal(dm.self_id, bot.uin)
  assert.equal(dm.user_id, qq)
  assert.equal(dm.friend.user_id, qq)
  assert.deepEqual(dm.qqbot, { appId: '100', userOpenid: 'alice', userId: 'qqbot_100_c2c_alice' })
  assert.deepEqual(group.qqbot, { ...dm.qqbot, groupOpenid: 'home', groupId: 'qqbot_100_group_home' })
  assert.equal(group.group_id, groupNumber)
  assert.equal(group.group.group_id, groupNumber)
  assert.equal(group.user_id, qq)
  assert.equal(group.sender.user_id, qq)
  assert.deepEqual(group.message[0], { type: 'at', qq })
  assert.equal(bot.fl.get(qq).user_id, qq)
  assert.equal(bot.gl.get(groupNumber).group_id, groupNumber)
  assert.equal(bot.gml.get(groupNumber).get(qq).user_id, qq)
  assert.equal(bot.fl.has(dm.qqbot.userId), false)
  assert.equal(bot.gl.has(group.qqbot.groupId), false)
  assert.equal(bot.gml.has(group.qqbot.groupId), false)
  assert.equal(early.group.getMemberMap().get(qq).user_id, qq)
  assert.equal(bot.pickGroup(String(groupNumber)).pickMember(String(qq)).user_id, qq)
  await bot.pickUser(String(qq)).sendMsg('私聊')
  assert.equal(sends.at(-1).target.targetId, 'alice')
  await bot.pickGroup(groupNumber).sendMsg([{ type: 'at', qq }, ' 看这里',
    { type: 'button', data: [[{ text: '仅本人', callback: '#查看', permission: [String(qq)] }]] }])
  const delivery = sends.at(-1)
  assert.deepEqual(delivery.target, { scope: 'group', targetId: 'home', msgId: undefined })
  assert.match(delivery.markdown.content, /<qqbot-at-user id="alice" \/>/)
  assert.deepEqual(delivery.keyboard.content.rows[0].buttons[0].action.permission, { type: 0, specify_user_ids: ['alice'] })
  const prior = sends.length
  const unknown = 34567890
  await assert.rejects(async () => bot.pickFriend(unknown).sendMsg('私聊'), /绑定/)
  await assert.rejects(async () => bot.pickGroup(unknown).sendMsg('群聊'), /绑定/)
  await assert.rejects(group.reply({ type: 'at', qq: unknown }), /绑定/)
  await assert.rejects(group.reply({ type: 'button', data: [[{ text: '指令', input: '#查看', permission: [unknown] }]] }), /绑定/)
  assert.equal(sends.length, prior)
})

test('QQ 号换绑后，旧私聊事件、联系人、撤回和引用都归原人，新的持号人不能读取原会话', async t => {
  const { account, receive, bindUser, unbind, sends, recalls } = await fixture(t)
  const bot = account('100')
  const originalMessage = { messageId: 'before-binding', msgIdx: 'idx-before' }
  receive(bot, 'alice', '旧私聊内容', undefined, originalMessage)
  await bindUser(bot, 'alice')
  assert.equal(receive(bot, 'alice', '旧私聊内容', undefined, originalMessage), undefined)
  const old = receive(bot, 'alice', '引用旧消息', undefined, { refMsgIdx: 'idx-before' })
  assert.equal(old.source.message_id, 'before-binding')
  assert.equal(old.source.user_id, qq)
  const held = bot.pickFriend(qq)
  await unbind(bot, 'alice', '#QQ解绑')
  assert.ok(!bot.fl.has(qq) && bot.fl.has(old.qqbot.userId))
  await held.sendMsg('解除期间的回复')
  assert.equal(sends.at(-1).target.targetId, 'alice')
  await bindUser(bot, 'bob')
  const next = receive(bot, 'bob', '尝试引用', undefined, { refMsgIdx: 'idx-before' })
  assert.equal(next.user_id, qq)
  assert.equal(next.source, undefined)
  assert.equal(next.friend.getMsg('before-binding'), undefined)
  assert.equal(next.friend.getChatHistory().some(row => row.raw_message === '旧私聊内容'), false)
  assert.equal(held.getMsg('before-binding').user_id, old.qqbot.userId)
  assert.equal(old.friend.getMsg('before-binding').raw_message, '旧私聊内容')
  await old.reply([{ type: 'reply', id: 'before-binding' }, '回复旧消息'])
  assert.deepEqual(sends.at(-1).target, { scope: 'c2c', targetId: 'alice', msgId: old.message_id })
  assert.deepEqual(sends.at(-1).messageReference, { message_id: 'idx-before' })
  await held.recallMsg('message-from-alice')
  assert.deepEqual(recalls.at(-1), { target: { scope: 'c2c', targetId: 'alice' }, id: 'message-from-alice' })
  await bot.pickFriend(qq).sendMsg('当前持号人')
  assert.equal(sends.at(-1).target.targetId, 'bob')
  assert.equal(receive(bot, 'alice', '旧私聊内容', undefined, originalMessage), undefined)
  const independent = receive(bot, 'bob', '新私聊内容', undefined, originalMessage)
  assert.equal(independent.friend.getMsg('before-binding').raw_message, '新私聊内容')
})

test('群号换绑后，旧群对象仍能回复原群、查询原群成员，另一个群不能读到旧群历史', async t => {
  const { account, receive, bindGroup, unbind, sends } = await fixture(t)
  const bot = account('100')
  const originalMessage = { messageId: 'old-group-id', msgIdx: 'old-group-ref' }
  receive(bot, 'alice', '旧群内容', 'first', originalMessage)
  await bindGroup(bot, 'first')
  assert.equal(receive(bot, 'alice', '旧群内容', 'first', originalMessage), undefined)
  const old = receive(bot, 'alice', '引用旧群消息', 'first', { refMsgIdx: 'old-group-ref' })
  const held = bot.pickGroup(groupNumber)
  assert.equal(old.source.raw_message, '旧群内容')
  await unbind(bot, 'owner', '#QQ解绑群 100 first')
  receive(bot, 'bob', '新群内容', 'second')
  await bindGroup(bot, 'second')
  const next = receive(bot, 'bob', '尝试引用', 'second', { refMsgIdx: 'old-group-ref' })
  assert.equal(next.group_id, groupNumber)
  assert.equal(next.source, undefined)
  assert.equal(next.group.getMsg('old-group-id'), undefined)
  assert.equal(next.group.getChatHistory().some(row => row.raw_message === '旧群内容'), false)
  assert.ok(held.getMemberMap().has(old.user_id))
  assert.equal(held.getMemberMap().has(next.user_id), false)
  assert.equal((await held.getInfo()).group_id, old.qqbot.groupId)
  assert.equal(held.getMsg('old-group-id').raw_message, '旧群内容')
  await old.reply([{ type: 'reply', id: 'old-group-id' }, '回复旧群消息'])
  assert.deepEqual(sends.at(-1).target, { scope: 'group', targetId: 'first', msgId: old.message_id })
  assert.deepEqual(sends.at(-1).messageReference, { message_id: 'old-group-ref' })
  await held.sendMsg('主动发送给旧群')
  assert.equal(sends.at(-1).target.targetId, 'first')
  await bot.pickGroup(groupNumber).sendMsg('主动发送给新群')
  assert.equal(sends.at(-1).target.targetId, 'second')
  assert.equal(receive(bot, 'alice', '旧群内容', 'first', originalMessage), undefined)
  assert.equal(receive(bot, 'bob', '重用消息标识', 'second', originalMessage).group_id, groupNumber)
})

test('多个 AppID 共用身份文件时，相同 OpenID 的号码和最近会话仍相互隔离', async t => {
  const { account, receive, bindUser, bindGroup, sends } = await fixture(t)
  const bot = account('100'), other = account('200')
  receive(bot, 'alice', '第一账号群消息', 'first')
  await bindUser(bot, 'alice')
  await bindGroup(bot, 'first')
  other.refreshIdentity()
  const event = receive(other, 'alice', '第二账号群消息', 'first')
  assert.equal(event.user_id, 'qqbot_200_c2c_alice')
  assert.equal(event.group_id, 'qqbot_200_group_first')
  assert.equal(event.group.getChatHistory().some(row => row.raw_message === '第一账号群消息'), false)
  await assert.rejects(async () => other.pickFriend(qq).sendMsg('私聊'), /绑定/)
  await assert.rejects(async () => other.pickGroup(groupNumber).sendMsg('群聊'), /绑定/)
  await assert.rejects(async () => bot.pickFriend(event.qqbot.userId).sendMsg('其他应用'), /OpenID/)
  await event.reply('成功')
  assert.equal(sends.at(-1).target.targetId, 'first')
})

test('换绑时正在处理的群回复固定原发言者与原 @ 对象，主动发送使用当前绑定', async t => {
  const { account, receive, bindUser, unbind, sends } = await fixture(t)
  const bot = account('100')
  await bindUser(bot, 'alice')
  const speaker = receive(bot, 'alice', '自己的面板', 'first')
  const mention = receive(bot, 'carol', '看 <@u> 的面板', 'first', { mentions: [{ id: 'u', member_openid: 'alice' }] })
  await unbind(bot, 'alice', '#QQ解绑')
  await bindUser(bot, 'bob')

  const restricted = user => [{ type: 'at', qq: user }, { type: 'button', data: [[
    { text: '本人操作', callback: '#查看', permission: [user] },
  ]] }]
  const deliveryRecipient = result => [result.markdown.content,
    result.keyboard.content.rows[0].buttons[0].action.permission.specify_user_ids]
  await speaker.reply(restricted(speaker.user_id))
  assert.deepEqual(deliveryRecipient(sends.at(-1)), ['<qqbot-at-user id="alice" />', ['alice']])
  await mention.reply(restricted(mention.message.find(part => part.type === 'at').qq))
  assert.deepEqual(deliveryRecipient(sends.at(-1)), ['<qqbot-at-user id="alice" />', ['alice']])
  await bot.pickGroup(speaker.group_id).sendMsg(restricted(qq))
  assert.deepEqual(deliveryRecipient(sends.at(-1)), ['<qqbot-at-user id="bob" />', ['bob']])
})

test('提前保存的未绑定数字联系人即使该号码后来获批，仍拒绝发送和撤回', async t => {
  const { account, bindUser, sends, recalls } = await fixture(t)
  const bot = account('100')
  const unknown = bot.pickFriend(qq)
  await bindUser(bot, 'alice')
  const prior = sends.length
  const results = await Promise.allSettled([
    Promise.resolve().then(() => unknown.sendMsg('旧对象发送')),
    Promise.resolve().then(() => unknown.recallMsg('test-message-id')),
  ])
  assert.deepEqual(results.map(result => result.status), ['rejected', 'rejected'])
  assert.equal(sends.length, prior)
  assert.equal(recalls.length, 0)
  await bot.pickFriend(qq).sendMsg('重新查找后发送')
  assert.equal(sends.at(-1).target.targetId, 'alice')
})
