import { randomBytes } from 'node:crypto'
import { validId } from './messages.js'

const commands = '身份|绑定管理|绑定群|查绑定|纠正绑定|群管理|查看群|群成员|申请详情|确认绑定|批准绑定|拒绝绑定|取消绑定|解绑群|确认解绑|解绑|绑定'
export const identityCommand = `^#QQ(?:${commands})(?:\\s|[0-9]|$)`
const parseCommand = new RegExp(`^#QQ(${commands})(.*)$`)

const unbindConfirmations = new Map()
const pageSize = 5
const numberPattern = /^[1-9]\d{4,11}$/
const codePattern = /^[a-f0-9]{24}$/

function accounts(host) {
  return Object.values(host?.bots || {}).filter(bot => bot?.adapter?.id === 'QQBot-Agent' && bot.identityStore)
}

function officialAccount(e, host) {
  return accounts(host).find(bot => String(bot.appId) === String(e.qqbot?.appId))
}

function privateMessage(e) {
  return e.message_type === 'private' || (!e.message_type && e.isPrivate === true && !e.group_id)
}

function actor(e) {
  return e.qqbot ? `qqbot_${e.qqbot.appId}:${e.qqbot.userOpenid}` : `${e.self_id}:${e.user_id}`
}

function label(value, fallback = '未知') {
  // These labels appear in both QQ Markdown and the plain OneBot/CQ fallback.
  return String(value || fallback).replace(/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/gu, ' ')
    .replace(/[<>&@\[\]]/g, char => ({ '<': '＜', '>': '＞', '&': '＆', '@': '＠', '[': '［', ']': '］' })[char])
    .trim().slice(0, 70) || fallback
}

function date(value) {
  if (!Number.isFinite(value)) return '暂无记录'
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false }).format(value)
}

function button(text, command, input = false) {
  return input ? { text, input: command } : { text, callback: command }
}

function send(e, text, rows = []) {
  if (!rows.length) return e.reply(text)
  if (e.bot?.adapter?.id === 'QQBot-Agent') return e.reply([text, { type: 'button', data: rows }])
  const commands = rows.flat().map(action => `${action.text}\n${action.callback || action.input}`)
  return e.reply([text, ...commands].join('\n\n'))
}

function page(items, requested) {
  const total = Math.max(1, Math.ceil(items.length / pageSize))
  const current = Math.min(total, Math.max(1, Number(requested) || 1))
  return { current, total, items: items.slice((current - 1) * pageSize, current * pageSize) }
}

function navigation(command, current, total) {
  const buttons = []
  if (current > 1) buttons.push(button('上一页', `${command} ${current - 1}`))
  if (current < total) buttons.push(button('下一页', `${command} ${current + 1}`))
  return buttons
}

function findTicket(host, code) {
  if (!codePattern.test(code || '')) throw new Error('申请编号无效，请从绑定菜单重新打开。')
  for (const account of accounts(host)) {
    const ticket = account.identityStore.ticket(code)
    if (ticket && String(ticket.appId) === String(account.appId)) return { account, ticket }
  }
  throw new Error('未找到这项申请，请确认对应官方机器人已上线。')
}

function pending(ticket) {
  if (ticket.status !== 'pending') {
    const status = { approved: '已完成', rejected: '已拒绝', cancelled: '已取消', expired: '已过期' }[ticket.status] || '已结束'
    throw new Error(`这项申请${status}。需要重新操作时，请打开 #QQ身份。`)
  }
}

function groupAccount(host, appId, openid) {
  if (!/^\d+$/.test(appId || '') || !validId(openid)) throw new Error('请从群管理菜单选择需要处理的群。')
  const account = accounts(host).find(bot => String(bot.appId) === appId)
  if (!account) throw new Error('对应官方机器人当前不可用，请等它上线后再试。')
  const group = account.identityStore.getGroup(appId, openid)
  if (!group) throw new Error('尚未记录到这个群。请先在群里 @官方机器人发送 #QQ接入信息。')
  return { account, group }
}

function memberDescription(member) {
  const name = label(member.nickname || member.card, '昵称暂缺')
  const card = member.card && member.card !== member.nickname ? `（群名片 ${label(member.card)}）` : ''
  const role = { owner: '群主', admin: '管理员' }[member.role]
  return `${name}${card}${role ? ` · ${role}` : ''}${member.number ? ` · QQ ${member.number}` : ''}\n最近出现 ${date(member.lastSeen)}`
}

function knownGroupName(group) {
  const name = label(group.name, '')
  return name && !/^qqbot_\d+_group_/.test(name) && name !== group.openid ? name : ''
}

function groupTitle(group) {
  const name = knownGroupName(group)
  if (name) return name
  const members = (group.members || []).map(member => label(member.card || member.nickname || member.number, ''))
    .filter(Boolean).slice(0, 2).map(value => value.slice(0, 5))
  return `${members.join('、') || '未具名群'} · ${group.openid.slice(-6)}`
}

function groupDescription(group, includeMembers = true) {
  const lines = [`群 ${groupTitle(group)}`, group.number ? `已绑定群号 ${group.number}` : '群号待确认']
  if (Number.isInteger(group.memberCount)) lines.push(`平台提供的群人数 ${group.memberCount}`)
  lines.push(`已记录 ${group.members?.length || 0} 位发言成员`, `最近活动 ${date(group.lastSeen)}`)
  if (includeMembers && group.members?.length) {
    lines.push('', '近期成员（按最近出现排序）', ...group.members.slice(0, 5).map(memberDescription))
  }
  if (!knownGroupName(group) && !group.number && !group.members?.some(member => member.nickname || member.card || member.number)) {
    lines.push('目前缺少可辨认的群名或成员资料。请一位熟悉的群员在目标群里 @机器人发送 #QQ接入信息，再回到这里核对。')
  }
  return lines.join('\n')
}

async function home(e, host) {
  const account = officialAccount(e, host)
  if (!account) {
    if (e.isMaster) return management(e, host)
    return send(e, '请私聊官方机器人发送 #QQ身份，填写自己的 QQ 号。拿到验证命令后，可以回到这个旧 QQ 入口确认。')
  }
  const { appId, userOpenid } = e.qqbot
  const number = account.identityStore.resolve(appId, 'user', userOpenid)
  const request = account.identityStore.pending(appId, 'user').find(item => item.targetOpenid === userOpenid)
  const lines = ['我的 QQ 身份', number ? `当前已绑定 QQ ${number}` : '填写自己的 QQ 号，确认后机器人插件会按这个 QQ 号识别你。']
  const rows = []
  if (number) rows.push([button('解除绑定', '#QQ解绑')])
  else if (request) {
    lines.push(`QQ ${request.number} 正在等待确认`, `有效至 ${date(request.expiresAt)}`,
      '可让主人在私聊中打开 #QQ绑定管理，也可使用原 QQ 号私聊旧 OneBot 机器人发送下面的命令。',
      `#QQ确认绑定 ${request.code}`)
    rows.push([button('取消申请', `#QQ取消绑定 ${request.code}`)])
  } else rows.push([button('填写我的 QQ 号', '#QQ绑定', true)])
  if (e.isMaster) rows.push([button('管理绑定', '#QQ绑定管理'), button('确认群号', '#QQ群管理')])
  return send(e, lines.join('\n'), rows)
}

async function requestUser(e, host, number) {
  const account = officialAccount(e, host)
  if (!account || !e.qqbot?.userOpenid) throw new Error('请在官方机器人私聊中申请绑定自己的 QQ 号。')
  if (!numberPattern.test(number || '')) throw new Error('请发送 #QQ绑定 加自己的 QQ 号，例如 #QQ绑定123456789。')
  const { appId, userOpenid } = e.qqbot
  if (account.identityStore.resolve(appId, 'user', userOpenid)) return home(e, host)
  const request = { appId, kind: 'user', requesterOpenid: userOpenid, targetOpenid: userOpenid, number }
  await account.validateIdentityBinding?.(request)
  await account.identityStore.request(request)
  return home(e, host)
}

async function management(e, host, requested) {
  const available = accounts(host)
  if (!available.length) return send(e, '官方机器人尚未上线，等它连接成功后再打开绑定管理。')
  const tickets = available.flatMap(account => account.identityStore.pending(account.appId)
    .map(ticket => ({ account, ticket }))).sort((a, b) => a.ticket.createdAt - b.ticket.createdAt)
  const listing = page(tickets, requested)
  const lines = [`待确认申请 ${tickets.length} 项 · 第 ${listing.current}/${listing.total} 页`]
  const actions = []
  for (const { account, ticket } of listing.items) {
    const person = account.identityStore.getUser(ticket.appId, ticket.targetOpenid)
    const group = ticket.kind === 'group' && account.identityStore.getGroup(ticket.appId, ticket.targetOpenid)
    const name = group ? groupTitle(group) : label(person?.nickname || person?.card, '昵称暂缺')
    lines.push(`${ticket.kind === 'group' ? '群' : '用户'} ${name} → ${ticket.number}`)
    actions.push(button(`${name.slice(0, 12)} · ${ticket.number}`, `#QQ申请详情 ${ticket.code}`))
  }
  if (!tickets.length) lines.push('这里会显示用户主动提交的 QQ 号申请。群号可从「确认群号」进入核对。')
  const rows = []
  for (let i = 0; i < actions.length; i += 2) rows.push(actions.slice(i, i + 2))
  const nav = navigation('#QQ绑定管理', listing.current, listing.total)
  rows.push([...nav, button('按 QQ 查绑定', '#QQ查绑定 ', true), button('确认群号', '#QQ群管理'), button('我的身份', '#QQ身份')])
  return send(e, lines.join('\n'), rows)
}

async function lookupUser(e, host, number, requested) {
  if (!numberPattern.test(number || '')) return send(e, '请输入要核对的 QQ 号，例如 #QQ查绑定 123456789。',
    [[button('填写 QQ 号', '#QQ查绑定 ', true), button('返回管理', '#QQ绑定管理')]])
  const matches = accounts(host).flatMap(account => {
    const openid = account.identityStore.reverse(account.appId, 'user', number)
    return openid ? [{ account, user: account.identityStore.getUser(account.appId, openid) }] : []
  })
  const listing = page(matches, requested)
  const lines = [`QQ ${number} · 已上线的官方机器人中有 ${matches.length} 个绑定`]
  const actions = []
  for (const { account, user } of listing.items) {
    const name = label(user.nickname || user.card, '昵称暂缺')
    lines.push(`AppID ${account.appId} · ${name}\n最近活动 ${date(user.lastSeen)}\n用户标识 ${user.openid}`)
    actions.push(button(`解除 ${account.appId} 的绑定`, `#QQ纠正绑定 ${account.appId} ${user.openid} ${number}`))
  }
  const rows = []
  for (let i = 0; i < actions.length; i += 2) rows.push(actions.slice(i, i + 2))
  rows.push([...navigation(`#QQ查绑定 ${number}`, listing.current, listing.total), button('查其他号码', '#QQ查绑定 ', true), button('返回管理', '#QQ绑定管理')])
  return send(e, lines.join('\n\n'), rows)
}

async function groups(e, host, requested) {
  const all = accounts(host).flatMap(account => account.identityStore.listGroups(account.appId)
    .map(group => ({ account, group }))).sort((a, b) => Number(Boolean(a.group.number)) - Number(Boolean(b.group.number)) || b.group.lastSeen - a.group.lastSeen)
  const listing = page(all, requested)
  const lines = [`已记录群 ${all.length} 个 · 第 ${listing.current}/${listing.total} 页`]
  if (!all.length) lines.push('先在目标群里 @官方机器人发送 #QQ接入信息，再回到此处刷新。')
  const actions = []
  for (const { account, group } of listing.items) {
    const title = groupTitle(group)
    lines.push(`${title} · ${group.number || '待确认群号'} · 已记录 ${group.members?.length || 0} 人`)
    actions.push(button(title.slice(0, 24), `#QQ查看群 ${account.appId} ${group.openid}`))
  }
  const rows = []
  for (let i = 0; i < actions.length; i += 2) rows.push(actions.slice(i, i + 2))
  rows.push([...navigation('#QQ群管理', listing.current, listing.total), button('刷新', `#QQ群管理 ${listing.current}`), button('待确认申请', '#QQ绑定管理')])
  return send(e, lines.join('\n'), rows)
}

async function showGroup(e, host, appId, openid) {
  const { group } = groupAccount(host, appId, openid)
  const rows = [[button(group.number ? '解除群号绑定' : '填写群号',
    group.number ? `#QQ解绑群 ${appId} ${openid}` : `#QQ绑定群 ${appId} ${openid} `, !group.number)]]
  rows.push([button('查看成员', `#QQ群成员 ${appId} ${openid}`), button('返回群列表', '#QQ群管理')])
  return send(e, `${groupDescription(group)}\n\n机器人应用 ${appId}\n群标识 ${openid}`, rows)
}

async function groupMembers(e, host, appId, openid, requested) {
  const { group } = groupAccount(host, appId, openid)
  const listing = page(group.members || [], requested)
  const text = [`${groupTitle(group)} · 已记录成员第 ${listing.current}/${listing.total} 页`,
    ...listing.items.map(memberDescription), '名单来自机器人已收到的消息，成员最近出现时间按北京时间显示。'].join('\n\n')
  return send(e, text, [[...navigation(`#QQ群成员 ${appId} ${openid}`, listing.current, listing.total), button('返回群资料', `#QQ查看群 ${appId} ${openid}`)]])
}

async function requestGroup(e, host, appId, openid, number) {
  const { account, group } = groupAccount(host, appId, openid)
  if (!numberPattern.test(number || '')) return send(e, `${groupDescription(group)}\n\n请在指令末尾填写实际群号。`,
    [[button('填写群号', `#QQ绑定群 ${appId} ${openid} `, true)]])
  if (group.number) throw new Error(`这个群已绑定群号 ${group.number}。需要更换时，请先在群资料页解除绑定。`)
  const ticket = await account.identityStore.request({ appId, kind: 'group', requesterOpenid: e.qqbot?.userOpenid || String(e.user_id),
    targetOpenid: openid, number })
  return ticketDetails(e, host, ticket.code)
}

async function ticketDetails(e, host, code) {
  const { account, ticket } = findTicket(host, code)
  pending(ticket)
  let description
  if (ticket.kind === 'group') {
    const group = account.identityStore.getGroup(ticket.appId, ticket.targetOpenid)
    description = groupDescription(group || { openid: ticket.targetOpenid })
  } else {
    const user = account.identityStore.getUser(ticket.appId, ticket.targetOpenid)
    const seenIn = account.identityStore.listGroups(ticket.appId).filter(group => group.members?.some(member => member.openid === ticket.targetOpenid))
    description = [`用户 ${label(user?.nickname || user?.card, '昵称暂缺')}`, user?.card && `群名片 ${label(user.card)}`,
      `申请来源：用户在官方机器人私聊中填写 QQ 号（AppID ${ticket.appId}）`, `用户标识 ${ticket.targetOpenid}`,
      `提交时间 ${date(ticket.createdAt)} · 尚待原 QQ 号或主人确认`, `最近出现 ${date(user?.lastSeen)}`,
      ...seenIn.slice(0, 5).map(group => `曾在 ${groupTitle(group)}${group.number ? `（${group.number}）` : ''} 发言`)].filter(Boolean).join('\n')
  }
  return send(e, `${description}\n\n申请绑定${ticket.kind === 'group' ? '群号' : 'QQ'} ${ticket.number}\n有效至 ${date(ticket.expiresAt)}\n请核对归属后确认，确认后插件会使用这个号码读取对应资料。`,
    [[button('确认归属并绑定', `#QQ批准绑定 ${code}`), button('拒绝', `#QQ拒绝绑定 ${code}`)],
      [button('返回申请列表', '#QQ绑定管理')]])
}

async function approve(e, host, code, selfConfirmation) {
  const { account, ticket } = findTicket(host, code)
  pending(ticket)
  if (selfConfirmation) {
    const adapter = e.bot?.adapter
    if (adapter?.id !== 'QQ' || adapter?.name !== 'OneBotv11' || e.qqbot ||
        !numberPattern.test(String(e.user_id)) || ticket.kind !== 'user' || String(e.user_id) !== ticket.number) {
      throw new Error('请使用申请填写的 QQ 号，私聊旧 OneBot 机器人发送这条确认命令。也可请主人在私聊绑定管理中确认。')
    }
  }
  await account.validateIdentityBinding?.(ticket)
  await account.identityStore.approve(code, { actor: actor(e), expectedKind: ticket.kind, expectedNumber: ticket.number })
  try { await account.refreshIdentity() } catch {
    return send(e, '绑定已保存，当前连接的身份缓存刷新失败。请重启云崽后再查询绑定状态。')
  }
  return send(e, `已绑定${ticket.kind === 'group' ? '群号' : 'QQ'} ${ticket.number}。下一条官方消息会按这个号码识别。`,
    e.isMaster ? [[button('继续管理', '#QQ绑定管理')]] : [])
}

async function cancel(e, host, code) {
  const { account, ticket } = findTicket(host, code)
  pending(ticket)
  if (!e.qqbot || String(e.qqbot.appId) !== String(ticket.appId) || ticket.kind !== 'user' || ticket.requesterOpenid !== e.qqbot.userOpenid) {
    throw new Error('请用提交申请的官方私聊账号取消申请。')
  }
  await account.identityStore.cancel(code, { actor: actor(e), requesterOpenid: e.qqbot.userOpenid })
  return send(e, '申请已取消。', [[button('返回我的身份', '#QQ身份')]])
}

async function unbind(e, host, kind = 'user', app, target, expected) {
  const requiresOwner = kind === 'group' || app !== undefined
  const account = requiresOwner ? accounts(host).find(bot => String(bot.appId) === app) : officialAccount(e, host)
  if (!account) throw new Error(requiresOwner ? '对应官方机器人当前不可用，请重新打开绑定管理。' : '请在绑定账号的官方私聊里解除 QQ 号绑定。')
  const appId = String(account.appId)
  const openid = requiresOwner ? target : e.qqbot.userOpenid
  const number = account.identityStore.resolve(appId, kind, openid)
  if (requiresOwner && kind === 'user' && (!numberPattern.test(expected || '') || number !== expected)) {
    throw new Error('这项绑定已变化，请按 QQ 号重新查询后核对。')
  }
  if (!number) throw new Error('当前没有已生效的号码绑定。')
  for (const [code, confirmation] of unbindConfirmations) {
    if (confirmation.expiresAt <= Date.now() || confirmation.actor === actor(e)) unbindConfirmations.delete(code)
  }
  if (unbindConfirmations.size >= 1000) throw new Error('当前确认请求较多，请稍后重试。')
  const code = randomBytes(12).toString('hex')
  unbindConfirmations.set(code, { appId, kind, openid, number, requiresOwner, actor: actor(e), expiresAt: Date.now() + 300000 })
  let context = '', back = '#QQ身份'
  if (kind === 'group') {
    context = `${groupDescription(account.identityStore.getGroup(appId, openid), false)}\n\n`
    back = `#QQ查看群 ${appId} ${openid}`
  } else if (requiresOwner) {
    const user = account.identityStore.getUser(appId, openid)
    context = `AppID ${appId} · 用户 ${label(user.nickname || user.card, '昵称暂缺')}\n用户标识 ${openid}\n最近活动 ${date(user.lastSeen)}\n\n`
    back = `#QQ查绑定 ${number}`
  }
  return send(e, `${context}确认解除${kind === 'group' ? '群号' : 'QQ'} ${number} 的绑定？\n解除后，新消息会使用官方标识。此确认 5 分钟内有效。`,
    [[button('确认解除', `#QQ确认解绑 ${code}`), button('返回', back)]])
}

async function confirmUnbind(e, host, code) {
  const confirmation = unbindConfirmations.get(code)
  if (!confirmation || confirmation.expiresAt <= Date.now()) throw new Error('解除确认已过期，请重新打开绑定菜单。')
  if (confirmation.actor !== actor(e) || (confirmation.requiresOwner && !e.isMaster)) throw new Error('请由发起解除操作的账号在私聊中确认。')
  const account = accounts(host).find(bot => String(bot.appId) === confirmation.appId)
  if (!account) throw new Error('对应官方机器人当前不可用，请稍后重试。')
  unbindConfirmations.delete(code)
  await account.identityStore.unbind(confirmation.appId, confirmation.kind, confirmation.openid,
    { actor: actor(e), expectedNumber: confirmation.number })
  try { await account.refreshIdentity() } catch {
    return send(e, '解除操作已保存，当前连接的身份缓存刷新失败。请重启云崽后再查询绑定状态。')
  }
  return send(e, `已解除${confirmation.kind === 'group' ? '群号' : 'QQ'} ${confirmation.number} 的绑定。`,
    [[button('返回', confirmation.requiresOwner ? '#QQ绑定管理' : '#QQ身份')]])
}

export async function handleIdentity(e, host = globalThis.Bot) {
  const message = String(e.msg || '').trim()
  if (!new RegExp(identityCommand).test(message)) return false
  if (!privateMessage(e)) {
    await send(e, '请私聊机器人发送 #QQ身份。主人可在私聊发送 #QQ绑定管理，查看申请和群成员资料后确认。')
    return true
  }
  const match = parseCommand.exec(message)
  if (!match) return false
  const [, command, tail] = match
  const args = tail.trim().split(/\s+/).filter(Boolean)
  const ownerCommands = ['绑定管理', '绑定群', '查绑定', '纠正绑定', '群管理', '查看群', '群成员', '申请详情', '批准绑定', '拒绝绑定', '解绑群']
  if (ownerCommands.includes(command) && !e.isMaster) {
    await send(e, '这项操作需要主人在私聊中完成。可以先发送 #QQ身份，提交自己的 QQ 号申请。')
    return true
  }
  try {
    switch (command) {
      case '身份': await home(e, host); break
      case '绑定': await (args.length ? requestUser(e, host, args[0]) : home(e, host)); break
      case '绑定管理': await management(e, host, args[0]); break
      case '查绑定': await lookupUser(e, host, args[0], args[1]); break
      case '纠正绑定': {
        if (args.length !== 3) throw new Error('请先按 QQ 号查绑定，再选择要纠正的机器人账号。')
        await unbind(e, host, 'user', ...args)
        break
      }
      case '群管理': await groups(e, host, args[0]); break
      case '查看群': await showGroup(e, host, ...args); break
      case '群成员': await groupMembers(e, host, ...args); break
      case '绑定群': await requestGroup(e, host, ...args); break
      case '申请详情': await ticketDetails(e, host, args[0]); break
      case '确认绑定': await approve(e, host, args[0], true); break
      case '批准绑定': await approve(e, host, args[0], false); break
      case '拒绝绑定': {
        const { account, ticket } = findTicket(host, args[0])
        pending(ticket)
        await account.identityStore.reject(ticket.code, { actor: actor(e) })
        await send(e, '申请已拒绝。', [[button('继续管理', '#QQ绑定管理')]])
        break
      }
      case '取消绑定': await cancel(e, host, args[0]); break
      case '解绑': await unbind(e, host); break
      case '解绑群': await unbind(e, host, 'group', ...args); break
      case '确认解绑': await confirmUnbind(e, host, args[0]); break
    }
  } catch (error) {
    await send(e, error.message || '绑定操作暂时失败，请稍后重试。')
  }
  return true
}
