# sxsy 自动签到（Loon 插件）

Loon 远程插件：抓取签到验证码图片 → 发给自己 VPS 上的 ddddocr 识别 → 自动提交；识别失败或没配 OCR 时推可点击通知兜底。

## 文件

| 文件 | 作用 |
| --- | --- |
| `sxsy_checkin.plugin` | 插件主文件（安装入口） |
| `sxsy_checkin.js` | 签到脚本（cron / 手动） |
| `sxsy-cookie.js` | 浏览论坛时自动捕获/刷新 Cookie（request 阶段） |
| `icon.png` | 插件图标 |

## 安装

Loon →「配置」→「插件」→「+」→ 从链接安装：
`https://raw.githubusercontent.com/liuxianlake/zygz/main/loonplugin/sxsy/sxsy_checkin.plugin`

需要 Loon ≥ 3.5.1(983)，iOS / iPadOS。`[Mitm] hostname` 已覆盖 `sxsy/sxyx` × `com/org/net/pw/cc/top/xyz` 通配。

## 参数

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| 站点域名 `site_host` | `sxsy33.com` | 可填多个逗号分隔自动择优；最新地址见 https://sxsy.pw |
| 签到插件标识 `sign_plugin` | `sx_signin` | 接口 `plugin.php?id=<此值>:ajax`，站点换插件时改这里 |
| OCR服务地址 `ocr_url` | 空 | 你的 VPS ddddocr 接口，如 `https://VPS:8443/ocr`；留空则只做提醒 |
| OCR服务令牌 `ocr_token` | 空 | 与网关 `X-OCR-Token` 一致 |
| 识别重试次数 `ocr_retry` | `3` | 验证码识别失败换图重试，1~6 |
| 请求超时 `req_timeout` | `20000` | 毫秒；调大时请同步调大脚本 timeout |
| 定时时间 `cron_expr` | `0 8 * * *` | 默认每天 8:00 |
| 已签到也通知 `notify_when_signed` | 关 | 关闭时已签到静默 |

## 流程

1. 域名择优：依次探测首页，找到出现 `formhash` 的可用域名
2. 打开签到页 → 判断是否已签到并抓出验证码图片
3. 未签到：取图 → OCR → 同一张图依次试「原样 / 大写 / 小写」提交，失败换图重试
4. 全失败 → 推可点击通知（直达签到页）并附验证码原图

对论坛的请求显式 `insecure: false`；只有 OCR 网关一路显式 `insecure: true`（自签证书可用）。

## 排障

- 通知「🔑 Cookie 已失效」：点通知去浏览器重新登录一次，Cookie 会自动更新。
- 通知「🌐 域名可能又变了」：打开 https://sxsy.pw 取新域名填到「站点域名」。
- OCR 401：`ocr_token` 与 Caddyfile 里的 `X-OCR-Token` 不一致。
- 验证码总识别错：看通知附图与「OCR 读到」值，必要时加 `ocr_retry`。

存储键：`sxsy_cookie`（兼容旧 `sxsy13_cookie`）/ `sxsy_ua` / `sxsy_site_host` / `sxsy_last_formhash`。
