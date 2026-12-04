import test from 'node:test'
import assert from 'node:assert/strict'
import { senderInfo, groupInfo, createGroupInfoLoader } from '../lib/profile.js'

test('群消息保留官方昵称、群名片、头像、角色及关联标识', () => {
  const info = senderInfo({ kind: 'group', author: { name: '昵称' }, raw: { author: {
    username: '原始昵称', member_nickname: '群名片', user_avatar: 'https://example.org/avatar',
    member_role: 'owner', union_openid: 'union-alice',
  } } }, 'alice')
  assert.deepEqual(info, {
    user_id: 'alice', nickname: '昵称', card: '群名片', avatar: 'https://example.org/avatar',
    union_openid: 'union-alice', role: 'owner', member_role: 'owner', is_owner: true, is_admin: true,
  })
  assert.equal(senderInfo({ kind: 'c2c', raw: { author: { username: '私聊昵称' } } }, 'alice').nickname, '私聊昵称')
  assert.equal(senderInfo({ kind: 'c2c' }, 'alice').nickname, 'alice')
})

test('只采用官方群角色枚举，未知值与私聊均不产生群管理权限', () => {
  for (const memberRole of ['admin', 'member', 'administrator', 'ADMIN', 2, true, undefined]) {
    const info = senderInfo({ kind: 'group', raw: { author: { member_role: memberRole } } }, 'alice')
    assert.equal(info.is_admin, memberRole === 'admin')
    assert.equal(info.is_owner, false)
    assert.equal(info.role, ['admin', 'member'].includes(memberRole) ? memberRole : undefined)
  }
  const privateInfo = senderInfo({ kind: 'c2c', raw: { author: {
    member_role: 'owner', member_nickname: '旧群名片',
  } } }, 'alice')
  assert.equal(privateInfo.is_admin, false)
  assert.equal(privateInfo.is_owner, false)
  assert.equal(privateInfo.card, undefined)
})

test('群名采用实际群字段并保留缓存，发言者昵称不充当群名', () => {
  const previous = { group_id: 'group', group_name: '已知群名', member_count: 10 }
  assert.deepEqual(groupInfo({ raw: { author: { username: '昵称' } } }, 'group', previous), previous)
  assert.equal(groupInfo({ author: { name: '昵称' } }, 'group').group_name, 'group')
  assert.deepEqual(groupInfo({ raw: { group_name: '新群名', group_member_num: 0,
    union_group_openid: 'union-group' } }, 'group', previous), {
    group_id: 'group', group_name: '新群名', member_count: 0, group_member_num: 0,
    union_group_openid: 'union-group',
  })
  assert.equal(previous.group_name, '已知群名')
})

test('群资料通过 SDK API 查询，同一群并发合并并按有效期刷新', async () => {
  let time = 0, calls = 0, finish
  const sdk = { api: { get(path) {
    calls++
    assert.equal(path, '/v2/groups/open-group/info')
    return new Promise(resolve => { finish = resolve })
  } } }
  const load = createGroupInfoLoader(sdk, { now: () => time, ttlMs: 100 })
  const first = load('open-group', 'group', { group_name: '旧名' })
  const second = load('open-group', 'group')
  assert.equal(calls, 1)
  finish({ group_openid: 'open-group', group_name: '实际群名', group_member_num: 12 })
  assert.equal((await first).group_name, '实际群名')
  assert.deepEqual(await second, await load('open-group', 'group'))
  assert.equal(calls, 1)
  time = 100
  const refreshed = load('open-group', 'group')
  finish({ group_name: '新群名' })
  assert.equal((await refreshed).group_name, '新群名')
  assert.equal(calls, 2)
})

test('无权限、异常及无效响应保留已知资料并短时缓存，随后可恢复', async () => {
  let time = 0, calls = 0
  const responses = [new Error('no permission'), {}, { group_name: '别的群', group_openid: 'other' }, { group_name: '恢复' }]
  const load = createGroupInfoLoader({ api: { async get() {
    calls++
    const result = responses.shift()
    if (result instanceof Error) throw result
    return result
  } } }, { now: () => time, retryMs: 10 })
  for (let attempt = 0; attempt < 3; attempt++) {
    const info = await load('open-group', 'group', { group_name: '已知群名' })
    assert.equal(info.group_name, '已知群名')
    await load('open-group', 'group')
    assert.equal(calls, attempt + 1)
    time += 10
  }
  assert.equal((await load('open-group', 'group')).group_name, '恢复')
  assert.equal(calls, 4)
})

test('每个账号及群分别缓存，缺少 SDK API 时返回已有资料', async () => {
  const calls = []
  const sdk = { api: { async get(path) { calls.push(path); return { group_name: path } } } }
  const first = createGroupInfoLoader(sdk)
  const second = createGroupInfoLoader(sdk)
  await first('a', 'group-a')
  await first('b', 'group-b')
  await second('a', 'group-a')
  assert.equal(calls.length, 3)
  assert.deepEqual(await createGroupInfoLoader({})('a', 'group-a', { group_name: '已知' }),
    { group_id: 'group-a', group_name: '已知' })
  await assert.rejects(first('../wrong', 'group-a'), /有效的群 OpenID/)
})

test('群资料缓存最多保留 1024 个群，淘汰后按需重新获取', async () => {
  let calls = 0
  const load = createGroupInfoLoader({ api: { async get() {
    calls++
    return { group_name: '群' }
  } } })
  for (let index = 0; index < 1025; index++) await load(`group-${index}`, `group-${index}`)
  await load('group-1024', 'group-1024')
  assert.equal(calls, 1025)
  await load('group-0', 'group-0')
  assert.equal(calls, 1026)
})
