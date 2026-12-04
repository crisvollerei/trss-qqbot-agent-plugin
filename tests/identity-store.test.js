import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { IdentityStore } from '../lib/identity-store.js'

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'qqbot-identities-'))
  const file = join(directory, 'identity.local.json')
  let now = 1000
  const store = await IdentityStore.open(file, { now: () => now, debounceMs: 60000 })
  t.after(async () => { await store.close(); await rm(directory, { recursive: true, force: true }) })
  const request = (targetOpenid = 'alice', number = '123456', appId = '123', kind = 'user') =>
    store.request({ appId, kind, targetOpenid, requesterOpenid: kind === 'user' ? targetOpenid : 'alice', number })
  return { store, directory, file, request, now(value) { now = value } }
}

test('用户和群号双向映射持久化，账号隔离且返回记录不可修改内部状态', async t => {
  const f = await fixture(t)
  assert.equal(await IdentityStore.open(f.file), f.store)
  const ticket = await f.request()
  assert.match(ticket.code, /^[a-f0-9]{24}$/)
  ticket.number = '999999'
  const approved = await f.store.approve(ticket.code, { actor: 'bot:master', expectedNumber: '123456', expectedKind: 'user' })
  assert.equal(approved.status, 'approved')
  assert.equal(f.store.resolve('123', 'user', 'alice'), '123456')
  assert.equal(f.store.reverse('123', 'user', '123456'), 'alice')
  const mappings = f.store.mappings('123')
  mappings.users.alice = '999999'
  assert.equal(f.store.resolve('123', 'user', 'alice'), '123456')
  const group = await f.request('room', '123456', '123', 'group')
  await f.store.approve(group.code, { actor: 'bot:master' })
  const other = await f.request('bob', '123456', '456')
  await f.store.approve(other.code, { actor: 'bot:master' })
  await f.store.close()
  const reopened = await IdentityStore.open(f.file)
  assert.equal(reopened.resolve('123', 'user', 'alice'), '123456')
  assert.equal(reopened.resolve('123', 'group', 'room'), '123456')
  assert.equal(reopened.resolve('456', 'user', 'bob'), '123456')
  await reopened.close()
  assert.equal(JSON.parse(await readFile(f.file, 'utf8')).version, 1)
})

test('同一号码的并发批准仅成功一次，重复申请及批准幂等', async t => {
  const f = await fixture(t)
  const alice = await f.request()
  assert.equal((await f.request()).code, alice.code)
  const bob = await f.request('bob')
  const results = await Promise.allSettled([alice, bob].map(ticket => f.store.approve(ticket.code, { actor: 'owner' })))
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(f.store.reverse('123', 'user', '123456'), 'alice')
  assert.equal((await f.store.approve(alice.code, { actor: 'owner' })).status, 'approved')
  assert.equal((await f.request()).code, alice.code)
  await assert.rejects(f.request('alice', '654321'), /先解除/)
})

test('确认类型及号码、本人取消、过期和已处理申请均有约束', async t => {
  const f = await fixture(t)
  const ticket = await f.request()
  await assert.rejects(f.store.approve(ticket.code, { actor: 'owner', expectedNumber: '654321' }), /变化/)
  await assert.rejects(f.store.approve(ticket.code, { actor: 'owner', expectedKind: 'group' }), /变化/)
  await assert.rejects(f.store.cancel(ticket.code, { actor: 'other', requesterOpenid: 'bob' }), /自己/)
  await f.store.cancel(ticket.code, { actor: 'alice', requesterOpenid: 'alice' })
  await assert.rejects(f.store.approve(ticket.code, { actor: 'owner' }), /已处理/)
  const next = await f.request()
  f.now(next.expiresAt)
  assert.equal(f.store.ticket(next.code).status, 'expired')
  assert.equal(f.store.pending().length, 0)
  await assert.rejects(f.store.approve(next.code, { actor: 'owner' }), /过期/)
  assert.equal(f.store.resolve('123', 'user', 'alice'), undefined)
})

test('解绑比对当前号码，批准旧申请重放不能恢复绑定', async t => {
  const f = await fixture(t)
  const ticket = await f.request()
  await f.store.approve(ticket.code, { actor: 'owner' })
  await assert.rejects(f.store.unbind('123', 'user', 'alice', { actor: 'owner', expectedNumber: '654321' }), /变化/)
  await f.store.unbind('123', 'user', 'alice', { actor: 'owner', expectedNumber: '123456' })
  await assert.rejects(f.store.approve(ticket.code, { actor: 'owner' }), /已处理/)
  const next = await f.request('alice', '654321')
  await f.store.approve(next.code, { actor: 'owner' })
  assert.equal(f.store.resolve('123', 'user', 'alice'), '654321')
  assert.equal(f.store.reverse('123', 'user', '123456'), undefined)
})

test('文件写入失败时映射内存不生效，恢复后可重试', async t => {
  const f = await fixture(t)
  const ticket = await f.request()
  const moved = `${f.directory}-moved`
  await rename(f.directory, moved)
  try {
    await assert.rejects(f.store.approve(ticket.code, { actor: 'owner' }))
    assert.equal(f.store.resolve('123', 'user', 'alice'), undefined)
    assert.equal(f.store.ticket(ticket.code).status, 'pending')
  } finally { await rename(moved, f.directory) }
  await f.store.approve(ticket.code, { actor: 'owner' })
  assert.equal(f.store.resolve('123', 'user', 'alice'), '123456')
})

test('群核对资料只保存选定字段并限量，发言者按近期排序且可跨重启查询', async t => {
  const f = await fixture(t)
  for (let i = 0; i < 105; i++) {
    f.now(i + 1)
    f.store.observe('123', { userOpenid: `u${i}`, groupOpenid: 'room',
      sender: { nickname: 'n'.repeat(100), card: '群名片\n第二行', role: 'admin', rawMessage: 'private conversation' },
      group: { group_name: '群名', member_count: 300 } })
  }
  const info = f.store.getGroup('123', 'room')
  assert.equal(info.name, '群名')
  assert.equal(info.memberCount, 300)
  assert.equal(info.members.length, 100)
  assert.equal(info.members[0].openid, 'u104')
  assert.equal(info.members[0].nickname.length, 80)
  assert.equal(info.members[0].card, '群名片 第二行')
  info.members[0].nickname = 'tampered'
  assert.notEqual(f.store.getGroup('123', 'room').members[0].nickname, 'tampered')
  const ticket = await f.request('u104')
  await f.store.approve(ticket.code, { actor: 'owner' })
  assert.equal(f.store.getGroup('123', 'room').members[0].number, '123456')
  await f.store.flush()
  const raw = await readFile(f.file, 'utf8')
  assert.doesNotMatch(raw, /private conversation|rawMessage/)
  await f.store.close()
  const reopened = await IdentityStore.open(f.file)
  assert.equal(reopened.listGroups('123')[0].members[0].openid, 'u104')
  await reopened.close()
})

test('待处理请求有上限，非法身份和损坏映射文件明确拒绝', async t => {
  const f = await fixture(t)
  for (let i = 0; i < 100; i++) await f.request(`user${i}`, String(100000 + i))
  await assert.rejects(f.request('overflow', '999999'), /上限/)
  assert.throws(() => f.store.resolve('123', 'user', '__proto__'), /格式/)
  assert.throws(() => f.store.request({ appId: '123', kind: 'user', requesterOpenid: 'bob', targetOpenid: 'alice', number: '123456' }), /本人/)
  assert.throws(() => f.request('alice', '001234'), /有效/)
  const file = join(f.directory, 'broken.json')
  await writeFile(file, JSON.stringify({ version: 1, tickets: {}, accounts: { 123: { users: { alice: '123456', bob: '123456' }, groups: {} } } }))
  await assert.rejects(IdentityStore.open(file), /无法读取/)
})

test('绑定保存期间的新群资料仍会落盘，观察群数量有界', async t => {
  const f = await fixture(t)
  const pending = f.request()
  await Promise.resolve()
  f.store.observe('123', { userOpenid: 'alice', groupOpenid: 'room', sender: { nickname: '后来收到的昵称' } })
  await pending
  await f.store.flush()
  assert.equal(JSON.parse(await readFile(f.file, 'utf8')).observations['123'].groups.room.members.alice.nickname, '后来收到的昵称')
  for (let index = 0; index < 1025; index++) {
    f.now(index + 2000)
    f.store.observe('123', { groupOpenid: `group${index}`, group: { name: `群${index}` } })
  }
  const groups = f.store.listGroups('123')
  assert.equal(groups.length, 1024)
  assert.equal(groups[0].openid, 'group1024')
  assert.equal(f.store.getGroup('123', 'room'), undefined)
})

test('身份回退值不充当昵称，已知昵称与群名片可继续展示', async t => {
  const f = await fixture(t)
  f.store.observe('123', { userOpenid: 'alice', groupOpenid: 'room',
    sender: { user_id: 'qqbot_123_c2c_alice', nickname: 'qqbot_123_c2c_alice', card: '真实群名片' } })
  assert.equal(f.store.getUser('123', 'alice').nickname, undefined)
  assert.equal(f.store.getGroup('123', 'room').members[0].card, '真实群名片')
  f.store.observe('123', { userOpenid: 'alice', sender: { nickname: '真实昵称' } })
  f.store.observe('123', { userOpenid: 'alice', sender: { user_id: 123456, nickname: '123456' } })
  assert.equal(f.store.getUser('123', 'alice').nickname, '真实昵称')
})

test('群名忽略会话标识，保留实收群名并在载入旧文件时清除占位', async t => {
  const f = await fixture(t)
  const groupOpenid = 'room'
  const fallback = 'qqbot_123_group_room'
  const observe = group => f.store.observe('123', { groupOpenid, group })
  observe({ group_name: fallback })
  assert.equal(f.store.getGroup('123', groupOpenid).name, undefined)
  observe({ group_name: '群名' })
  observe({ group_name: '123456', group_id: 123456 })
  observe({ group_name: fallback, group_id: fallback })
  assert.equal(f.store.getGroup('123', groupOpenid).name, '群名')
  await f.store.close()
  const oldFile = JSON.parse(await readFile(f.file, 'utf8'))
  oldFile.observations['123'].groups.room.name = fallback
  await writeFile(f.file, JSON.stringify(oldFile))
  const reopened = await IdentityStore.open(f.file)
  try {
    assert.equal(reopened.getGroup('123', groupOpenid).name, undefined)
  } finally { await reopened.close() }
})

test('与对象方法同名的 OpenID 仅访问实际观察与批准的身份', async t => {
  const f = await fixture(t)
  await f.request('alice')
  f.store.observe('123', { userOpenid: 'alice', groupOpenid: 'room' })
  assert.equal(f.store.getGroup('123', 'valueOf'), undefined)
  assert.equal(f.store.getUser('123', 'toString'), undefined)
  assert.equal(f.store.resolve('123', 'user', 'toString'), undefined)
  f.store.observe('123', { userOpenid: 'toString', groupOpenid: 'valueOf', sender: { nickname: '测试' } })
  const user = await f.request('toString', '333333')
  await f.store.approve(user.code, { actor: 'owner' })
  const group = await f.request('valueOf', '444444', '123', 'group')
  await f.store.approve(group.code, { actor: 'owner' })
  assert.equal(f.store.getUser('123', 'toString').number, '333333')
  assert.equal(f.store.getGroup('123', 'valueOf').members[0].nickname, '测试')
  await f.store.close()
  const reopened = await IdentityStore.open(f.file)
  try {
    assert.equal(reopened.resolve('123', 'group', 'valueOf'), '444444')
    await reopened.unbind('123', 'user', 'toString', { actor: 'owner' })
    assert.equal(reopened.resolve('123', 'user', 'toString'), undefined)
  } finally { await reopened.close() }
})

test('关闭排空已受理操作，同路径并发打开等待新实例且保留最终资料', async t => {
  const f = await fixture(t)
  const requested = f.request()
  await Promise.resolve()
  f.store.observe('123', { userOpenid: 'alice', sender: { nickname: '关闭前资料' } })
  const closing = f.store.close()
  const reopening = IdentityStore.open(f.file)
  f.store.observe('123', { userOpenid: 'alice', sender: { nickname: '关闭后忽略' } })
  await assert.rejects(f.request('bob', '654321'), /已关闭/)
  const ticket = await requested
  await closing
  const reopened = await reopening
  assert.notEqual(reopened, f.store)
  assert.equal(reopened.ticket(ticket.code).number, '123456')
  assert.equal(reopened.getUser('123', 'alice').nickname, '关闭前资料')
  await f.store.close()
  assert.equal(await IdentityStore.open(f.file), reopened)
  await reopened.close()
})
