# South-Plus 签到（Loon 插件）

Loon 远程插件：South-Plus 论坛日常 + 周常任务自动签到；浏览论坛时自动捕获/刷新 Cookie。

## 文件

| 文件 | 作用 |
| --- | --- |
| `South-Plus.plugin` | 插件主文件（安装入口） |
| `South-Plus_checkin.js` | 签到脚本（cron / 手动），日常 cid=15、周常 cid=14 |
| `south-plus-cookie.js` | 浏览论坛时自动捕获/刷新 Cookie（request 阶段） |
| `icon.png` | 插件图标 |

## 安装

Loon →「配置」→「插件」→「+」→ 从链接安装：
`https://raw.githubusercontent.com/liuxianlake/zygz/main/loonplugin/southplus/South-Plus.plugin`

需要 Loon ≥ 3.5.1(983)，iOS / iPadOS。`[Mitm] hostname = south-plus.net, *.south-plus.net`。

## 参数

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| 定时时间 `cron_expr` | `30 7 * * *` | 默认每天 7:30 |

## 流程

任务中心页 → 新任务页 → 领取（`actions=job&cid=`）→ 进行中任务页 → 完成（`actions=job2&cid=`）。
判定：领取响应含 `success`+`完成` 才算领到；完成响应含「已经完成」= 成功；「还没超过/距离上次」= 未刷新；「您还没有登录」= Cookie 失效。

通知：标题固定 `South-Plus`，副标题 = 日常任务状态，正文 = 周常任务状态（✅ 成功 / ❌ 失败 / ⏳ 未刷新）。

## 排障

- 通知「❌ Cookie 已失效 / 缺失」：点通知去论坛登录一次，Cookie 会自动更新。
- 持续「❌ 失败（异常）」：多见于脚本内的 `verify` 校验值过期，需重新抓包确认。
- 请求均带 8 秒超时并显式 `insecure: false`；插件脚本 timeout 为 120 秒。

存储键：`south_cookie` / `south_ua`。
