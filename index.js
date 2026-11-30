import { createAdapter } from './lib/adapter.js'

if (!Bot.adapter.some(adapter => adapter.id === 'QQBot-Agent')) Bot.adapter.push(createAdapter(Bot))

export class QQConnectionInfo extends plugin {
  constructor() {
    super({ name: 'QQ 官方接入信息', event: 'message', priority: 1,
      rule: [{ reg: '^#QQ接入信息$', fnc: 'show' }] })
  }

  async show(e) {
    if (e.bot?.adapter?.id !== 'QQBot-Agent') return false
    await e.reply([`机器人 ${e.self_id}`, `当前用户 ${e.user_id}`, e.group_id && `当前群 ${e.group_id}`].filter(Boolean).join('\n'))
    return true
  }
}
