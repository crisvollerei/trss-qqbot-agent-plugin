import { randomBytes } from 'node:crypto'
import { open, readFile, rename, unlink } from 'node:fs/promises'
import { resolve } from 'node:path'

const stores = new Map()
const day = 24 * 60 * 60 * 1000
const kinds = new Set(['user', 'group'])
const statuses = new Set(['pending', 'approved', 'rejected', 'cancelled', 'expired'])
const clone = value => value === undefined ? undefined : structuredClone(value)
const field = kind => kind === 'user' ? 'users' : 'groups'
const ticketCode = value => typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value) ? value.toLowerCase() : undefined
const own = (records, id) => records && Object.hasOwn(records, id) ? records[id] : undefined

function appId(value) {
  const id = String(value)
  if (!/^\d+$/.test(id)) throw new Error('机器人 AppID 格式不正确。')
  return id
}

function openid(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value) ||
      ['__proto__', 'constructor', 'prototype'].includes(value)) throw new Error('OpenID 格式不正确。')
  return value
}

function numberId(value) {
  const number = String(value)
  if (!/^[1-9]\d{4,11}$/.test(number)) throw new Error('请输入 5 至 12 位有效 QQ 号或群号。')
  return number
}

function identity(app, kind, id) {
  if (!kinds.has(kind)) throw new Error('绑定类型不正确。')
  return [appId(app), kind, openid(id)]
}

function text(value, limit = 80) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, limit) : undefined
}

function groupName(value, app, openid, groupId) {
  const name = text(value)
  if (name === text(`qqbot_${app}_group_${openid}`) || name === text(openid) ||
      (groupId != null && name === text(String(groupId)))) return undefined
  return name
}

function actorName(value) {
  const actor = text(value, 256)
  if (!actor) throw new Error('确认操作缺少操作者标识。')
  return actor
}

function profile(sender = {}) {
  const info = {}
  for (const key of ['nickname', 'card']) {
    if (key === 'nickname' && sender.user_id != null && sender.nickname === String(sender.user_id)) continue
    const value = text(sender[key])
    if (value) info[key] = value
  }
  const avatar = text(sender.avatar, 2048)
  if (avatar && /^https?:\/\//i.test(avatar)) info.avatar = avatar
  if (['member', 'admin', 'owner'].includes(sender.role)) info.role = sender.role
  return info
}

function trimOldest(records, limit) {
  const entries = Object.entries(records)
  if (entries.length <= limit) return
  entries.sort(([, left], [, right]) => left.lastSeen - right.lastSeen)
  for (const [id] of entries.slice(0, entries.length - limit)) delete records[id]
}

function account(data, app) {
  return data.accounts[app] ??= { users: {}, groups: {} }
}

function snapshot(ticket, now) {
  const result = clone(ticket)
  if (result?.status === 'pending' && result.expiresAt <= now) result.status = 'expired'
  return result
}

function requireTicket(data, code, now) {
  const key = ticketCode(code)
  const ticket = key && data.tickets[key]
  if (!ticket) throw new Error('找不到这条绑定申请，请重新打开绑定菜单。')
  if (ticket.status === 'pending' && ticket.expiresAt <= now) throw new Error('绑定申请已过期，请重新申请。')
  return ticket
}

async function persist(file, value) {
  const temporary = `${file}.${randomBytes(12).toString('hex')}.tmp`
  try {
    const handle = await open(temporary, 'wx', 0o600)
    try { await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`); await handle.sync() }
    finally { await handle.close() }
    await rename(temporary, file)
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
}

function readState(value) {
  if (value?.version !== 1 || !value.accounts || typeof value.accounts !== 'object' ||
      Array.isArray(value.accounts) || !value.tickets || typeof value.tickets !== 'object' || Array.isArray(value.tickets)) {
    throw new Error('身份兼容文件的版本或格式不正确。')
  }
  for (const [app, data] of Object.entries(value.accounts)) {
    appId(app)
    for (const kind of kinds) {
      const values = data?.[field(kind)]
      if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('身份映射格式不正确。')
      const numbers = new Set()
      for (const [id, number] of Object.entries(values)) {
        openid(id)
        if (numberId(number) !== number || numbers.has(number)) throw new Error('身份映射中存在重复或无效号码。')
        numbers.add(number)
      }
    }
  }
  for (const [code, ticket] of Object.entries(value.tickets)) {
    if (!/^[a-f0-9]{24}$/.test(code) || ticket?.code !== code || !statuses.has(ticket.status) ||
        !Number.isFinite(ticket.createdAt) || !Number.isFinite(ticket.expiresAt)) throw new Error('绑定申请记录格式不正确。')
    identity(ticket.appId, ticket.kind, ticket.targetOpenid)
    openid(ticket.requesterOpenid)
    numberId(ticket.number)
  }
  const observations = value.observations ?? {}
  if (!observations || typeof observations !== 'object' || Array.isArray(observations)) throw new Error('已知群资料格式不正确。')
  // Rebuild presentation metadata through the same bounded, selected fields used for events.
  const cleaned = {}
  for (const [app, data] of Object.entries(observations)) {
    appId(app)
    const users = {}, groups = {}
    for (const [id, info] of Object.entries(data.users ?? {})) {
      openid(id)
      users[id] = { ...profile(info), firstSeen: Number(info.firstSeen) || 0, lastSeen: Number(info.lastSeen) || 0 }
    }
    trimOldest(users, 4096)
    for (const [id, info] of Object.entries(data.groups ?? {})) {
      openid(id)
      const members = {}
      for (const [user, member] of Object.entries(info.members ?? {})) {
        openid(user)
        members[user] = { ...profile(member), firstSeen: Number(member.firstSeen) || 0, lastSeen: Number(member.lastSeen) || 0 }
      }
      trimOldest(members, 100)
      groups[id] = { name: groupName(info.name, app, id, info.group_id ?? own(value.accounts[app]?.groups, id)),
        firstSeen: Number(info.firstSeen) || 0, lastSeen: Number(info.lastSeen) || 0, members }
      if (Number.isInteger(info.memberCount) && info.memberCount >= 0) groups[id].memberCount = info.memberCount
    }
    trimOldest(groups, 1024)
    cleaned[app] = { users, groups }
  }
  return { data: { version: 1, accounts: value.accounts, tickets: value.tickets }, observations: cleaned }
}

export class IdentityStore {
  #file
  #key
  #data
  #observations
  #now
  #debounceMs
  #onError
  #queue = Promise.resolve()
  #timer
  #revision = 0
  #savedRevision = 0
  #closed = false
  #closing

  static async open(file, options = {}) {
    const path = resolve(file)
    const key = process.platform === 'win32' ? path.toLowerCase() : path
    if (!stores.has(key)) {
      const pending = (async () => {
        let state
        try { state = readState(JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''))) }
        catch (error) {
          if (error.code !== 'ENOENT') throw new Error(`无法读取身份兼容文件 ${path}，请检查文件格式和权限。`, { cause: error })
          state = { data: { version: 1, accounts: {}, tickets: {} }, observations: {} }
        }
        return new IdentityStore(path, key, state, options)
      })()
      stores.set(key, pending)
      pending.catch(() => stores.delete(key))
    }
    const store = await stores.get(key)
    if (store.#closing) {
      await store.#closing
      return IdentityStore.open(path, options)
    }
    return store
  }

  constructor(file, key, state, { now = Date.now, debounceMs = 1000, onError = () => {} } = {}) {
    this.#file = file
    this.#key = key
    this.#data = state.data
    this.#observations = state.observations
    this.#now = now
    this.#debounceMs = debounceMs
    this.#onError = onError
  }

  resolve(app, kind, id) {
    [app, kind, id] = identity(app, kind, id)
    return own(this.#data.accounts[app]?.[field(kind)], id)
  }

  reverse(app, kind, number) {
    app = appId(app)
    if (!kinds.has(kind)) throw new Error('绑定类型不正确。')
    number = numberId(number)
    return Object.entries(this.#data.accounts[app]?.[field(kind)] ?? {}).find(([, value]) => value === number)?.[0]
  }

  mappings(app) {
    return clone(this.#data.accounts[appId(app)] ?? { users: {}, groups: {} })
  }

  observe(app, { userOpenid, groupOpenid, sender, group } = {}) {
    if (this.#closed || this.#closing) return
    app = appId(app)
    if (userOpenid) openid(userOpenid)
    if (groupOpenid) openid(groupOpenid)
    const data = this.#observations[app] ??= { users: {}, groups: {} }
    const now = this.#now()
    if (userOpenid) {
      const previous = own(data.users, userOpenid) ?? { firstSeen: now }
      data.users[userOpenid] = { ...previous, ...profile(sender), lastSeen: now }
      trimOldest(data.users, 4096)
    }
    if (groupOpenid) {
      const info = own(data.groups, groupOpenid) ?? { firstSeen: now, members: {} }
      data.groups[groupOpenid] = info
      const name = groupName(group?.group_name ?? group?.name, app, groupOpenid, group?.group_id)
      if (name) info.name = name
      const count = group?.member_count ?? group?.memberCount ?? group?.group_member_num
      if (Number.isInteger(count) && count >= 0) info.memberCount = count
      info.lastSeen = now
      if (userOpenid) {
        const previous = own(info.members, userOpenid) ?? { firstSeen: now }
        info.members[userOpenid] = { ...previous, ...profile(sender), lastSeen: now }
        trimOldest(info.members, 100)
      }
      trimOldest(data.groups, 1024)
    }
    this.#revision++
    this.#schedule()
  }

  getUser(app, id) {
    [app, , id] = identity(app, 'user', id)
    const info = own(this.#observations[app]?.users, id)
    const number = this.resolve(app, 'user', id)
    return info || number ? { ...clone(info), openid: id, ...(number && { number }) } : undefined
  }

  getGroup(app, id) {
    [app, , id] = identity(app, 'group', id)
    const info = own(this.#observations[app]?.groups, id)
    const number = this.resolve(app, 'group', id)
    if (!info && !number) return undefined
    const { members = {}, ...rest } = clone(info) ?? {}
    return { ...rest, openid: id, ...(number && { number }), members: Object.entries(members)
      .map(([user, value]) => ({ ...value, openid: user, ...(this.resolve(app, 'user', user) && { number: this.resolve(app, 'user', user) }) }))
      .sort((left, right) => right.lastSeen - left.lastSeen) }
  }

  listGroups(app) {
    app = appId(app)
    const ids = new Set([...Object.keys(this.#observations[app]?.groups ?? {}), ...Object.keys(this.#data.accounts[app]?.groups ?? {})])
    return [...ids].map(id => this.getGroup(app, id)).sort((left, right) => (right.lastSeen || 0) - (left.lastSeen || 0))
  }

  ticket(code) {
    const key = ticketCode(code)
    return key ? snapshot(this.#data.tickets[key], this.#now()) : undefined
  }

  pending(app, kind) {
    if (app !== undefined) app = appId(app)
    if (kind !== undefined && !kinds.has(kind)) throw new Error('绑定类型不正确。')
    return Object.values(this.#data.tickets).filter(ticket => ticket.status === 'pending' && ticket.expiresAt > this.#now() &&
      (app === undefined || ticket.appId === app) && (kind === undefined || ticket.kind === kind))
      .map(clone).sort((left, right) => left.createdAt - right.createdAt)
  }

  request({ appId: app, kind, requesterOpenid, targetOpenid, number }) {
    [app, kind, targetOpenid] = identity(app, kind, targetOpenid)
    requesterOpenid = openid(requesterOpenid)
    number = numberId(number)
    if (kind === 'user' && requesterOpenid !== targetOpenid) throw new Error('用户绑定申请只能由本人发起。')
    return this.#change(data => {
      const now = this.#now()
      const mappings = account(data, app)[field(kind)]
      const current = own(mappings, targetOpenid)
      if (current && current !== number) throw new Error('当前身份已绑定其他号码，请先解除原绑定。')
      if (Object.entries(mappings).some(([id, value]) => id !== targetOpenid && value === number)) throw new Error('这个号码已绑定其他身份，请由主人核对。')
      const existing = Object.values(data.tickets).find(ticket => ticket.appId === app && ticket.kind === kind &&
        ticket.targetOpenid === targetOpenid && ticket.number === number &&
        ((ticket.status === 'pending' && ticket.expiresAt > now) || (ticket.status === 'approved' && current === number)))
      if (existing) return existing
      if (current) throw new Error('当前身份已完成绑定。')
      const pending = Object.values(data.tickets).filter(ticket => ticket.appId === app && ticket.status === 'pending' && ticket.expiresAt > now)
      if (pending.some(ticket => ticket.kind === kind && ticket.targetOpenid === targetOpenid)) throw new Error('已有待确认的绑定申请，请先取消原申请。')
      if (pending.length >= 100) throw new Error('待确认申请已达到上限，请等待主人处理。')
      const old = Object.values(data.tickets).filter(ticket => ticket.appId === app &&
        (ticket.status !== 'pending' || ticket.expiresAt <= now)).sort((left, right) => right.createdAt - left.createdAt)
      for (const ticket of old.slice(900)) delete data.tickets[ticket.code]
      const code = randomBytes(12).toString('hex')
      const ticket = { code, appId: app, kind, requesterOpenid, targetOpenid, number, status: 'pending', createdAt: now, expiresAt: now + day }
      data.tickets[code] = ticket
      return ticket
    })
  }

  approve(code, { actor, expectedNumber, expectedKind } = {}) {
    actor = actorName(actor)
    if (expectedNumber !== undefined) expectedNumber = numberId(expectedNumber)
    return this.#change(data => {
      const ticket = requireTicket(data, code, this.#now())
      if ((expectedNumber !== undefined && ticket.number !== expectedNumber) ||
          (expectedKind !== undefined && ticket.kind !== expectedKind)) throw new Error('申请内容已变化，请重新核对。')
      const mappings = account(data, ticket.appId)[field(ticket.kind)]
      const current = own(mappings, ticket.targetOpenid)
      if (ticket.status === 'approved' && current === ticket.number) return ticket
      if (ticket.status !== 'pending') throw new Error('这条申请已处理，请重新打开绑定菜单。')
      if (current && current !== ticket.number) throw new Error('当前身份已绑定其他号码。')
      if (Object.entries(mappings).some(([id, number]) => id !== ticket.targetOpenid && number === ticket.number)) throw new Error('这个号码已绑定其他身份，请由主人核对。')
      mappings[ticket.targetOpenid] = ticket.number
      Object.assign(ticket, { status: 'approved', actor, decidedAt: this.#now() })
      return ticket
    })
  }

  reject(code, { actor } = {}) { return this.#decide(code, 'rejected', actor) }

  cancel(code, { actor, requesterOpenid } = {}) {
    return this.#decide(code, 'cancelled', actor, openid(requesterOpenid))
  }

  #decide(code, status, actor, requester) {
    actor = actorName(actor)
    return this.#change(data => {
      const ticket = requireTicket(data, code, this.#now())
      if (requester !== undefined && requester !== ticket.requesterOpenid) throw new Error('只能取消自己发起的申请。')
      if (ticket.status !== 'pending') throw new Error('这条申请已处理。')
      Object.assign(ticket, { status, actor, decidedAt: this.#now() })
      return ticket
    })
  }

  unbind(app, kind, id, { actor, expectedNumber } = {}) {
    [app, kind, id] = identity(app, kind, id)
    actor = actorName(actor)
    if (expectedNumber !== undefined) expectedNumber = numberId(expectedNumber)
    return this.#change(data => {
      const mappings = account(data, app)[field(kind)]
      const number = own(mappings, id)
      if (expectedNumber !== undefined && number !== expectedNumber) throw new Error('当前绑定已变化，请重新核对后解除。')
      delete mappings[id]
      for (const ticket of Object.values(data.tickets)) {
        if (ticket.appId === app && ticket.kind === kind && ticket.targetOpenid === id && ['pending', 'approved'].includes(ticket.status)) {
          Object.assign(ticket, { status: 'cancelled', actor, decidedAt: this.#now() })
        }
      }
      return { appId: app, kind, openid: id, number }
    })
  }

  #schedule() {
    if (this.#timer || this.#closed || this.#closing) return
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      this.flush().catch(this.#onError)
    }, this.#debounceMs)
    this.#timer.unref?.()
  }

  #change(update, closingFlush = false) {
    if (this.#closed || (this.#closing && !closingFlush)) return Promise.reject(new Error('身份兼容文件已关闭。'))
    const operation = this.#queue.then(async () => {
      const next = clone(this.#data)
      const result = update(next)
      const revision = this.#revision
      await persist(this.#file, { ...next, observations: clone(this.#observations) })
      this.#data = next
      this.#savedRevision = revision
      if (this.#revision !== revision) this.#schedule()
      return clone(result)
    })
    this.#queue = operation.catch(() => {})
    return operation
  }

  async #flush() {
    clearTimeout(this.#timer)
    this.#timer = undefined
    await this.#queue
    if (this.#savedRevision !== this.#revision) await this.#change(() => {}, true)
  }

  flush() { return this.#closing ?? this.#flush() }

  close() {
    if (this.#closed) return Promise.resolve()
    if (this.#closing) return this.#closing
    this.#closing = Promise.resolve().then(() => this.#flush()).then(() => {
      this.#closed = true
      stores.delete(this.#key)
    }).catch(error => {
      this.#closing = undefined
      throw error
    })
    return this.#closing
  }
}
