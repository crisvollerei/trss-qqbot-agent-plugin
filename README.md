<h1 align="center">QQ Bot for TRSS-Yunzai</h1>
<p align="center">用手机 QQ 扫一次码，让现有的云崽插件接上 QQ 开放平台。</p>
<p align="center">
  <img alt="TRSS-Yunzai 适配器" src="https://img.shields.io/badge/TRSS--Yunzai-适配器-147D76?style=flat-square">
  <img alt="Node.js 20 及以上" src="https://img.shields.io/badge/Node.js-20%2B-427A33?style=flat-square">
  <img alt="传输方式" src="https://img.shields.io/badge/QQ_Bot-WebSocket_%C2%B7_Webhook-296FC2?style=flat-square">
</p>

在 QQ 私聊里发一条指令，或在群里 @机器人，原有插件就能照常通过 `e.reply()` 回复。默认使用 WebSocket，家里的电脑或没有公网回调地址的服务器也可以接入。每个云崽实例可绑定一个官方机器人。

## 安装与扫码

在 **云崽根目录** 运行这一条命令，然后按平时的方式重启云崽。

```sh
git clone --depth 1 https://github.com/crisvollerei/trss-qqbot-agent-plugin.git plugins/trss-qqbot-agent-plugin
```

1. **找到二维码。** 第一次启动会自动安装锁定版本的依赖。等日志提示扫码后，在机器人所在机器上打开 `plugins/trss-qqbot-agent-plugin/qqbot-bind.png`。使用面板或容器部署时，也可以从文件管理器下载这张图。
2. **用手机 QQ 扫码。** 在手机 QQ 里点「扫一扫」，扫描图片或从相册选取，按腾讯页面提示完成授权。保持云崽运行；二维码过期时，重新打开同一个文件即可看到新码。
3. **试着聊一句。** 日志出现 `qqbot_<AppID> 已就绪` 后，私聊发送 `#QQ接入信息`。能收到机器人和当前用户的标识，就说明收发已打通。在有权限的测试群里 @机器人发送同一条指令，还能看到群标识。

> **下次开机**　扫码成功后，插件会保存 `account.local.json`，移除二维码，并在当前进程直接登录。以后重启会复用同一账号。尚未绑定就重启时，会在同一路径生成新码。二维码和账号文件请只给实际绑定人使用。

需要 Git、Node.js 20+ 和 npm。首次启动需要访问 npm 和腾讯服务，云崽进程需要对插件目录有写权限。依赖保存在插件自己的 `.runtime/`。更新可在云崽根目录运行 `git -C plugins/trss-qqbot-agent-plugin pull --ff-only`，然后重启。

## 沿用原来的 QQ 号和群号

从 0.3.0 起，按 `e.user_id` 或 `e.group_id` 保存资料的插件可以直接使用已确认的数字号码。可以一个人、一个群地绑定，其他人照常使用官方机器人。

| 谁来操作 | 从哪里开始 | 怎么完成 |
| --- | --- | --- |
| 用户绑定自己的 QQ | 私聊**官方机器人**发 `#QQ身份`，点「填写我的 QQ 号」，也可以直接发 `#QQ绑定123456789` | 使用填写的那个 QQ 私聊同一云崽上的旧 OneBot 机器人，发送申请页给出的 `#QQ确认绑定 …`。旧入口已经停用时，请主人核实归属并批准。申请 24 小时有效。 |
| 主人确认用户 | 在主人私聊发 `#QQ绑定管理` | 点开申请，核对申请号码、已观察到的昵称、群名片和发言群，再点「确认归属并绑定」。可随时打开此菜单查看待办。 |
| 主人确认群 | 先让熟悉的成员在目标群 @官方机器人发 `#QQ接入信息`，再由主人**私聊**发 `#QQ群管理` | 选群，查看近期发言成员、昵称、群名片和最近出现时间。平台返回群名、角色、总人数时也会显示。填写群号，核对预览后确认。 |

主人可以从官方机器人私聊进入菜单，也可以在同一云崽的 OneBot 主人私聊里使用可复制命令。成员名单来自实际收到的事件，每群最多保留 100 位近期发言成员。遇到同名群或群名缺失时，可以请认识的成员在目标群里发一条能投递给机器人的消息，再刷新群列表。

确认从下一条消息生效。输错号码时，用户在 `#QQ身份` 点「解除绑定」，主人可以从 `#QQ绑定管理` 按 QQ 号查找并解除错误归属。群号可在群资料页解除。解除操作均有二次确认。

**备份**　插件目录里的 `identity.local.json` 保存号码对应关系、申请和最近观察到的成员资料。请和扫码账号文件 `account.local.json` 一起放进私有备份或持久化卷。这两个文件都已加入 `.gitignore`。

<details>
<summary><strong>哪些旧资料会接上？</strong></summary>

- 已确认用户的 `e.user_id`、`e.sender.user_id`、群消息中的用户 @ 和已确认群的 `e.group_id` 都是数字。按这些字段读写的插件会使用该号码原有的数据。解除后，新消息恢复使用原 OpenID 档案。两个档案各自保留原处，绑定期间写入数字档的内容也留在数字档。
- 平台仍按 OpenID 收发消息。映射按 AppID 保存，同一 AppID 的私聊和群成员原始 OpenID 相同时，共用一项用户绑定。原始 OpenID 不同的用户身份会分开处理，昵称和群名片仅供主人辨认。[腾讯开放平台的唯一身份机制](https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/api-call-guide.html#唯一身份机制)
- 机器人自己的 `e.self_id` 仍是 `qqbot_<AppID>`。例如呱瓜按 QQ 号保存的人物资料可以接上，按「机器人 ID + 群号／用户号」保存的旧会话还需要在聊天插件的查询层关联旧机器人 ID。适配器插件可以从 `e.qqbot` 读取当前事件的原始 OpenID。

</details>

## 已有插件能用什么

| 你在 QQ 里做的事 | 云崽插件收到或调用的内容 |
| --- | --- |
| 私聊发指令、群内 @机器人 | `message.private.friend`、`message.group.normal`，保留真实 @ 对象 |
| 私聊绑定 UID 后去群里查询 | 同一 AppID、同一 OpenID 使用同一个用户标识，群内 @用户查询也使用该标识 |
| 在同一个群里同时提问 | 每次 `e.reply()` 绑定各自的原始消息，多次回复分别使用独立序号 |
| 引用上一条回答 | 有引用索引时可用 `e.reply(text, true)`；读原文用 `e.source` 或 `e.getReply()` |
| 收到带按钮的绑定提示或菜单 | 输入按钮填入指令，云崽 `callback` 命令按钮点击后直接发送，链接按钮打开网址。菜单保留原来的行顺序，每条最多 5 行、每行最多 5 个按钮。 |
| 发图片、语音、视频、文件 | 附件转换为消息段，出站媒体通过官方素材接口上传；格式、大小和发送权限以开放平台为准 |
| 继续运行已有指令 | 云崽负责指令、主人权限和模型调用；Markdown、主动推送和撤回还受平台权限限制 |

群里没有 @ 的发言，只有在平台向当前账号投递普通群消息时，插件才能收到。云崽的 `onlyReplyAt` 还会影响业务插件是否处理。最近记录仅包含本进程实际见过的消息，每个会话保留 64 条，最多 128 个会话。本版覆盖 QQ 私聊和 QQ 群。

官方事件包含群名片、头像和群角色时，会传给云崽的 `sender` 与 `member`。群名通过官方群资料接口在后台补充，成功缓存 5 分钟，接口暂不可用时 1 分钟后重试。完整 QQ 群成员表仍受接口能力限制，`getMemberMap()` 只包含本进程收到过消息的成员。

<details>
<summary><strong>升级到 0.2.3 后，已有 UID 怎么处理</strong></summary>

同一 AppID、同一原始 OpenID 的私聊和群聊统一沿用 `qqbot_<AppID>_c2c_<OpenID>`。名称里的 `c2c` 是为了兼容旧私聊档案保留的前缀。群标识和消息回复目标仍分别按实际群会话处理。

启动时会检查当前账号的旧 `member` 用户档，合并 genshin 中的原神、星铁、绝区零 UID 和 CK 账号引用。私聊档已有有效的默认 UID 优先保留，群用户档用于补齐绑定。旧用户行会保留，完成记录与合并结果在同一数据库事务内保存，后续重启会识别已完成的处理。主人配置和用户黑白名单中的旧 `member` 标识也可继续识别。

如果两个旧档已经分别绑定了不同的主账号，日志会提示冲突，该用户暂时保留原来的私聊、群聊身份。核对并解除冲突的主用户绑定后，重启即可重新处理。迁移出错时日志会给出原因，修复后重启可以重试。

这个旧版升级规则要求 AppID 和原始 OpenID 都相同。要沿用 OneBot 入口下以数字 QQ 号保存的档案，请走上面的 `#QQ身份` 绑定流程。

</details>

<details>
<summary><strong>按钮权限、点击行为与回退</strong></summary>

菜单通过 Markdown 和 QQ 自定义键盘发送。QQ 明确返回自定义键盘未开放时，公共操作会改为可点击的 Markdown 指令链接。私聊的立即执行命令可以直接发送，群聊链接会先填入输入框，确认后发送。QQ 明确拒绝原生 Markdown 时，菜单显示可复制指令。日志会说明回退原因，重启后重新检测权限。网络超时或限流会返回发送错误。

云崽 `input` 按钮遵循 `send` 开关，字符串 `callback` 作为用户发送的命令进入正常云崽处理流程。`QQBot.render_data` 和 `QQBot.action` 的链接、输入指令覆盖字段可用。显式使用 `QQBot.action.type = 1` 的后台交互回调仍需专门实现，当前会明确报错。

指定用户或管理员按钮保留权限限制。私聊中仅对已在允许名单内的收件人启用按钮。回退文字和链接隐藏受限操作的指令内容。官方账号能否显示并使用自定义键盘，仍取决于平台实际开放的能力。

游戏菜单中的命令由原神、喵喵等业务插件决定。例如 UID 总览中的 `#面板` 是原神插件提供的通用菜单项，星铁指令使用业务插件提供的 `*面板`、`*更新面板`。

</details>

<details>
<summary><strong>主人权限、白名单与旧版游戏账号关联</strong></summary>

还没有设置官方入口主人时，在官方**私聊**发送 `#设置主人`，按云崽原生流程输入日志验证码。也可在私聊发 `#QQ接入信息`，把 `机器人标识:当前用户标识` 加进 `config/config/other.yaml` 的 `master` 列表。如果启用了用户白名单，请先允许本人未绑定时的官方标识进入私聊。群号未确认时，群白名单可以使用官方群标识。

只需要共享 genshin 游戏数据时，也可以沿用它原有的 `#绑定用户`。先在旧 QQ 入口申请，把绑定命令发到官方入口，再回旧入口接受。该命令属于 genshin，作用于 UID/CK 查询。上面的 `#QQ身份` 属于适配器，作用于云崽事件提供的用户号。

多个机器人同时在一个群里运行时，各入口都可能收到并处理相同指令。绑定群号后，官方入口和 OneBot 各自计算群冷却与个人冷却，时长沿用该数字群号的云崽配置。

</details>

<details>
<summary><strong>手动配置、已有账号与更换绑定</strong></summary>

账号信息按以下顺序读取：云崽服务进程的环境变量 `QQBOT_APP_ID`、`QQBOT_APP_SECRET`，插件目录 `config.local.json` 中的凭据，最后是扫码生成的 `account.local.json`。环境变量要成对设置。0.1.0 的配置可直接沿用。

```json
{
  "appId": "123456789",
  "appSecret": "替换为开放平台发放的 AppSecret"
}
```

需要更换账号时，停止云崽，将原有账号文件移到安全位置，并检查手动配置及环境变量中是否仍有旧凭据。再次启动后打开新生成的二维码。如果日志显示鉴权失败，请先核对当前 AppSecret。一个 AppID 同时只运行一个接收端。

</details>

<details>
<summary><strong>使用公网 HTTPS 回调（Webhook）</strong></summary>

在插件目录的 `config.local.json` 中设置传输模式，可与手动凭据写在同一个对象里，也可配合扫码绑定使用。

```json
{
  "transport": "webhook",
  "webhook": { "port": 18766, "path": "/qqbot/events" }
}
```

重启后，把公网 HTTPS 的 `/qqbot/events` 反向代理到该端口，保留原始请求体和 QQ 签名头。在开放平台填写完整回调 URL 并订阅所需消息事件。日志显示 Webhook 已就绪表示本地开始监听，最后用 QQ 发一条消息验证平台回调。

</details>

<details>
<summary><strong>排查首次启动</strong></summary>

- **目录里没有 PNG。** 查看云崽的 `QQBot-Agent` 日志。已配账号时会直接登录；全新安装先准备依赖；向腾讯申请二维码失败会定时重试。请确保 npm 在云崽服务的 PATH 中，插件目录可写。
- **打开的还是过期二维码。** 关闭图片预览后重新打开，使用面板时重新下载。手机确认前请保持机器人进程在线。
- **私聊能回，群里没反应。** 在目标群 @官方机器人发 `#QQ接入信息`。从 0.3.1 起，适配器收到这条群指令会先记一行 `官方入口收到 #QQ接入信息`。只有 OneBot 的 `[CQ:at]` 记录时，先核对 @ 的账号、官方连接和群事件投递；看到官方收件行但没有回复时，再检查云崽群白名单、插件启用和冷却设置。
- **开发验证。** 在插件目录运行 `npm ci`、`npm test`。测试使用本地网关和测试凭据。

</details>

## 项目依据

收发、鉴权和重连使用腾讯的 [QQ Bot Node.js SDK](https://github.com/tencent-connect/qqbot-nodejs)，扫码使用 [QQBot Connector](https://www.npmjs.com/package/@tencent-connect/qqbot-connector)。接入方式参考 [DeepSeek Harness QQ Bot](https://github.com/tencent-connect/dsh-qqbot) 和 [OpenClaw QQ Bot](https://github.com/tencent-connect/openclaw-qqbot)，框架事件对接参考 [TRSS-Yunzai](https://github.com/TimeRainStarSky/Yunzai)。统一用户标识与资料字段参考 [原版 QQBot 插件](https://github.com/TimeRainStarSky/Yunzai-QQBot-Plugin) 和 [dndss 维护版](https://github.com/dndss/Yunzai-QQBot-Plugin)。
