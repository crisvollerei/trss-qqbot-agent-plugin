import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { normalizeIdentityConfig, identityConfig } from '../lib/identity-config.js'

test('旧主人与黑白名单按本账号的用户别名兼容，清除派生权限缓存', () => {
  const cfg = {
    master: ['qqbot_123:qqbot_123_member_a', 'qqbot_123:qqbot_123_c2c_a', 'other:qqbot_123_member_a'],
    masterQQ: 'qqbot_123_member_a', blackUser: ['qqbot_123_member_b', 12345],
    whiteUser: ['qqbot_456_member_a', 'qqbot_123_member_locked'], masters: { stale: true }, masterQQs: ['stale'],
  }
  normalizeIdentityConfig(cfg, '123', new Set(['locked']))
  assert.deepEqual(cfg.master, ['qqbot_123:qqbot_123_c2c_a', 'other:qqbot_123_member_a'])
  assert.deepEqual(cfg.masterQQ, ['qqbot_123_c2c_a'])
  assert.deepEqual(cfg.blackUser, ['qqbot_123_c2c_b', 12345])
  assert.deepEqual(cfg.whiteUser, ['qqbot_456_member_a', 'qqbot_123_member_locked'])
  assert.equal(cfg.masters, undefined)
  assert.equal(cfg.masterQQs, undefined)
  cfg.masters = { qqbot_123: ['qqbot_123_c2c_a'] }
  normalizeIdentityConfig(cfg, '123')
  assert.deepEqual(cfg.masters, { qqbot_123: ['qqbot_123_c2c_a'] })
})

test('配置重载后仍生效，其他账号及格式错误的值保留原状', () => {
  const raw = { master: 'qqbot_456:qqbot_123_member_a', whiteUser: ['qqbot_123_member_', 'qqbot_123_member_a'] }
  for (let i = 0; i < 2; i++) {
    const cfg = structuredClone(raw)
    normalizeIdentityConfig(cfg, '123')
    assert.equal(cfg.master, raw.master)
    assert.deepEqual(cfg.whiteUser, ['qqbot_123_member_', 'qqbot_123_c2c_a'])
  }
})

test('继承默认主人配置时也清除框架存放在用户配置中的派生缓存', () => {
  const defaults = { master: ['qqbot_123:qqbot_123_member_a'], masterQQ: ['qqbot_123_member_a'] }
  const userConfig = { masters: { qqbot_123: ['qqbot_123_member_a'] }, masterQQs: ['qqbot_123_member_a'] }
  normalizeIdentityConfig(defaults, '123', new Set(), userConfig)
  assert.deepEqual(userConfig, {})
  assert.deepEqual(defaults.master, ['qqbot_123:qqbot_123_c2c_a'])
  assert.deepEqual(defaults.masterQQ, ['qqbot_123_c2c_a'])
})

test('绑定、解绑与改绑从原始配置重算，撤回旧 QQ 的派生授权', () => {
  const config = {
    master: ['qqbot_123:qqbot_123_member_a'], masterQQ: ['qqbot_123_c2c_a'],
    whiteUser: ['qqbot_123_c2c_a', '12345'], blackUser: ['qqbot_123_member_a'],
    whiteGroup: ['qqbot_123_group_g'], blackGroup: ['qqbot_123_group_other', '33333'],
  }
  let qq, group
  const mapping = {
    user: value => value === 'qqbot_123_c2c_a' ? qq : undefined,
    group: value => value === 'qqbot_123_group_g' ? group : undefined,
  }
  const prepare = () => normalizeIdentityConfig(config, '123', new Set(), config, mapping)
  prepare()
  assert.deepEqual(config.master, ['qqbot_123:qqbot_123_c2c_a'])
  qq = '12345'; group = '67890'
  prepare()
  assert.deepEqual(config.master, ['qqbot_123:12345'])
  assert.deepEqual(config.masterQQ, [12345])
  assert.deepEqual(config.whiteUser, [12345])
  assert.deepEqual(config.blackUser, [12345])
  assert.deepEqual(config.whiteGroup, [67890])
  assert.deepEqual(config.blackGroup, ['qqbot_123_group_other', 33333])
  config.masters = { qqbot_123: ['12345'] }
  config.masterQQs = [12345]
  qq = undefined; group = undefined
  prepare()
  assert.deepEqual(config.master, ['qqbot_123:qqbot_123_c2c_a'])
  assert.deepEqual(config.masterQQ, ['qqbot_123_c2c_a'])
  assert.deepEqual(config.whiteUser, ['qqbot_123_c2c_a', 12345])
  assert.deepEqual(config.whiteGroup, ['qqbot_123_group_g'])
  assert.equal(config.masters, undefined)
  assert.equal(config.masterQQs, undefined)
  qq = '98765'; group = '54321'
  prepare()
  assert.deepEqual(config.master, ['qqbot_123:98765'])
  assert.deepEqual(config.whiteGroup, [54321])
})

test('配置手动换引用、原地修改及删除时接受新基线，清除旧权限缓存', () => {
  const config = { master: ['qqbot_123:qqbot_123_c2c_a'], whiteUser: ['qqbot_123_c2c_a'] }
  const mapping = { user: value => value === 'qqbot_123_c2c_a' ? '12345' : undefined }
  const prepare = () => normalizeIdentityConfig(config, '123', new Set(), config, mapping)
  prepare()
  config.master = ['qqbot_123:99999']
  config.masters = { qqbot_123: ['12345'] }
  config.whiteUser.push('66666')
  prepare()
  assert.deepEqual(config.master, ['qqbot_123:99999'])
  assert.equal(config.masters, undefined)
  assert.deepEqual(config.whiteUser, [12345, 66666])
  config.masters = { qqbot_123: ['99999'] }
  delete config.master
  prepare()
  assert.equal(config.master, undefined)
  assert.equal(config.masters, undefined)
})

test('两个官方账号对同一配置对象规范化时保留各自可撤销的原值', () => {
  const config = { master: ['qqbot_123:qqbot_123_member_a', 'qqbot_456:qqbot_456_member_b'] }
  let first = '11111'
  const mapping = { user: () => first }
  normalizeIdentityConfig(config, '123', new Set(), config, mapping)
  normalizeIdentityConfig(config, '456', new Set(), config, { user: () => '22222' })
  assert.deepEqual(config.master, ['qqbot_123:11111', 'qqbot_456:22222'])
  first = undefined
  normalizeIdentityConfig(config, '123', new Set(), config, mapping)
  assert.deepEqual(config.master, ['qqbot_123:qqbot_123_c2c_a', 'qqbot_456:22222'])
})

test('原地增删其他成员后解绑同时撤回数字主人与白名单，保留手动增删及显式数字', () => {
  const user = 'qqbot_123_c2c_a'
  const master = `qqbot_123:${user}`
  const cfg = { master: [master, 'other:22222'], masterQQ: [user], whiteUser: [user, '33333'],
    blackUser: [user, '11111'], whiteGroup: ['qqbot_123_group_g'] }
  let bound = true
  const prepare = () => normalizeIdentityConfig(cfg, '123', new Set(), cfg, {
    user: () => bound ? '11111' : undefined, group: () => bound ? '44444' : undefined,
  })
  prepare()
  cfg.master.pop()
  cfg.master.push('other:55555')
  cfg.masterQQ.push(55555)
  cfg.whiteUser.splice(1, 1, 55555)
  cfg.blackUser.unshift(55555)
  cfg.whiteGroup.push(66666)
  cfg.masters = { qqbot_123: ['11111'] }; cfg.masterQQs = [11111]
  // Exercise an intervening binding change before the framework reads the edited arrays again.
  bound = false
  prepare()
  assert.deepEqual(cfg.master, [master, 'other:55555'])
  assert.deepEqual(cfg.masterQQ, [user, 55555])
  assert.deepEqual(cfg.whiteUser, [user, 55555])
  assert.deepEqual(cfg.blackUser, [55555, user, 11111])
  assert.deepEqual(cfg.whiteGroup, ['qqbot_123_group_g', 66666])
  assert.equal(cfg.masters, undefined)
  assert.equal(cfg.masterQQs, undefined)
})

test('移除合并后的名单项会移除所有来源，显式替换配置数组采用新原文', () => {
  const user = 'qqbot_123_c2c_a'
  const cfg = { masterQQ: [user, 11111, 22222], whiteUser: [user], blackUser: [user] }
  let bound = true
  const prepare = () => normalizeIdentityConfig(cfg, '123', new Set(), cfg, { user: () => bound ? 11111 : undefined })
  prepare()
  cfg.masterQQ.splice(0, 1)
  cfg.whiteUser = [...cfg.whiteUser]
  cfg.blackUser.push(11111)
  prepare()
  assert.deepEqual(cfg.blackUser, [11111])
  bound = false
  prepare()
  assert.deepEqual(cfg.masterQQ, [22222])
  assert.deepEqual(cfg.whiteUser, [11111])
  assert.deepEqual(cfg.blackUser, [user, 11111])
})

test('宿主配置重载与默认权限缓存正确刷新，群配置回退只作用当前账号', async t => {
  const root = await mkdtemp(join(tmpdir(), 'qqbot-identity-config-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'lib/config'), { recursive: true })
  await writeFile(join(root, 'package.json'), '{"type":"module"}')
  const file = join(root, 'lib/config/config.js')
  await writeFile(file, `
    export default {
      other: {}, defaults: {}, group: {}, calls: 0,
      getConfig() { return this.other }, getdefSet() { return this.defaults },
      getAllCfg(name) { return name === 'group' ? this.group : { ...this.defaults, ...this.other } },
      getGroup(bot, group) { this.calls++; const c = this.group; return {
        ...c.default, ...c[bot + ':default'], ...c[group], ...c[bot + ':' + group]
      } },
    }
  `)
  const { default: cfg } = await import(pathToFileURL(file).href)
  cfg.defaults = { master: ['qqbot_123:qqbot_123_member_a'], masterQQ: ['qqbot_123_member_a'] }
  cfg.other = { masters: { qqbot_123: ['qqbot_123_member_a'] }, masterQQs: ['qqbot_123_member_a'] }
  cfg.group = {
    default: { onlyReplyAt: 0, global: true }, 'qqbot_123:default': { singleCD: 3 },
    qqbot_123_group_g: { onlyReplyAt: 1, fromOldGroup: true },
    'qqbot_123:qqbot_123_group_g': { singleCD: 8, fromOldBotGroup: true },
    '67890': { onlyReplyAt: 2, fromNumericGroup: true },
    'qqbot_123:67890': { singleCD: 1 },
  }
  let bound = true
  const mapping = {
    user: () => bound ? '12345' : undefined,
    groupAlias: id => bound && String(id) === '67890' ? 'qqbot_123_group_g' : undefined,
  }
  const prepare = await identityConfig('123', new Set(), root, mapping)
  const wrapper = cfg.getGroup
  await identityConfig('123', new Set(), root, mapping)
  assert.equal(cfg.getGroup, wrapper)
  prepare()
  assert.equal(cfg.other.masters, undefined)
  assert.equal(cfg.other.masterQQs, undefined)
  assert.deepEqual(cfg.defaults.master, ['qqbot_123:12345'])
  assert.deepEqual(cfg.getGroup('qqbot_123', 67890), {
    onlyReplyAt: 2, global: true, singleCD: 1, fromOldGroup: true,
    fromOldBotGroup: true, fromNumericGroup: true,
  })
  assert.equal(cfg.calls, 1)
  assert.deepEqual(cfg.getGroup('other', 67890), { onlyReplyAt: 2, global: true, fromNumericGroup: true })
  cfg.other = { master: ['qqbot_123:qqbot_123_c2c_b'] }
  prepare()
  assert.deepEqual(cfg.other.master, ['qqbot_123:12345'])
  bound = false
  prepare()
  assert.deepEqual(cfg.defaults.master, ['qqbot_123:qqbot_123_c2c_a'])
  assert.deepEqual(cfg.other.master, ['qqbot_123:qqbot_123_c2c_b'])
  assert.deepEqual(cfg.getGroup('qqbot_123', 67890), { onlyReplyAt: 2, global: true, singleCD: 1, fromNumericGroup: true })
})
