import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareIdentity } from '../lib/identity-migration.js'

const mainKey = id => `Yz:NoteUser:mainId:${id}`
const relationKey = id => `QQBot-Agent:identity:mainId:${id}`
const member = openid => `qqbot_123_member_${openid}`
const canonical = openid => `qqbot_123_c2c_${openid}`
const game = (uid, ...uids) => ({ uid, data: Object.fromEntries(uids.map(value => [value, { uid: value, type: 'reg' }])) })

function fixture(users = [], mainIds = {}) {
  const state = { users: new Map(users.map(row => [row.id, structuredClone(row)])), migrations: new Map() }
  const cleared = [], logs = [], redisData = new Map(), reads = []
  for (const [id, value] of Object.entries(mainIds)) redisData.set(mainKey(id), { value, ttl: -1 })
  let failMarker = false
  let failRedis = false
  let beforeEval
  function row(data, table, transaction) {
    return { ...structuredClone(data), async save() {
      const saved = Object.fromEntries(Object.entries(this).filter(([, value]) => typeof value !== 'function'))
      const destination = transaction || state
      destination[table].set(saved.id, structuredClone(saved))
    } }
  }
  class Database {
    static DataTypes = { STRING: 'string' }
    static Op = { like: Symbol.for('like') }
    models = {}
    define(name) {
      return this.models[name] = {
        async sync() {},
        async findByPk(id, { transaction }) { return transaction.migrations.get(id) },
        async create(data, { transaction }) {
          if (failMarker) throw new Error('synthetic marker failure')
          transaction.migrations.set(data.sourceId, structuredClone(data))
        },
      }
    }
    async transaction(callback) {
      const transaction = structuredClone(state)
      const result = await callback(transaction)
      state.users = transaction.users
      state.migrations = transaction.migrations
      return result
    }
  }
  const models = {
    sequelize: new Database(),
    UserDB: {
      async findAll() { return [...state.users.keys()].map(id => ({ id })) },
      async findByPk(id, { transaction }) {
        const data = transaction.users.get(id)
        return data && row(data, 'users', transaction)
      },
      build(data) {
        const built = row(data, 'users')
        built.save = async function ({ transaction }) {
          transaction.users.set(this.id, structuredClone(Object.fromEntries(Object.entries(this)
            .filter(([, value]) => typeof value !== 'function'))))
        }
        return built
      },
    },
    MysUserDB: { async findAll(options) {
      reads.push(options.attributes)
      assert.deepEqual(options.attributes, ['ltuid', 'uids'])
      return options.where.ltuid.map(ltuid => ({ ltuid, uids: ltuid === '200' ? { gs: ['ck-default'] } : {} }))
    } },
    NoteUser: class { constructor(id) { this.id = id } _delCache() { cleared.push(this.id) } },
  }
  const redis = {
    async *scanIterator({ MATCH }) {
      for (const key of redisData.keys()) if (key.startsWith(MATCH.slice(0, -1))) yield key
    },
    async get(key) { return redisData.get(key)?.value ?? null },
    async pTTL(key) { return redisData.get(key)?.ttl ?? -2 },
    async del(key) { redisData.delete(key) },
    async eval(_script, { keys, arguments: args }) {
      if (failRedis) throw new Error('synthetic Redis failure')
      const inject = beforeEval
      beforeEval = undefined
      await inject?.()
      const [source, target, index, marker] = keys
      const [sourceExpected, targetExpected, indexExpected, mode, main, children, destination, origin] = args
      const get = key => redisData.get(key)?.value || ''
      const completed = get(marker)
      if (completed) return completed === destination ? 0 : -3
      if (get(source) !== sourceExpected || get(target) !== targetExpected) return -1
      if (mode === 'copy') {
        if (get(index) !== indexExpected) return -2
        const ttl = redisData.get(keys[Number(origin) - 1])?.ttl ?? -2
        if (ttl !== -1 && ttl <= 0) return -1
        let indexTtl = redisData.get(index)?.ttl ?? -2
        if (indexTtl === -2) indexTtl = ttl
        redisData.set(index, { value: children, ttl: indexTtl >= 0 ? Math.max(1, indexTtl) : -1 })
        redisData.set(target, { value: main, ttl })
      } else if (mode === 'delete') {
        redisData.delete(target)
      }
      redisData.set(marker, { value: destination, ttl: -1 })
      return 1
    },
  }
  return { state, cleared, logs, redisData, reads, models, redis,
    failMarker(value) { failMarker = value },
    failRedis(value) { failRedis = value },
    beforeEval(callback) { beforeEval = callback },
    run(options = {}) { return prepareIdentity('123', { loadModels: async () => models,
      redis, log: (...entry) => logs.push(entry), ...options }) },
  }
}

test('合并原神和星铁绑定，保留默认 UID、CK 引用、旧行及其他 AppID', async () => {
  const source = { id: member('alice'), ltuids: '100,200', name: 'test',
    games: { gs: game('source-default', 'source-default'), sr: game('star', 'star') } }
  const current = { id: canonical('alice'), ltuids: '200,300',
    games: { gs: game('ck-default', 'existing'), sr: game('') } }
  const unrelated = { id: 'qqbot_999_member_alice', games: { gs: game('other', 'other') } }
  const f = fixture([source, current, unrelated])
  assert.deepEqual(await f.run(), new Set())
  const merged = f.state.users.get(canonical('alice'))
  assert.equal(merged.games.gs.uid, 'ck-default')
  assert.deepEqual(Object.keys(merged.games.gs.data).sort(), ['existing', 'source-default'])
  assert.equal(merged.games.sr.uid, 'star')
  assert.equal(merged.ltuids, '200,300,100')
  assert.equal(merged.name, 'test')
  assert.deepEqual(f.state.users.get(member('alice')), source)
  assert.deepEqual(f.state.users.get(unrelated.id), unrelated)
  assert.equal(f.state.migrations.size, 1)
  assert.deepEqual(f.cleared, [member('alice'), canonical('alice')])
})

test('重启不会从保留的旧档复活已删除 UID 或 CK 绑定', async () => {
  const f = fixture([{ id: member('alice'), ltuids: '100', games: { gs: game('old', 'old') } }])
  await f.run()
  const target = f.state.users.get(canonical('alice'))
  target.games.gs = game('new', 'new')
  target.ltuids = ''
  await f.run()
  assert.deepEqual(f.state.users.get(canonical('alice')), target)
  assert.equal(f.state.users.get(member('alice')).games.gs.uid, 'old')
  assert.equal(f.cleared.length, 4)
})

test('既有不同主账号阻止归并，保留关系和双方数据', async () => {
  const users = [{ id: member('alice'), games: { sr: game('star', 'star') } },
    { id: canonical('alice'), games: { gs: game('genshin', 'genshin') } }]
  const f = fixture(users, { [member('alice')]: '11111', [canonical('alice')]: '22222' })
  const before = structuredClone(f.redisData)
  assert.deepEqual(await f.run(), new Set(['alice']))
  assert.deepEqual([...f.state.users.values()], users)
  assert.deepEqual(f.redisData, before)
  assert.equal(f.state.migrations.size, 0)
  assert.equal(f.logs[0][0], 'warn')
})

test('无 genshin 数据库仍检查 Redis 冲突，并兼容单方主账号和剩余有效期', async () => {
  const f = fixture([], { [member('alice')]: '11111', [canonical('alice')]: '22222',
    [member('bob')]: '33333', ['qqbot_999_member_other']: '44444' })
  f.redisData.get(mainKey(member('bob'))).ttl = 120000
  f.redisData.set('Yz:NoteUser:subIds:33333', { value: JSON.stringify({ previous: 'true' }), ttl: -1 })
  assert.deepEqual(await f.run({ loadModels: async () => null }), new Set(['alice']))
  assert.deepEqual(f.redisData.get(mainKey(canonical('bob'))), { value: '33333', ttl: 120000 })
  assert.deepEqual(JSON.parse(await f.redis.get('Yz:NoteUser:subIds:33333')),
    { previous: 'true', [canonical('bob')]: 'true' })
  assert.equal(await f.redis.get(mainKey(canonical('alice'))), '22222')
  assert.equal(await f.redis.get('Yz:NoteUser:mainId:qqbot_999_c2c_other'), null)
})

test('事务失败回滚目标与标记，修复后可重试', async () => {
  const original = { id: member('alice'), games: { gs: game('uid', 'uid') } }
  const f = fixture([original])
  f.failMarker(true)
  await assert.rejects(f.run(), /synthetic marker failure/)
  assert.deepEqual([...f.state.users.values()], [original])
  assert.equal(f.state.migrations.size, 0)
  assert.deepEqual(f.cleared, [])
  f.failMarker(false)
  await f.run()
  assert.equal(f.state.users.get(canonical('alice')).games.gs.uid, 'uid')
  assert.equal(f.state.migrations.size, 1)
})

test('同一主账号不会冲突，无效默认 UID 使用合并后的有效绑定', async () => {
  const f = fixture([{ id: member('alice'), games: { gs: game('valid', 'valid') } },
    { id: canonical('alice'), games: { gs: game('missing') } }],
  { [member('alice')]: '11111', [canonical('alice')]: '11111' })
  assert.deepEqual(await f.run(), new Set())
  assert.equal(f.state.users.get(canonical('alice')).games.gs.uid, 'valid')
  assert.equal(await f.redis.get(mainKey(canonical('alice'))), '11111')
})

test('自身旧别名归一后不构成主账号冲突，也不留下自指向关系', async () => {
  const f = fixture([], { [member('alice')]: canonical('alice'), [canonical('alice')]: member('alice') })
  assert.deepEqual(await f.run({ loadModels: async () => null }), new Set())
  assert.equal(await f.redis.get(mainKey(canonical('alice'))), null)
})

test('关联目标发生冲突时，引用其不同场景的身份也保留分开', async () => {
  const f = fixture([], { [member('alice')]: member('bob'), [canonical('alice')]: canonical('bob'),
    [member('bob')]: '11111', [canonical('bob')]: '22222' })
  assert.deepEqual(await f.run({ loadModels: async () => null }), new Set(['bob', 'alice']))
})

test('genshin 存在但 Redis 尚未就绪时阻止迁移', async () => {
  const f = fixture([{ id: member('alice'), games: { gs: game('old', 'old') } }])
  await assert.rejects(f.run({ redis: null }), /Redis 已就绪/)
  assert.equal(f.state.migrations.size, 0)
})

test('升级后解除主账号绑定，重启不会从旧 member 关系恢复', async () => {
  const f = fixture([], { [member('alice')]: '11111' })
  const run = () => f.run({ loadModels: async () => null })
  await run()
  assert.equal(await f.redis.get(mainKey(canonical('alice'))), '11111')
  assert.deepEqual(f.redisData.get(relationKey(member('alice'))), { value: canonical('alice'), ttl: -1 })
  await f.redis.del(mainKey(canonical('alice')))
  assert.deepEqual(await run(), new Set())
  assert.equal(await f.redis.get(mainKey(canonical('alice'))), null)
})

test('升级后重新绑定主账号，重启尊重新关系且不会重新分裂', async () => {
  const f = fixture([], { [member('alice')]: '11111' })
  const run = () => f.run({ loadModels: async () => null })
  await run()
  f.redisData.set(mainKey(canonical('alice')), { value: '22222', ttl: 50000 })
  assert.deepEqual(await run(), new Set())
  assert.deepEqual(f.redisData.get(mainKey(canonical('alice'))), { value: '22222', ttl: 50000 })
  assert.equal(await f.redis.get(mainKey(member('alice'))), '11111')
})

test('Redis 事务失败不标记完成，下一次启动可重试', async () => {
  const f = fixture([], { [member('alice')]: '11111' })
  const run = () => f.run({ loadModels: async () => null })
  f.failRedis(true)
  await assert.rejects(run(), /synthetic Redis failure/)
  assert.equal(await f.redis.get(mainKey(canonical('alice'))), null)
  assert.equal(await f.redis.get(relationKey(member('alice'))), null)
  f.failRedis(false)
  await run()
  assert.equal(await f.redis.get(mainKey(canonical('alice'))), '11111')
  assert.equal(await f.redis.get(relationKey(member('alice'))), canonical('alice'))
})

test('迁移期间主账号关系改变时拒绝旧快照，保留新绑定且不写标记', async () => {
  for (const changed of [member('alice'), canonical('alice')]) {
    const f = fixture([], { [member('alice')]: '11111' })
    f.beforeEval(() => f.redisData.set(mainKey(changed), { value: '22222', ttl: -1 }))
    await assert.rejects(f.run({ loadModels: async () => null }), /迁移期间发生变化/)
    assert.equal(await f.redis.get(mainKey(changed)), '22222')
    assert.equal(await f.redis.get(relationKey(member('alice'))), null)
    assert.equal(await f.redis.get('Yz:NoteUser:subIds:11111'), null)
  }
})

test('迁移期间新增子用户时拒绝覆盖，重试保留其他子用户', async () => {
  const f = fixture([], { [member('alice')]: '11111' })
  const index = 'Yz:NoteUser:subIds:11111'
  f.beforeEval(() => f.redisData.set(index, { value: JSON.stringify({ another: 'true' }), ttl: 90000 }))
  const run = () => f.run({ loadModels: async () => null })
  await assert.rejects(run(), /迁移期间发生变化/)
  assert.equal(await f.redis.get(mainKey(canonical('alice'))), null)
  assert.equal(await f.redis.get(relationKey(member('alice'))), null)
  await run()
  assert.deepEqual(JSON.parse(await f.redis.get(index)), { another: 'true', [canonical('alice')]: 'true' })
  assert.equal(f.redisData.get(index).ttl, 90000)
})

test('复制绑定使用原子提交时的剩余 TTL，迁移标记永久保留', async () => {
  const f = fixture([], { [member('alice')]: '11111' })
  f.redisData.get(mainKey(member('alice'))).ttl = 120000
  f.beforeEval(() => { f.redisData.get(mainKey(member('alice'))).ttl = 90000 })
  await f.run({ loadModels: async () => null })
  assert.equal(f.redisData.get(mainKey(canonical('alice'))).ttl, 90000)
  assert.equal(f.redisData.get('Yz:NoteUser:subIds:11111').ttl, 90000)
  assert.equal(f.redisData.get(relationKey(member('alice'))).ttl, -1)
})
