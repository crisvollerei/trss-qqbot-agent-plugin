import { attachmentSegments, inboundSegments, outgoing, validId } from './messages.js'
import { createGroupInfoLoader, groupInfo, senderInfo } from './profile.js'

function remember(map, key, value, limit) {
  map.delete(key)
  map.set(key, value)
  if (map.size > limit) map.delete(map.keys().next().value)
  return value
}

function epoch(value) {
  const n = Number(value)
  const ms = n > 0 ? (n < 1e12 ? n * 1000 : n) : Date.parse(value)
  return Math.floor((Number.isFinite(ms) ? ms : Date.now()) / 1000)
}

export class QQAccount {
  fl = new Map()
  gl = new Map()
  gml = new Map()
  #history = new Map()
  #deliveries = new Map()
  #buttonModes = new Map()
  #sdk
  #host
  #blockedOpenids
  #prepareEvent
  #loadGroupInfo
  #users = new Map()
  #groups = new Map()
  #members = new Map()
  #identities = { users: {}, groups: {} }
  #reverse = { users: new Map(), groups: new Map() }

  constructor(host, adapter, sdk, { blockedOpenids = new Set(), prepareEvent = () => {}, identityStore } = {}) {
    this.#host = host
    this.#sdk = sdk
    this.#blockedOpenids = blockedOpenids
    this.#prepareEvent = prepareEvent
    this.#loadGroupInfo = createGroupInfoLoader(sdk)
    this.identityStore = identityStore
    this.appId = sdk.appId
    this.uin = `qqbot_${sdk.appId}`
    this.adapter = adapter
    this.version = { id: adapter.id, name: adapter.name, version: adapter.version }
    this.nickname = 'QQ 官方机器人'
    this.stat = { start_time: Math.floor(Date.now() / 1000) }
  }

  rawId(kind, openid) {
    // Keep the existing private-user key for both transports. Group IDs stay separate.
    if (kind === 'member' && !this.#blockedOpenids.has(openid)) kind = 'c2c'
    return `${this.uin}_${kind}_${openid}`
  }

  id(kind, openid) {
    const numbers = this.#identities[kind === 'group' ? 'groups' : 'users']
    const number = Object.hasOwn(numbers, openid) && numbers[openid]
    if (number && (kind !== 'member' || !this.#blockedOpenids.has(openid))) return Number(number)
    return this.rawId(kind, openid)
  }

  validateIdentityBinding(ticket) {
    if (String(ticket.appId) !== String(this.appId)) throw new Error('这项绑定属于其他官方机器人。')
    if (ticket.kind === 'user' && this.#blockedOpenids.has(ticket.targetOpenid)) {
      throw new Error('此用户的官方私聊与群聊已关联不同主账号，请先核对并解除冲突的游戏主用户绑定，再重启后申请。')
    }
  }

  refreshIdentity() {
    const identities = this.identityStore?.mappings(this.appId) ?? { users: {}, groups: {} }
    for (const openid of this.#blockedOpenids) delete identities.users[openid]
    this.#identities = identities
    this.#reverse = {
      users: new Map(Object.entries(identities.users).map(([openid, number]) => [String(number), openid])),
      groups: new Map(Object.entries(identities.groups).map(([openid, number]) => [String(number), openid])),
    }
    this.fl.clear()
    this.gl.clear()
    this.gml.clear()
    for (const [openid, info] of this.#users) this.fl.set(this.id('c2c', openid), this.#mappedSender(info))
    for (const [openid, info] of this.#groups) this.gl.set(this.id('group', openid), this.#mappedGroup(info))
    for (const [group, members] of this.#members) {
      this.gml.set(this.id('group', group), new Map([...members].map(([openid, info]) =>
        [this.id('member', openid), this.#mappedSender(info)])))
    }
    this.#prepareEvent()
  }

  mappedUser(id) { return this.#userId(id) }
  mappedGroup(id) {
    try { return this.id('group', this.openid('group', id)) } catch { return id }
  }
  groupAlias(id) {
    const raw = this.#reverse.groups.get(String(id))
    return raw && this.rawId('group', raw)
  }

  openid(kind, id, reverse = this.#reverse) {
    if (/^[1-9]\d{4,11}$/.test(String(id))) {
      const raw = reverse[kind === 'group' ? 'groups' : 'users'].get(String(id))
      if (raw) return raw
      throw new Error(`尚未确认${kind === 'group' ? '群号' : 'QQ 号'} ${id} 的绑定，请使用 #QQ身份。`)
    }
    const kinds = kind === 'group' ? ['group'] : [kind, kind === 'c2c' ? 'member' : 'c2c']
    for (const candidate of kinds) {
      const prefix = `${this.uin}_${candidate}_`
      if (typeof id !== 'string' || !id.startsWith(prefix)) continue
      const raw = id.slice(prefix.length)
      if (validId(raw) && (candidate === kind || !this.#blockedOpenids.has(raw))) return raw
    }
    throw new Error(`目标缺少本账号的 ${kind} OpenID，请使用 #QQ接入信息 显示的标识。`)
  }

  getFriendMap() { return this.fl }
  getGroupMap() { return this.gl }
  #userId(id) {
    for (const kind of ['member', 'c2c']) {
      const prefix = `${this.uin}_${kind}_`
      if (typeof id === 'string' && id.startsWith(prefix) && validId(id.slice(prefix.length))) {
        return this.id(kind, id.slice(prefix.length))
      }
    }
    if (this.#reverse.users.has(String(id))) return Number(id)
    return id
  }
  #mappedSender(sender) { return { ...sender, user_id: this.#userId(sender.user_id) } }
  #mappedGroup(info) { return { ...info, group_id: this.mappedGroup(info.group_id) } }
  #mappedRecord(record) {
    if (!record) return record
    return { ...record, user_id: this.#userId(record.user_id),
      ...(record.sender && { sender: this.#mappedSender(record.sender) }),
      ...(record.message && { message: record.message.map(part => part.type === 'at'
        ? { ...part, qq: this.#userId(part.qq) } : { ...part }) }) }
  }
  pickUser(id) { return this.pickFriend(id) }
  pickFriend(id, reply) {
    const user = this.#userId(id)
    return this.#contact('c2c', user, reply, this.fl.get(user) ?? { user_id: user })
  }
  pickGroup(id, reply) {
    id = this.mappedGroup(id)
    const openid = this.openid('group', id)
    const rawId = this.rawId('group', openid)
    const group = this.#contact('group', id, reply, this.gl.get(id) ?? { group_id: id })
    group.pickMember = user => this.pickMember(rawId, user)
    group.getMemberMap = () => this.gml.get(this.id('group', openid)) ?? new Map()
    group.getInfo = async () => {
      const info = await this.#loadGroupInfo(openid, rawId, this.#groups.get(openid))
      remember(this.#groups, openid, info, 1024)
      this.identityStore?.observe(this.appId, { groupOpenid: openid, group: info })
      return remember(this.gl, this.id('group', openid), this.#mappedGroup(info), 1024)
    }
    return group
  }
  pickMember(group, user) {
    group = this.mappedGroup(group)
    user = this.#userId(user)
    const info = { group_id: group, user_id: user, ...this.gml.get(group)?.get(user) }
    return { ...this.#contact('c2c', user, undefined, info), ...info, getInfo: () => info }
  }

  #contact(scope, id, reply, info) {
    let route, routeError
    try { route = this.rawId(scope, this.openid(scope, id)) } catch (error) { routeError = error }
    return {
      ...info,
      getInfo: () => info,
      sendMsg: message => routeError ? Promise.reject(routeError) : this.#send(scope, route, reply, message),
      recallMsg: messageId => routeError ? Promise.reject(routeError)
        : this.#sdk.recallMessage({ scope, targetId: this.openid(scope, route) }, messageId),
      getMsg: key => this.#mappedRecord(this.#find(route, key)),
      getChatHistory: (before = 0, count = 20) => {
        const records = [...(this.#history.get(route)?.values() ?? [])]
        const end = before ? records.findIndex(r => r.message_id === before) + 1 : records.length
        return records.slice(Math.max(0, end - Math.max(0, count)), end).map(record => this.#mappedRecord(record))
      },
    }
  }

  #store(id, record) {
    const chat = remember(this.#history, id, this.#history.get(id) ?? new Map(), 128)
    remember(chat, record.message_id, record, 64)
  }

  #find(id, key) {
    const chat = this.#history.get(id)
    if (!chat || !key) return undefined
    return chat.get(key) ?? [...chat.values()].find(record => record.ref === key)
  }

  async #sendPart(target, part, reply, ref) {
    const { buttonFallback, ...payload } = part
    const send = body => this.#sdk.send({ target, ...body,
      ...(reply && { extra: { msg_seq: ++reply.sequence } }),
      ...(ref && { messageReference: { message_id: ref } }),
    })
    if (!buttonFallback) return { result: await send(payload), payload }
    let mode = this.#buttonModes.get(target.scope) ?? 'keyboard'
    for (;;) {
      const body = mode === 'keyboard' ? payload : mode === 'markdown'
        ? { markdown: buttonFallback.markdown } : { content: buttonFallback.text }
      try { return { result: await send(body), payload: body } } catch (error) {
        // Only a definite platform rejection permits resending in another format.
        // A timeout or an asynchronous-review response may already have delivered it.
        const rejected = error.httpStatus === 400 || error.httpStatus === 403
        const code = Number(error.bizCode)
        if (rejected && mode === 'keyboard' && code === 304057) mode = 'markdown'
        else if (rejected && mode !== 'text' && code === 50056) mode = 'text'
        else throw error
        this.#buttonModes.set(target.scope, mode)
        this.#host.makeLog?.('warn', `${target.scope} 菜单被 QQ 拒绝 (${code})，改用${mode === 'markdown' ? '可点击指令链接' : '可复制指令'}。重启后重新检测按钮权限。`, 'QQBot-Agent')
      }
    }
  }

  async #send(scope, id, reply, message) {
    const target = { scope, targetId: this.openid(scope, id), msgId: reply?.msgId }
    const userScope = scope === 'group' ? 'member' : 'c2c'
    const resolveUser = id => this.openid(userScope, id, reply?.reverse)
    const { parts, quote } = outgoing(message, resolveUser, { scope, targetUser: target.targetId,
      resolveUser: value => {
        if (/^[1-9]\d{4,11}$/.test(String(value)) || (typeof value === 'string' && value.startsWith('qqbot_'))) return resolveUser(value)
        if (validId(value)) return value
        throw new Error('按钮授权用户必须是当前账号、当前场景的用户标识或 OpenID。')
      },
    })
    const ref = (quote && quote === reply?.msgId ? reply.ref : this.#find(id, quote)?.ref)
    const sent = []
    for (const part of parts) {
      try {
        let payload = part
        if (part.upload) {
          const file = await this.#sdk.uploadMedia({ target, ...part.upload, srvSendMsg: false })
          if (!file?.file_info) throw new Error('QQ 素材上传未返回 file_info。')
          payload = { media: { file_info: file.file_info } }
        }
        const delivery = await this.#sendPart(target, payload, reply, ref)
        const { result } = delivery
        if (!result?.id) throw new Error('QQ 发送回执缺少消息 ID。')
        sent.push(result.id)
        const text = delivery.payload.content ?? delivery.payload.markdown?.content ?? (part.upload ? '[附件]' : '[Markdown]')
        this.#store(id, { message_id: result.id, ref: result.ext_info?.ref_idx, time: epoch(result.timestamp),
          user_id: this.uin, sender: { user_id: this.uin, nickname: this.nickname },
          raw_message: text, message: [{ type: 'text', text }] })
      } catch (err) {
        if (!sent.length) throw err
        throw Object.assign(new Error(`已发送 ${sent.length}/${parts.length} 条，后续发送失败。${err.message}`, { cause: err }), { message_ids: sent })
      }
    }
    return { message_id: sent.at(-1), message_ids: sent }
  }

  receive(msg) {
    const group = msg.kind === 'group'
    if ((!group && msg.kind !== 'c2c') || !msg.messageId || msg.author?.isBot || msg.raw?.author?.bot) return
    if (!validId(msg.author?.id) || (group && !validId(msg.groupOpenid))) return
    const user = this.id(group ? 'member' : 'c2c', msg.author.id)
    const rawUser = this.rawId(group ? 'member' : 'c2c', msg.author.id)
    const chat = group ? this.rawId('group', msg.groupOpenid) : rawUser
    const deliveryKey = JSON.stringify([chat, msg.messageId, msg.msgIdx, msg.raw?.msg_seq])
    if (this.#deliveries.has(deliveryKey)) return
    const rawSender = senderInfo(msg, rawUser)
    const sender = this.#mappedSender(rawSender)
    const rawSegments = inboundSegments(msg, this.uin, this.appId, this.botUserId, raw => this.rawId('member', raw))
    const message = rawSegments.map(part => part.type === 'at' ? { ...part, qq: this.#userId(part.qq) } : { ...part })
    const raw = message.map(p => p.type === 'text' ? p.text : p.type === 'at' ? `@${p.qq}` : `[${p.type}]`).join('')
    const snapshot = { message_id: msg.messageId, ref: msg.msgIdx, time: epoch(msg.timestamp),
      user_id: rawUser, sender: { ...rawSender }, raw_message: raw, message: rawSegments }
    const reference = msg.refMsgIdx || msg.raw?.message_reference?.message_id
    let source = this.#find(chat, reference)
    if (!source && reference) {
      const element = msg.msgElements?.find(el => el.msg_idx === reference)
      if (element) source = { message_id: reference, raw_message: element.content ?? '',
        message: [{ type: 'text', text: element.content ?? '' }, ...attachmentSegments(element.attachments)] }
    }
    if (reference) message.unshift({ type: 'reply', id: source?.message_id ?? reference })
    // Mapping refresh replaces these Maps. In-flight replies keep their original recipients and button permissions.
    const reply = { msgId: msg.messageId, ref: msg.msgIdx, sequence: 0, reverse: this.#reverse }
    const event = { self_id: this.uin, post_type: 'message', message_type: group ? 'group' : 'private',
      sub_type: group ? 'normal' : 'friend', time: snapshot.time, user_id: user, sender,
      message_id: msg.messageId, raw_message: raw, message, raw: msg.raw,
      qqbot: { appId: this.appId, userOpenid: msg.author.id, userId: rawUser,
        ...(group && { groupOpenid: msg.groupOpenid, groupId: chat }) },
      ...(source && { source: this.#mappedRecord(source) }),
    }
    if (group) {
      const info = groupInfo(msg, chat, this.#groups.get(msg.groupOpenid))
      remember(this.#groups, msg.groupOpenid, info, 1024)
      const members = remember(this.#members, msg.groupOpenid, this.#members.get(msg.groupOpenid) ?? new Map(), 1024)
      remember(members, msg.author.id, rawSender, 1024)
      const groupId = this.id('group', msg.groupOpenid)
      remember(this.gl, groupId, this.#mappedGroup(info), 1024)
      const visibleMembers = remember(this.gml, groupId, this.gml.get(groupId) ?? new Map(), 1024)
      remember(visibleMembers, user, sender, 1024)
      event.group_id = groupId
      event.group_name = info.group_name
      event.group = this.pickGroup(chat, reply)
      this.identityStore?.observe(this.appId, { userOpenid: msg.author.id, groupOpenid: msg.groupOpenid,
        sender: rawSender, group: info })
    } else {
      remember(this.#users, msg.author.id, rawSender, 4096)
      remember(this.fl, user, sender, 4096)
      event.friend = this.pickFriend(chat, reply)
      this.identityStore?.observe(this.appId, { userOpenid: msg.author.id, sender: rawSender })
    }
    const contact = event.group ?? event.friend
    // Preserve the quote delivered by QQ even if the local history has been evicted.
    if (source) {
      const lookup = contact.getMsg
      contact.getMsg = key => key === source.message_id ? this.#mappedRecord(source) : lookup(key)
    }
    event.reply = contact.sendMsg
    this.#prepareEvent()
    this.#store(chat, snapshot)
    remember(this.#deliveries, deliveryKey, true, 8192)
    if (group && message.some(part => part.type === 'text' && part.text.trim() === '#QQ接入信息')) {
      this.#host.makeLog?.('info', `官方入口收到 #QQ接入信息（群 ${event.group_id}）`, this.uin)
    }
    this.#host.em(`message.${event.message_type}.${event.sub_type}`, event)
    if (group) void event.group.getInfo().catch(error => {
      this.#host.makeLog?.('warn', `群资料更新失败。${error.message}`, 'QQBot-Agent')
    })
  }
}
