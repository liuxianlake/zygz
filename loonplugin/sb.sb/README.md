# sb.sb 论坛自动签到（Loon 插件）

Loon 远程插件：浏览论坛时按需捕获 Cookie，定时自动完成 Cap 人机验证并签到，结果推送到系统通知。

## 文件结构

```
loonplugin/sb.sb/
├── sb-checkin.plugin   # 插件主文件（远程安装入口）
├── sb-checkin.js       # 签到脚本（cron 定时，可点运行按钮手动触发，含 Cap 人机验证）
├── sb-cookie.js        # Cookie 捕获脚本（request 阶段触发）
├── icon.png            # 插件图标
└── README.md
```

## 安装

Loon →「配置」→「插件」→ 右上角「+」→ 从链接安装，粘贴：

- 官方 Raw：`https://raw.githubusercontent.com/liuxianlake/zygz/main/loonplugin/sb.sb/sb-checkin.plugin`
- jsDelivr 镜像：`https://cdn.jsdelivr.net/gh/liuxianlake/zygz@main/loonplugin/sb.sb/sb-checkin.plugin`

需要 Loon ≥ 3.5.1(983)，仅 iOS / iPadOS。HTTPS 读请求头需要安装并信任 Loon 的 MitM CA（插件的 `[Mitm] hostname` 已含 `sb.sb` / `*.sb.sb` / `linux.sb` / `*.linux.sb`）。

## 首次使用

1. 确保 Loon 已开启、能访问论坛（**论坛屏蔽大陆 IP**，请确保 `sb.sb` / `linux.sb` 走代理出口）。
2. 用 Safari 打开论坛并登录：没有 Cookie 时，浏览请求会触发 `sb-cookie.js` 校验登录态并保存，通知「✅ Cookie 已捕获并通过登录校验」即完成。
3. 到「工具」→「脚本」里点定时脚本「sb论坛自动签到」的运行按钮测试一次，成功后等 cron 自动跑。

## 签到流程（已按实测实现，一般无需配置）

1. **GET** 签到页（默认 `https://sb.sb/signin/`，返回 404 时自动改试 `/checkin/`）
2. 解析页面表单取 `_csrf` 与真正的提交地址（两轮筛选：优先 `signin/checkin/daily` 的 action，其次含留言框的表单；要求同源，防跨域提交）
3. 页面含 Cap 人机验证组件时：解析 `data-cap-api-endpoint`（只允许 `capjs.net` 子域或与站点同源）→ `challenge` → 本地复现探测载荷 + PoW → `redeem` 换 `cap-token`（token 一次性，失败只能重新申请挑战）
4. **POST** 提交（form-urlencoded：`_csrf` / `message` / `cap-token`，必须带 `X-Requested-With: XMLHttpRequest`，否则会被拒成 404/403）
5. 解析结果（JSON 优先、HTML 兜底）：成功 / 已签到 / Cookie 失效 / 地区限制 / 验证未通过 分别通知

## 参数说明

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| 签到接口地址 `checkin_url` | `https://sb.sb/signin/` | 签到页地址，一般无需修改 |
| 请求方式 `checkin_method` | `POST` | `GET` 仅测试页是否可访问 |
| 签到留言 `signin_message` | 空 | 签到时附带的一句话留言，可留空 |
| 成功关键字 `success_keyword` | 空 | 备用判定，脚本已自动识别结果，一般留空 |
| Cap 验证出口 `cap_node` | 空 | 建议留空，用你的分流规则把 `capjs.net` 交给代理论坛的策略组；若要填必须是真实存在的策略组/节点名（多个用逗号分隔），留意日志里的 `can not find policy` |
| Cookie 捕获策略 `capture_mode` | `auto` | `auto`：仅在无 Cookie 或签到提示失效后才捕获（推荐）；`always`：每次浏览都校验并更新 |
| 定时时间 `cron_expr` | `30 8 * * *` | 默认每天 8:30（论坛每日北京时间 8:00 重置，勿早于 8 点） |
| 签到通知 `notify` | 开 | 是否推送签到结果通知 |

## 存储键（`$persistentStore`，仅本机）

- `sb_forum_cookie` / `sb_forum_ua` / `sb_forum_cookie_ts`
- `sb_forum_cookie_host` / `sb_forum_cookie_tried`（候选 Cookie 指纹）/ `sb_forum_cookie_tryts`
- `sb_forum_cookie_invalid`（签到脚本发现失效时置 `1`，下次浏览触发重新捕获）
- `sb_cap_route`（上次打通的 Cap 验证出口）

## 排障

- **通知「🔑 Cookie 已失效」**：点通知去论坛重新登录一次，插件会自动重新捕获。
- **通知「🚫 地区限制」**：当前出口被封锁，检查分流规则。
- **通知「🤖 人机验证未通过/失败」**：多为 Cap 改版或 `capjs.net` 不通；先确认分流里 `capjs.net` 走代理，仍失败请带日志反馈。
- 签到超时设为 300 秒是正常的：Cap 工作量证明在手机上要跑十几到几十秒。
- 日志全空 = 脚本没被加载（检查插件版本与脚本 URL 是否可访问）。
