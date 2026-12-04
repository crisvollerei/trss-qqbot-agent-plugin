function escapeMarkdown(value) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\\`*_{}\[\]()#+\-.!|]/g, '\\$&')
}

function permissionFor(button, action, { resolveUser, scope, targetUser }) {
  let permission = { ...(action.permission ?? { type: 2 }) }
  if (button.permission === 'admin') permission = { type: 1 }
  else if (button.permission != null && button.permission !== false) {
    const users = Array.isArray(button.permission) ? button.permission : [button.permission]
    permission = { type: 0, specify_user_ids: users }
  }
  if (permission.type === 0) {
    if (!Array.isArray(permission.specify_user_ids) || !permission.specify_user_ids.length) {
      throw new Error('指定用户按钮需要至少一个获授权用户。')
    }
    if (typeof resolveUser !== 'function') throw new Error('指定用户按钮缺少 OpenID 转换方法。')
    permission.specify_user_ids = permission.specify_user_ids.map(id => {
      const resolved = resolveUser(id)
      if (typeof resolved !== 'string' || !resolved) throw new Error('按钮授权用户的 OpenID 无效。')
      return resolved
    })
    if (scope === 'c2c' && permission.specify_user_ids.includes(targetUser)) return { type: 2 }
  }
  return permission
}

function convertButton(button, index, options) {
  if (!button) return undefined
  if (typeof button !== 'object' || Array.isArray(button)) throw new Error('按钮配置必须是对象。')
  let action
  if (button.input) action = { type: 2, data: button.input, enter: button.send ?? false }
  else if (button.callback) {
    if (typeof button.callback !== 'string') throw new Error('云崽 callback 按钮必须提供字符串命令。')
    action = { type: 2, data: button.callback, enter: true }
  } else if (button.link) action = { type: 0, data: button.link }
  action = { permission: { type: 2 }, unsupport_tips: '请升级 QQ 后使用此按钮', ...action, ...button.QQBot?.action }
  if (action.type == null) return undefined
  if (action.type === 1) throw new Error('原生 QQ 回调按钮 type=1 需要交互事件处理，当前请使用字符串 callback 或 type=2 命令按钮。')
  if (action.type !== 0 && action.type !== 2) throw new Error(`不支持 QQ 按钮动作类型 ${action.type}。`)
  if (typeof action.data !== 'string' || !action.data.trim()) throw new Error('QQ 按钮动作缺少有效的字符串内容。')
  action.permission = permissionFor(button, action, options)
  const render = { label: button.text, visited_label: button.clicked_text, style: 1, ...button.QQBot?.render_data }
  if (typeof render.label !== 'string' || !render.label.trim()) throw new Error('QQ 按钮缺少显示文字。')
  render.visited_label ??= render.label
  return { id: `button_${index}`, render_data: render, action }
}

function fallbackFor(button, scope) {
  const label = button.render_data.label
  const { action } = button
  if (action.permission.type !== 2) {
    const text = `${label}（仅限获授权用户操作）`
    return { text, markdown: escapeMarkdown(text) }
  }
  const text = label === action.data ? action.data : `${label}：${action.data}`
  if (action.type === 0 && /^https?:\/\//i.test(action.data)) {
    const url = action.data.replace(/[\s<>()[\]\\]/g, c => encodeURIComponent(c).replace(/[()]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`))
    return { text, markdown: `[${escapeMarkdown(label)}](${url})` }
  }
  if (action.type === 2 && [...action.data].length <= 100 && [...label].length <= 100) {
    const command = encodeURIComponent(action.data)
    const markdown = scope === 'c2c' && action.enter
      ? `${escapeMarkdown(label)}：<qqbot-cmd-enter text="${command}" />`
      : `<qqbot-cmd-input text="${command}" show="${encodeURIComponent(label)}" reference="false" />`
    return { text, markdown }
  }
  return { text, markdown: escapeMarkdown(text) }
}

export function buildButtonPages(data, options = {}) {
  if (!Array.isArray(data)) throw new Error('按钮消息需要二维按钮数组。')
  const rows = []
  let index = 0
  for (const row of data) {
    const buttons = (Array.isArray(row) ? row : [row])
      .map(button => convertButton(button, ++index, options)).filter(Boolean)
    for (let offset = 0; offset < buttons.length; offset += 5) rows.push({ buttons: buttons.slice(offset, offset + 5) })
  }
  const pages = []
  for (let offset = 0; offset < rows.length; offset += 5) {
    const pageRows = rows.slice(offset, offset + 5)
    const fallbackRows = pageRows.map(row => row.buttons.map(button => fallbackFor(button, options.scope)))
    pages.push({
      keyboard: { content: { rows: pageRows } },
      fallback: fallbackRows.map(row => row.map(button => button.text).join('　')).join('\n'),
      fallbackMarkdown: fallbackRows.map(row => row.map(button => button.markdown).join('　')).join('\n\n'),
    })
  }
  return pages
}
