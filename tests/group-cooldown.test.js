import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { identityConfig } from '../lib/identity-config.js'

const group = 67890
const rawGroup = 'qqbot_123_group_sample'
const mapping = { groupAlias: id => id === group ? rawGroup : undefined }

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'qqbot-group-cooldown-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const config = join(root, 'lib/config/config.js')
  const loaderFile = join(root, 'lib/plugins/loader.js')
  await mkdir(join(root, 'lib/config'), { recursive: true })
  await mkdir(join(root, 'lib/plugins'), { recursive: true })
  await writeFile(join(root, 'package.json'), '{"type":"module"}')
  await writeFile(config, `export default {
    groups: { '67890': { groupCD: 500, singleCD: 2000 } },
    getAllCfg() { return this.groups }, getConfig() { return {} }, getdefSet() { return {} },
    getGroup(bot, group) { return this.groups[group] || { groupCD: 0, singleCD: 0 } }
  }`)
  await writeFile(loaderFile, `import cfg from '../config/config.js'
    export default {
      groupCD: {}, singleCD: {}, msgThrottle: {},
      checkLimit(e, config) {
        if (e.group?.mute_left > 0) return false
        if (!e.message || e.isPrivate) return true
        config ||= cfg.getGroup(e.self_id, e.group_id)
        return !(config.groupCD && this.groupCD[e.group_id]) &&
          !(config.singleCD && this.singleCD[e.group_id + '.' + e.user_id])
      },
      setLimit(e, config) {
        if (e.isPrivate) return
        config ||= cfg.getGroup(e.self_id, e.group_id)
        if (config.groupCD) this.groupCD[e.group_id] = true
        if (config.singleCD) this.singleCD[e.group_id + '.' + e.user_id] = true
      }
    }`)
  const install = () => identityConfig('123', new Set(), root, mapping)
  await install()
  const { default: loader } = await import(pathToFileURL(loaderFile).href)
  return { loader, install }
}

function event(official, user = 11111) {
  return Object.freeze({ post_type: 'message', message_type: 'group', message: [], group_id: group, user_id: user,
    self_id: official ? 'qqbot_123' : 22222, bot: { adapter: { id: official ? 'QQBot-Agent' : 'QQ' } },
    ...(official && { qqbot: { appId: '123', groupId: rawGroup, groupOpenid: 'sample' } }),
  })
}

for (const firstOfficial of [false, true]) {
  test(`${firstOfficial ? '官方' : 'OneBot'}先到时两个入口分别执行原数字群的冷却配置`, async t => {
    const { loader } = await fixture(t)
    const first = event(firstOfficial), second = event(!firstOfficial)
    assert.equal(loader.checkLimit(first), true)
    loader.setLimit(first)
    assert.equal(loader.checkLimit(event(firstOfficial, 33333)), false)
    assert.equal(loader.checkLimit(second), true)
    loader.setLimit(second)
    assert.equal(loader.checkLimit(second), false)
    assert.equal(first.group_id, group)
    assert.equal(second.group_id, group)
  })
}

test('个人冷却尊重调用方的群配置，仅限制同一入口的同一用户', async t => {
  const { loader } = await fixture(t)
  const config = { groupCD: 0, singleCD: 2000 }
  loader.setLimit(event(false), config)
  assert.equal(loader.checkLimit(event(true), config), true)
  loader.setLimit(event(true), config)
  assert.equal(loader.checkLimit(event(true), config), false)
  assert.equal(loader.checkLimit(event(true, 33333), config), true)
  assert.equal(loader.checkLimit(event(false, 33333), config), true)
})

test('重复安装复用冷却包装，保留未绑定群、普通入口和私聊的宿主行为', async t => {
  const { loader, install } = await fixture(t)
  const { checkLimit, setLimit } = loader
  await install()
  assert.equal(loader.checkLimit, checkLimit)
  assert.equal(loader.setLimit, setLimit)
  const config = { groupCD: 500, singleCD: 0 }
  const privateEvent = Object.freeze({ ...event(true), message_type: 'private', group_id: undefined, qqbot: { appId: '123' }, isPrivate: true })
  loader.setLimit(privateEvent, config)
  assert.equal(loader.checkLimit(privateEvent, config), true)
  assert.deepEqual(Object.keys(loader.groupCD), [])
  assert.equal(loader.checkLimit({ ...event(true), group: { mute_left: 1 } }, config), false)
  const unbound = { ...event(true), group_id: rawGroup }
  loader.setLimit(unbound, config)
  assert.equal(loader.checkLimit(unbound, config), false)
  assert.equal(loader.checkLimit(event(false), config), true)
  const other = { ...event(false), qqbot: event(true).qqbot }
  loader.setLimit(other, config)
  assert.equal(loader.checkLimit(event(false), config), false)
})
