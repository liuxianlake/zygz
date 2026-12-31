# 癫影自动签到（Loon 插件）

Loon 远程插件：每天自动完成癫影（m.dian115.com，站内英文名 MADREEL）每日签到赚积分，并推送通知。

签到两种模式，每天只能选一种：

- **运气签到 `lucky`（默认）**：49% 概率拿普通积分的 3~10 倍，10% 拿 1 倍，20% 空签 0 分，21% 倒扣 1 倍。
- **普通签到 `normal`**：稳稳拿到当日积分。

## 文件

| 文件 | 作用 |
| --- | --- |
| `dian115-checkin.plugin` | 插件主文件（安装入口） |
| `dian115-checkin.js` | 签到脚本（cron 定时；测试/补签点它的运行按钮） |
| `dian115-cookie.js` | 浏览网站时按需捕获/校验 Cookie（request 阶段） |

插件图标直接引用站点原图 `https://m.dian115.com/icons/apple-touch-icon.png`。

## 安装

Loon →「配置」→「插件」→「+」→ 从链接安装：
`https://raw.githubusercontent.com/liuxianlake/zygz/main/loonplugin/dian115/dian115-checkin.plugin`

需要 Loon ≥ 3.5.1(983)，iOS / iPadOS，MitM 需开启且证书已信任（`[Mitm] hostname` 已覆盖 `m.dian115.com` 与 `dian115.com`）。

## 首次使用

1. 安装插件后，在手机浏览器打开 https://m.dian115.com 并登录一次，收到「✅ Cookie 已捕获并通过登录校验」通知即捕获成功。
2. 点插件里定时脚本「癫影自动签到」的运行按钮测试一次，收到签到结果通知即完成；之后每天按设定时间自动签到。

## 参数

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| 签到模式 `signin_mode` | `lucky` | `lucky` 运气签到 / `normal` 普通签到 |
| Cookie捕获策略 `capture_mode` | `auto` | `auto`：仅在没有 Cookie 或签到提示失效后才重新捕获（推荐）；`always`：每次浏览都校验并更新 |
| 定时时间 `cron_expr` | `20 8 * * *` | 默认每天 8:20 |
| 签到通知 `notify` | 开 | 签到结果推送到系统通知 |
| 已签到也通知 `notify_when_signed` | 关 | 关闭时今日已签到静默 |

## 流程与浏览器验证

该站每个接口请求都要带浏览器验证凭证与数字签名（`portal-browser-request/v2`），普通带 Cookie 发请求会被拒。本插件在脚本内纯 JS 复刻了网页端的验证流程：

1. `GET /api/portal/auth/browser-challenge` 取临时凭证（proof）。
2. 临时生成一对 P-256 密钥（不落盘），`POST /api/portal/auth/browser-session` 换取 `session_id`。
3. 每个请求用 ECDSA P-256 + SHA-256 对 `portal-browser-request/v2 {session_id} {方法} {路径} {时间戳} {随机串}` 签名，带上 `X-Portal-Browser-*` 头发送。
4. `GET /api/portal/me` 读积分 → `POST /api/portal/signin {mode}` 提交 → 再读积分复核并通知。

Loon 脚本环境没有 WebCrypto，SHA-256 / HMAC / ECDSA（RFC 6979 确定性 k）均为脚本内纯 JS 实现（BigInt），已用 Node 标准库交叉验证签名可被正常验签。验证被拒时自动重建会话重试一次（与网页端一致）；网络失败延迟重试；`already_signed` 视为今日已签到。

所有请求显式 `insecure: false`（严格校验证书），Cookie 只发往 `m.dian115.com` 本站；捕获写入前先走浏览器验证并用 `/me` 校验登录态，游客态 Cookie 不会覆盖已存的好 Cookie。

## 排障

- 通知「🔑 Cookie 已失效 / 还没有 Cookie」：在手机浏览器打开 m.dian115.com 重新登录一次，Cookie 会自动更新。
- 通知「⚠️ 签到失败（浏览器验证未通过）」：今日签到还没被消耗，先手动签到，并把脚本日志留存排查（多半是站点改了验证协议）。
- 通知「⚠️ 签到失败（网络问题）」：稍后点定时脚本的运行按钮补签。

存储键：`dian115_cookie` / `dian115_ua` / `dian115_cookie_ts` / `dian115_cookie_invalid`（及捕获去重用的指纹键，不存 Cookie 明文副本）。浏览器验证的临时密钥对每次运行重新生成，不保存。
