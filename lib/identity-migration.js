import { access } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { validId } from './messages.js'

const running = new Map()
const mainKey = id => `Yz:NoteUser:mainId:${id}`
const relationKey = id => `QQBot-Agent:identity:mainId:${id}`

// Compare the snapshots and preserve expiry at execution time. Other adapters can
// change bindings while the official account is still preparing to connect.
const migrateRelationScript = `
local completed = redis.call('GET', KEYS[4])
if completed then
  if completed == ARGV[7] then return 0 else return -3 end
end
if (redis.call('GET', KEYS[1]) or '') ~= ARGV[1] or
   (redis.call('GET', KEYS[2]) or '') ~= ARGV[2] then return -1 end
if ARGV[4] == 'copy' then
  if (redis.call('GET', KEYS[3]) or '') ~= ARGV[3] then return -2 end
  local ttl = redis.call('PTTL', KEYS[tonumber(ARGV[8])])
  if ttl ~= -1 and ttl <= 0 then return -1 end
  local indexTtl = redis.call('PTTL', KEYS[3])
  if indexTtl == -2 then indexTtl = ttl end
  if indexTtl >= 0 then
    redis.call('SET', KEYS[3], ARGV[6], 'PX', math.max(1, indexTtl))
  else
    redis.call('SET', KEYS[3], ARGV[6])
  end
  if ttl > 0 then
    redis.call('SET', KEYS[2], ARGV[5], 'PX', ttl)
  else
    redis.call('SET', KEYS[2], ARGV[5])
  end
elseif ARGV[4] == 'delete' then
  redis.call('DEL', KEYS[2])
end
redis.call('SET', KEYS[4], ARGV[7])
return 1
`

async function loadHostModels(root) {
  const directory = join(root, 'plugins/genshin/model')
  try { await access(join(directory, 'db/index.js')) } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  const models = await import(pathToFileURL(join(directory, 'db/index.js')).href)
  const { default: NoteUser } = await import(pathToFileURL(join(directory, 'mys/NoteUser.js')).href)
  return { ...models, NoteUser }
}

function idsFor(appId, openid) {
  return { source: `qqbot_${appId}_member_${openid}`, target: `qqbot_${appId}_c2c_${openid}` }
}

function userOpenid(appId, value, kind) {
  const prefix = `qqbot_${appId}_${kind}_`
  if (typeof value !== 'string' || !value.startsWith(prefix)) return null
  const openid = value.slice(prefix.length)
  return validId(openid) ? openid : null
}

function normalizeUser(appId, value, blocked) {
  const openid = userOpenid(appId, value, 'member')
  return openid && !blocked.has(openid) ? idsFor(appId, openid).target : value
}

async function identityRelations(appId, openids, redis) {
  if (redis) {
    const scan = redis.scanIterator({ MATCH: `Yz:NoteUser:mainId:qqbot_${appId}_*`, COUNT: 100 })
    for await (const entry of scan) {
      for (const key of Array.isArray(entry) ? entry : [entry]) {
        const id = key.slice('Yz:NoteUser:mainId:'.length)
        const openid = userOpenid(appId, id, 'member') || userOpenid(appId, id, 'c2c')
        if (openid) openids.add(openid)
      }
    }
  }
  const relations = []
  for (const openid of openids) {
    const { source, target } = idsFor(appId, openid)
    const completed = redis ? await redis.get(relationKey(source)) : null
    if (completed && completed !== target) throw new Error('QQ 主用户迁移记录的目标与当前版本不一致。')
    const sourceMain = redis && !completed ? await redis.get(mainKey(source)) : null
    const targetMain = redis ? await redis.get(mainKey(target)) : null
    relations.push({ openid, source, target, sourceMain, targetMain, completed: Boolean(completed) })
  }
  return relations
}

function findConflicts(appId, relations) {
  const blocked = new Set()
  // A relation pointing at another blocked identity must retain its original scope.
  let changed = true
  while (changed) {
    changed = false
    for (const relation of relations) {
      if (blocked.has(relation.openid)) continue
      const mainIds = [relation.sourceMain, relation.targetMain]
        .filter(Boolean).map(id => normalizeUser(appId, id, blocked))
        .filter(id => id !== relation.target)
      if (new Set(mainIds).size > 1) {
        blocked.add(relation.openid)
        changed = true
      }
    }
  }
  return blocked
}

function ltuidList(value) {
  return String(value || '').split(',').map(id => id.trim()).filter(Boolean)
}

async function mergeGames(models, source, target, ltuids, transaction) {
  const ckUids = {}
  if (ltuids.length) {
    const rows = await models.MysUserDB.findAll({ attributes: ['ltuid', 'uids'],
      where: { ltuid: ltuids }, transaction })
    for (const row of rows) {
      for (const [game, uids] of Object.entries(row.uids || {})) {
        ckUids[game] = [...(ckUids[game] || []), ...(Array.isArray(uids) ? uids.map(String) : [])]
      }
    }
  }
  const games = {}
  const sourceGames = source.games || {}, targetGames = target.games || {}
  for (const game of new Set([...Object.keys(sourceGames), ...Object.keys(targetGames), ...Object.keys(ckUids)])) {
    const from = sourceGames[game] || {}, to = targetGames[game] || {}
    const data = { ...from.data, ...to.data }
    const available = new Set([...(ckUids[game] || []), ...Object.keys(data)])
    const uid = [to.uid, from.uid, ...available].map(value => String(value || ''))
      .find(value => available.has(value)) || ''
    games[game] = { uid, data }
  }
  return games
}

function migrationModel({ sequelize }) {
  const name = 'QQBotIdentityMigration'
  return sequelize.models[name] || sequelize.define(name, {
    sourceId: { type: sequelize.constructor.DataTypes.STRING, primaryKey: true, allowNull: false },
    targetId: { type: sequelize.constructor.DataTypes.STRING, allowNull: false },
  }, { tableName: 'QQBotIdentityMigrations', timestamps: false })
}

async function migrateUser(models, Migration, relation) {
  const { UserDB, sequelize, NoteUser } = models
  const { source, target } = relation
  const changed = await sequelize.transaction(async transaction => {
    const completed = await Migration.findByPk(source, { transaction })
    if (completed) {
      if (completed.targetId !== target) throw new Error('QQ 身份迁移记录的目标与当前版本不一致。')
      return false
    }
    const from = await UserDB.findByPk(source, { transaction })
    if (!from) return false
    const existing = await UserDB.findByPk(target, { transaction })
    const to = existing || UserDB.build({ id: target, type: from.type || 'qq' })
    const ltuids = [...new Set([...ltuidList(to.ltuids), ...ltuidList(from.ltuids)])]
    to.games = await mergeGames(models, from, to, ltuids, transaction)
    to.ltuids = ltuids.join(',')
    if (!to.name && from.name) to.name = from.name
    if (!to.face && from.face) to.face = from.face
    await to.save({ transaction })
    await Migration.create({ sourceId: source, targetId: target }, { transaction })
    return true
  })
  // A retry in the same process may still hold objects loaded before the transaction.
  if (NoteUser) {
    new NoteUser(source)._delCache()
    new NoteUser(target)._delCache()
  }
  return changed
}

async function migrateMainRelation(appId, relation, blocked, redis) {
  if (!redis || relation.completed) return
  const { source, target, sourceMain, targetMain } = relation
  const main = [targetMain, sourceMain].filter(Boolean)
    .map(id => normalizeUser(appId, id, blocked)).find(id => id !== target)
  const mode = main && targetMain !== main ? 'copy' : !main && targetMain ? 'delete' : 'mark'
  const indexKey = `Yz:NoteUser:subIds:${main || target}`
  let saved = '', children = ''
  if (mode === 'copy') {
    saved = await redis.get(indexKey) || ''
    const entries = saved ? JSON.parse(saved) : {}
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
      throw new Error('主用户关联列表格式不正确，QQ 身份迁移已停止。')
    }
    entries[target] = 'true'
    children = JSON.stringify(entries)
  }
  const origin = targetMain && normalizeUser(appId, targetMain, blocked) !== target ? '2' : '1'
  // Kept source keys must never restore a relationship that the user later removes.
  const result = await redis.eval(migrateRelationScript, {
    keys: [mainKey(source), mainKey(target), indexKey, relationKey(source)],
    arguments: [sourceMain || '', targetMain || '', saved, mode, main || '', children, target, origin],
  })
  if (![0, 1].includes(Number(result))) throw new Error('QQ 主用户关联在迁移期间发生变化，请重试启动。')
}

async function prepare(appId, { root, redis, loadModels, log }) {
  const models = await loadModels(root)
  if (models && !redis) throw new Error('QQ 身份迁移需要云崽 Redis 已就绪。')
  const memberPrefix = `qqbot_${appId}_member_`
  const rows = models ? await models.UserDB.findAll({ attributes: ['id'],
    where: { id: { [models.sequelize.constructor.Op.like]: `${memberPrefix}%` } } }) : []
  const openids = new Set(rows.map(row => userOpenid(appId, row.id, 'member')).filter(Boolean))
  const relations = await identityRelations(appId, openids, redis)
  const blocked = findConflicts(appId, relations)
  for (const openid of blocked) {
    log('warn', `QQ 用户 ${openid} 的私聊与群聊已关联不同主账号，保留分开的身份。请先核对原有用户绑定。`)
  }
  const migrations = relations.filter(relation => !blocked.has(relation.openid))
  let Migration
  if (models && migrations.length) {
    Migration = migrationModel(models)
    await Migration.sync()
  }
  let migrated = 0
  for (const relation of migrations) {
    if (models && await migrateUser(models, Migration, relation)) migrated++
    await migrateMainRelation(appId, relation, blocked, redis)
  }
  if (migrated) log('info', `已将 ${migrated} 份官方群用户的 UID 和 CK 账号引用归入私聊用户档。`)
  return blocked
}

export async function prepareIdentity(appId, { root = process.cwd(), redis = globalThis.redis,
  loadModels = loadHostModels, log = () => {} } = {}) {
  if (!/^\d+$/.test(String(appId))) throw new Error('QQ 身份迁移需要有效 AppID。')
  const key = `${resolve(root)}:${appId}`
  if (running.has(key)) return running.get(key)
  const task = prepare(String(appId), { root, redis, loadModels, log })
  running.set(key, task)
  try { return await task } finally { running.delete(key) }
}
