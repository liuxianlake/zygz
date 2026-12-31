# PANLIAN 自动签到（Loon 插件）

Loon 远程插件：每天自动完成 PANLIAN（pinglian.lol）每日签到，签到成功当天解锁查看配额 +20 次，并推送通知。

该站签到无人机验证、没有连续奖励与积分；「添加链接 +10」任务需要真的添加网盘链接，本插件不做。

## 文件

| 文件 | 作用 |
| --- | --- |
| `pinglian-checkin.plugin` | 插件主文件（安装入口） |
| `pinglian-checkin.js` | 签到脚本（cron 定时；测试/补签点它的运行按钮） |
| `pinglian-cookie.js` | 浏览网站时按需捕获/校验 Cookie（request 阶段） |
插件图标直接引用站点原图 `https://pinglian.lol/panli.png`（蓝底白字 P）。

## 安装

Loon →「配置」→「插件」→「+」→ 从链接安装：
`https://raw.githubusercontent.com/liuxianlake/zygz/main/loonplugin/pinglian/pinglian-checkin.plugin`

需要 Loon ≥ 3.5.1(983)，iOS / iPadOS，MitM 需开启且证书已信任（`[Mitm] hostname` 已覆盖 `pinglian.lol`）。

## 首次使用

1. 安装插件后，在手机浏览器打开 https://pinglian.lol 并登录一次，收到「✅ Cookie 已捕获并通过登录校验」通知即捕获成功。
2. 点插件里定时脚本「PANLIAN自动签到」的运行按钮测试一次，收到「✅ 签到成功」通知即完成；之后每天按设定时间自动签到。

## 参数

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| Cookie捕获策略 `capture_mode` | `auto` | `auto`：仅在没有 Cookie 或签到提示失效后才重新捕获（推荐）；`always`：每次浏览都校验并更新 |
| 定时时间 `cron_expr` | `10 8 * * *` | 默认每天 8:10 |
| 签到通知 `notify` | 开 | 签到结果推送到系统通知 |
| 已签到也通知 `notify_when_signed` | 关 | 关闭时今日已签到静默 |

## 流程

1. 读已捕获的 Cookie（连同捕获时的 `X-LP-Device` 设备标识与 User-Agent 一并复用）。
2. `GET /api/tasks` 查状态：未登录 → 标记 Cookie 失效并通知重新登录捕获；今日已签到 → 结束。
3. `POST /api/tasks/checkin` 提交签到（与网页点「立即签到」发的请求一致）。
4. 再 `GET /api/tasks` 复核 `checkin.done`，确认后通知奖励与今日额度，不靠提示文字判断成败。

所有请求显式 `insecure: false`（严格校验证书），Cookie 只发往 `pinglian.lol` 本站；捕获写入前先用接口校验登录态，游客态 Cookie 不会覆盖已存的好 Cookie。

## 排障

- 通知「🔑 Cookie 已失效 / 还没有 Cookie」：在手机浏览器打开 pinglian.lol 重新登录一次，Cookie 会自动更新。
- 通知「⚠️ 签到失败（网络问题）」：稍后点定时脚本的运行按钮补签；脚本对网络失败已自动延迟重试。
- 通知「⚠️ 签到结果未确认」：打开网站任务页确认是否已签到，未签到再点运行按钮重试。

存储键：`pinglian_cookie` / `pinglian_device` / `pinglian_ua` / `pinglian_cookie_ts` / `pinglian_cookie_invalid`（及捕获去重用的指纹键，不存 Cookie 明文副本）。
