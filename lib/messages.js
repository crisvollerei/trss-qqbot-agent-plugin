import { fileURLToPath } from 'node:url'

export const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value)

export function inboundSegments(msg, selfId, appId, botUserId, memberId) {
  const segments = []
  const mentions = new Map()
  const seen = new Set()
  if (msg.kind === 'group') {
    for (const mention of msg.mentions ?? []) {
      const openid = mention.member_openid || mention.user_openid || mention.id
      const qq = mention.scope === 'all' ? 'all' : mention.is_you ? selfId : validId(openid) ? memberId(openid) : null
      if (!qq) continue
      for (const id of [mention.id, openid, qq]) if (id) mentions.set(id, qq)
    }
    for (const id of [appId, botUserId]) if (id) mentions.set(id, selfId)
  }
  const content = msg.content ?? ''
  const pattern = /<@!?([\w-]+)>|<qqbot-at-user\s+id="([\w-]+)"\s*\/>/g
  let start = 0
  for (const match of content.matchAll(pattern)) {
    const qq = mentions.get(match[1] ?? match[2])
    if (!qq) continue
    if (match.index > start) segments.push({ type: 'text', text: content.slice(start, match.index) })
    segments.push({ type: 'at', qq })
    seen.add(qq)
    start = match.index + match[0].length
  }
  if (start < content.length) segments.push({ type: 'text', text: content.slice(start) })
  // Some group events deliver the targets only in metadata, with no text marker.
  const metadata = new Set((msg.mentions ?? []).map(m => m.scope === 'all' ? 'all' : m.is_you ? selfId : mentions.get(m.member_openid || m.user_openid || m.id)))
  if (msg.rawEventType === 'GROUP_AT_MESSAGE_CREATE') metadata.add(selfId)
  segments.unshift(...Array.from(metadata).filter(qq => qq && !seen.has(qq)).map(qq => ({ type: 'at', qq })))
  return segments.concat(attachmentSegments(msg.attachments))
}

export function attachmentSegments(attachments = []) {
  return attachments.flatMap(att => {
    const mime = String(att.content_type ?? '').toLowerCase()
    const type = mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' :
      /^(audio\/|voice)|silk|amr/.test(mime) ? 'record' : 'file'
    let url = (type === 'record' && att.voice_wav_url) || att.url
    if (url?.startsWith('//')) url = `https:${url}`
    if (!/^https?:\/\//i.test(url)) return []
    return [{ type, file: url, url, name: att.filename, ...(att.asr_refer_text && { text: att.asr_refer_text }) }]
  })
}

// QQ OpenAPI file_type values for /v2/{groups,users}/{openid}/files.
const mediaTypes = new Map(Object.entries({ image: 1, video: 2, record: 3, audio: 3, file: 4 }))

function mediaSource(file) {
  if (file instanceof Uint8Array) return { buffer: Buffer.from(file.buffer, file.byteOffset, file.byteLength) }
  if (typeof file !== 'string' || !file) throw new Error('媒体消息缺少有效的文件或 URL。')
  if (/^https?:\/\//i.test(file)) return { url: file }
  if (file.startsWith('base64://')) return { buffer: Buffer.from(file.slice(9), 'base64') }
  if (file.startsWith('file://')) return { localPath: fileURLToPath(file) }
  return { localPath: file }
}

function buttonLines(rows) {
  if (!Array.isArray(rows)) return []
  const lines = []
  for (const button of rows.flat()) {
    if (!button || typeof button !== 'object') continue
    const label = typeof button.text === 'string' ? button.text.trim() : ''
    // Only public input and link actions have a usable plain-text equivalent.
    // Callback data and permission-scoped actions must stay inside the button.
    let action = ''
    if (!button.permission && !button.QQBot?.action && !button.callback) {
      if (typeof button.input === 'string') action = button.input.trim()
      else if (typeof button.link === 'string' && /^https?:\/\//i.test(button.link)) action = button.link
    }
    if (action) lines.push(label && label !== action ? `${label}：${action}` : action)
    else if (label) lines.push(`${label}（需交互按钮）`)
  }
  return lines
}

export function outgoing(message, mentionId) {
  const parts = []
  let text = '', quote
  const flush = () => {
    if (text) parts.push({ content: text })
    text = ''
  }
  function add(item) {
    if (Array.isArray(item)) return item.forEach(add)
    if (typeof item === 'string' || typeof item === 'number') { text += item; return }
    if (!item || typeof item !== 'object') throw new Error('无效的云崽消息段。')
    if (item.type === 'reply') { quote = item.id; return }
    if (item.type === 'text') { text += item.text ?? ''; return }
    if (item.type === 'at') {
      text += item.qq === 'all' ? '<qqbot-at-everyone />' : `<qqbot-at-user id="${mentionId(item.qq)}" />`
      return
    }
    if (item.type === 'node' && Array.isArray(item.data)) {
      item.data.forEach((node, i) => { if (i) text += '\n'; add(node.message) })
      return
    }
    if (item.type === 'button') {
      const lines = buttonLines(item.data)
      if (lines.length) {
        if (text && !text.endsWith('\n')) text += '\n'
        text += `${lines.join('\n')}\n`
      }
      return
    }
    flush()
    if (mediaTypes.has(item.type)) {
      parts.push({ upload: { fileType: mediaTypes.get(item.type), ...mediaSource(item.file ?? item.url), fileName: item.name } })
    } else if (item.type === 'markdown') {
      const markdown = typeof item.data === 'string' ? { content: item.data } : item.data
      if (!markdown?.content && !markdown?.custom_template_id) throw new Error('Markdown 消息缺少正文或模板。')
      parts.push({ markdown })
    } else throw new Error(`QQ 接口适配器不支持消息段 ${item.type}。`)
  }
  add(message)
  flush()
  if (!parts.length) throw new Error('消息没有可发送的内容。')
  return { parts, quote }
}
