import { validId } from './messages.js'

function text(...values) {
  return values.find(value => typeof value === 'string' && value.trim())
}

export function senderInfo(msg, userId) {
  const author = msg.raw?.author ?? {}
  const group = msg.kind === 'group'
  // QQ's member_role uses these string values. Unknown additions grant no role.
  const role = group && ['member', 'owner', 'admin'].includes(author.member_role)
    ? author.member_role : undefined
  const card = group ? text(author.member_nickname, msg.raw?.member_nickname) : undefined
  const avatar = text(msg.author?.avatar, author.avatar, author.user_avatar)
  const unionOpenid = text(author.union_openid)
  return {
    user_id: userId,
    nickname: text(msg.author?.name, author.username) || userId,
    ...(avatar && { avatar }),
    ...(card && { card }),
    ...(unionOpenid && { union_openid: unionOpenid }),
    role,
    member_role: role,
    is_owner: role === 'owner',
    is_admin: role === 'owner' || role === 'admin',
  }
}

export function groupInfo(msg, groupId, previous = {}) {
  const raw = msg.raw ?? {}
  const info = { ...previous, group_id: groupId,
    group_name: text(raw.group_name, previous.group_name) || groupId }
  const unionOpenid = text(raw.union_group_openid)
  if (unionOpenid) info.union_group_openid = unionOpenid
  if (Number.isInteger(raw.group_member_num) && raw.group_member_num >= 0) {
    info.group_member_num = raw.group_member_num
    info.member_count = raw.group_member_num
  }
  return info
}

// Each account owns a loader so OpenIDs from different applications never share a cache.
export function createGroupInfoLoader(sdk, { now = Date.now, ttlMs = 300000, retryMs = 60000 } = {}) {
  const cache = new Map()
  return async (openid, groupId, previous = {}) => {
    if (!validId(openid)) throw new Error('群资料查询需要有效的群 OpenID。')
    if (typeof sdk.api?.get !== 'function') return groupInfo({}, groupId, previous)
    let entry = cache.get(openid)
    if (!entry || entry.expires <= now()) {
      entry = { expires: Infinity }
      entry.value = (async () => {
        try {
          const raw = await sdk.api.get(`/v2/groups/${openid}/info`)
          if (!text(raw?.group_name) || (raw.group_openid && raw.group_openid !== openid)) {
            throw new Error('群资料响应缺少群名或返回了其他群。')
          }
          entry.expires = now() + ttlMs
          return raw
        } catch {
          entry.expires = now() + retryMs
          return {}
        }
      })()
      cache.delete(openid)
      cache.set(openid, entry)
      if (cache.size > 1024) cache.delete(cache.keys().next().value)
    }
    return groupInfo({ raw: await entry.value }, groupId, previous)
  }
}
