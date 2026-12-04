import { createAdapter } from './lib/adapter.js'
import { handleIdentity, identityCommand } from './lib/identity-ui.js'

if (!Bot.adapter.some(adapter => adapter.id === 'QQBot-Agent')) Bot.adapter.push(createAdapter(Bot))

export class QQConnectionInfo extends plugin {
  constructor() {
    super({ name: 'QQ 官方接入信息', event: 'message', priority: 1,
      rule: [{ reg: '^#QQ接入信息$', fnc: 'show' }, { reg: identityCommand, fnc: 'identity' }] })
  }

  async identity(e) { return handleIdentity(e, Bot) }

  async show(e) {
    if (e.bot?.adapter?.id !== 'QQBot-Agent') return false
    const lines = [`机器人 ${e.self_id}`]
    if (e.message_type === 'private') {
      lines.push(`当前用户 ${e.user_id}`)
      await e.reply([lines.join('\n'), { type: 'button', data: [[{ text: '我的 QQ 身份', callback: '#QQ身份' }]] }])
    } else {
      lines.push(`当前群 ${e.group_id}`, '私聊发送 #QQ身份 可查看或绑定自己的 QQ 号。')
      await e.reply(lines.join('\n'))
    }
    return true
  }
}
