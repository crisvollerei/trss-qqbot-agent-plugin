import test from 'node:test'
import assert from 'node:assert/strict'
import { buildButtonPages } from '../lib/buttons.js'

const uidMenu = [
  [{ text: '绑定UID', input: '#绑定uid' }, { text: '切换UID', input: '#uid' }, { text: '删除UID', input: '#删除uid' }],
  [{ text: '角色', callback: '#角色' }, { text: '探索', callback: '#探索' }, { text: '武器', callback: '#武器' }, { text: '深渊', callback: '#深渊' }],
  [{ text: '统计', callback: '#练度统计' }, { text: '面板', callback: '#面板' }, { text: '体力', callback: '#体力' }, { text: '原石', callback: '#原石' }],
  [{ text: '留影', callback: '#留影叙佳期' }, { text: '七圣', callback: '#七圣召唤查询牌组' }, { text: '抽卡', callback: '#抽卡记录' }, { text: '充值', callback: '#充值记录' }],
]

test('原神 UID 菜单全部 15 个按钮保留实际命令，输入与立即发送的语义不同', () => {
  const pages = buildButtonPages(uidMenu, { scope: 'c2c' })
  assert.equal(pages.length, 1)
  const rows = pages[0].keyboard.content.rows
  assert.deepEqual(rows.map(row => row.buttons.length), [3, 4, 4, 4])
  const buttons = rows.flatMap(row => row.buttons)
  assert.deepEqual(buttons.map(button => button.action.data), ['#绑定uid', '#uid', '#删除uid', '#角色', '#探索', '#武器', '#深渊', '#练度统计', '#面板', '#体力', '#原石', '#留影叙佳期', '#七圣召唤查询牌组', '#抽卡记录', '#充值记录'])
  assert.deepEqual(buttons.map(button => button.action.enter), [false, false, false, ...Array(12).fill(true)])
  assert.ok(buttons.every(button => button.action.type === 2 && button.action.permission.type === 2))
  assert.equal(new Set(buttons.map(button => button.id)).size, 15)
  assert.match(pages[0].fallback, /面板：#面板/)
  assert.doesNotMatch(pages[0].fallback, /需交互按钮/)
})

test('按钮发送开关、链接和 QQBot 覆盖字段与上游约定一致', () => {
  const [page] = buildButtonPages([[
    { text: '发送', input: '#执行', send: true, clicked_text: '已发送' },
    { text: '覆盖', callback: '#原始', QQBot: { render_data: { label: '帮助', visited_label: '已读', style: 0 }, action: { type: 0, data: 'https://example.org' } } },
    { text: '链接', link: 'https://example.org/path' },
    { QQBot: { render_data: { label: '自定义' }, action: { type: 2, data: '#自定义', enter: false } } },
  ]])
  const [send, override, link, custom] = page.keyboard.content.rows[0].buttons
  assert.equal(send.action.enter, true)
  assert.equal(send.render_data.visited_label, '已发送')
  assert.deepEqual(override.render_data, { label: '帮助', visited_label: '已读', style: 0 })
  assert.equal(override.action.type, 0)
  assert.equal(override.action.data, 'https://example.org')
  assert.equal(link.action.type, 0)
  assert.equal(custom.action.data, '#自定义')
  assert.equal(custom.action.enter, false)
  assert.match(page.fallbackMarkdown, /\[帮助\]\(https:\/\/example.org\)/)
})

test('指定用户与管理员权限保持限制，回退不暴露受限动作且不修改调用方数据', () => {
  const menu = [[
    { text: '个人', callback: '#private-token', permission: ['qqbot_123_c2c_alice', 'qqbot_123_c2c_bob'], QQBot: { action: { permission: { type: 2 } } } },
    { text: '管理', input: '#admin-token', permission: 'admin' },
    { text: '原生限制', input: '#native-token', QQBot: { action: { permission: { type: 0, specify_user_ids: ['qqbot_123_c2c_carol'] } } } },
  ]]
  const original = structuredClone(menu)
  const [page] = buildButtonPages(menu, { resolveUser: id => id.replace('qqbot_123_c2c_', '') })
  assert.deepEqual(page.keyboard.content.rows[0].buttons.map(button => button.action.permission), [
    { type: 0, specify_user_ids: ['alice', 'bob'] }, { type: 1 }, { type: 0, specify_user_ids: ['carol'] },
  ])
  for (const fallback of [page.fallback, page.fallbackMarkdown]) {
    assert.doesNotMatch(fallback, /token/)
    assert.match(fallback, /仅限获授权用户操作/)
  }
  assert.deepEqual(menu, original)
})

test('超宽行与超过五行的菜单分页，顺序与所有按钮保持完整', () => {
  const data = [Array.from({ length: 13 }, (_, i) => ({ text: `按钮${i}`, callback: `#${i}` })), ...Array.from({ length: 4 }, (_, i) => [{ text: `后续${i}`, callback: `#next${i}` }])]
  const pages = buildButtonPages(data)
  assert.deepEqual(pages.map(page => page.keyboard.content.rows.map(row => row.buttons.length)), [[5, 5, 3, 1, 1], [1, 1]])
  assert.deepEqual(pages.flatMap(page => page.keyboard.content.rows.flatMap(row => row.buttons.map(button => button.action.data))), data.flat().map(button => button.callback))
  assert.equal(buildButtonPages([[], [null, undefined, {}], null]).length, 0)
})

test('私聊允许已授权收件人使用自己的按钮，其他用户与群聊仍保留限制', () => {
  const menu = [[
    { text: '自己的菜单', callback: '#自己的面板', permission: ['qqbot_123_c2c_alice', 'qqbot_123_c2c_bob'] },
    { text: '其他人的菜单', callback: '#受限面板', permission: 'qqbot_123_c2c_carol' },
    { text: '管理员操作', callback: '#受限管理', permission: 'admin' },
  ]]
  const original = structuredClone(menu)
  const options = { resolveUser: id => id.replace('qqbot_123_c2c_', ''), scope: 'c2c', targetUser: 'alice' }
  const [privatePage] = buildButtonPages(menu, options)
  assert.deepEqual(privatePage.keyboard.content.rows[0].buttons.map(button => button.action.permission), [
    { type: 2 }, { type: 0, specify_user_ids: ['carol'] }, { type: 1 },
  ])
  assert.match(privatePage.fallback, /#自己的面板/)
  assert.ok(privatePage.fallbackMarkdown.includes(encodeURIComponent('#自己的面板')))
  assert.doesNotMatch(privatePage.fallback, /#受限/)
  assert.ok(!privatePage.fallbackMarkdown.includes(encodeURIComponent('#受限面板')))
  const [groupPage] = buildButtonPages(menu, { ...options, scope: 'group' })
  assert.equal(groupPage.keyboard.content.rows[0].buttons[0].action.permission.type, 0)
  assert.doesNotMatch(groupPage.fallback, /#自己的面板/)
  const [unknownRecipient] = buildButtonPages(menu, { ...options, targetUser: undefined })
  assert.equal(unknownRecipient.keyboard.content.rows[0].buttons[0].action.permission.type, 0)
  assert.deepEqual(menu, original)
})

test('Markdown 回退遵守私聊自动发送与群聊填入、编码和长度限制', () => {
  const data = [[{ text: '点我"<&', input: '#中文 "<&', send: false }, { text: '面板', callback: '#面板' }]]
  const privatePage = buildButtonPages(data, { scope: 'c2c' })[0]
  assert.ok(privatePage.fallbackMarkdown.includes(`text="${encodeURIComponent('#中文 "<&')}" show="${encodeURIComponent('点我"<&')}"`))
  assert.match(privatePage.fallbackMarkdown, /<qqbot-cmd-enter text="%23%E9%9D%A2%E6%9D%BF" \/>/)
  const groupPage = buildButtonPages(data, { scope: 'group' })[0]
  assert.doesNotMatch(groupPage.fallbackMarkdown, /qqbot-cmd-enter/)
  assert.ok(groupPage.fallbackMarkdown.includes(`show="${encodeURIComponent('面板')}"`))
  const [long] = buildButtonPages([[{ text: '<qqbot-cmd-enter>', callback: '#'.repeat(101) }]])
  assert.doesNotMatch(long.fallbackMarkdown, /<qqbot-/)
  assert.match(long.fallbackMarkdown, /&lt;qqbot/)
})

test('不支持的原生回调和非法动作明确报错', () => {
  assert.throws(() => buildButtonPages([[{ text: '回调', callback: {} }]]), /字符串命令/)
  assert.throws(() => buildButtonPages([[{ text: '回调', callback: '#命令', QQBot: { action: { type: 1 } } }]]), /type=1/)
  assert.throws(() => buildButtonPages([[{ text: '异常', QQBot: { action: { type: 99, data: 'x' } } }]]), /动作类型/)
  assert.throws(() => buildButtonPages([[{ text: '异常', input: {} }]]), /字符串内容/)
  assert.throws(() => buildButtonPages([[{ text: '权限', input: '#x', permission: [] }]], { resolveUser: x => x }), /至少一个/)
})
