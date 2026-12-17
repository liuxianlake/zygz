# WorkBuddy 自动签到（Loon 插件）

Loon 远程插件：从手机 App 流量中自动捕获登录态，每日定时领取 WorkBuddy 签到积分；失败会在 11/15/19/23 点自动重试，当天确认完成后不再请求。

## 文件

| 文件 | 作用 |
| --- | --- |
| `workbuddy-checkin.plugin` | 插件主文件（安装入口） |
| `workbuddy-token.js` | 登录态捕获脚本（request 阶段，从 `Authorization: Bearer` + `X-User-Id` 捕获） |
| `workbuddy-checkin.js` | 签到脚本（cron / 手动） |
| `icon.png` | 插件图标 |

## 安装

Loon →「配置」→「插件」→「+」→ 从链接安装：
`https://raw.githubusercontent.com/liuxianlake/zygz/main/loonplugin/workbuddy/workbuddy-checkin.plugin`

需要 Loon ≥ 3.5.1(983)，iOS / iPadOS。`[Mitm] hostname` 已含 `*.workbuddy.cn/.ai`、`*.codebuddy.cn/.ai`、`copilot.tencent.com`。

## 参数

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| 定时时间 `cron_expr` | `0 7,11,15,19,23 * * *` | 7 点签到，失败在 11/15/19/23 点重试；已签到直接跳过 |
| 已签到也通知 `notify_when_signed` | 关 | 开启后已签到也会提示一句 |

## 使用

1. 安装插件后用手机 App 正常请求一次（触发登录态捕获，首次会收到「✅ 规则已命中」探针通知，随后「✅ 登录态捕获成功」）。
2. 到「工具」→「脚本」手动运行「WorkBuddy手动签到」测试。
3. 之后按 cron 自动执行。

脚本不会自行刷新令牌（令牌由 App 刷新、捕获脚本同步），因此不会与 PC 客户端争用登录态。
域名按后缀白名单校验（`workbuddy.cn/.ai`、`codebuddy.cn/.ai`、`copilot.tencent.com` 及其子域）。

## 排障

- 通知「❌ 还没有登录态」：打开一次手机 App 即可自动捕获。
- 通知「❌ 登录态已失效」：打开 App 重新登录，捕获脚本会自动更新 token。
- 签到成功/失败通知标题固定 `WorkBuddy 签到`，积分与连签天数取自接口返回值。

存储键：`wb_access_token` / `wb_user_id` / `wb_token_host` / `wb_token_ts` / `wb_signed_date` / `wb_fail_notify_date` / `wb_probe_seen`。
