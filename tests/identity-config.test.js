import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeIdentityConfig } from '../lib/identity-config.js'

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
