# 虎扑去广告（Loon 插件）

Loon 远程插件：全部用 Loon 复写（Rewrite v2）实现，屏蔽虎扑 App 的开屏/信息流广告、首页推广位、我的页面冗余模块与各类横幅，并从首页 lego 数据中剔除「AI工坊」小游戏推广卡。

## 文件

| 文件 | 作用 |
| --- | --- |
| `hupu-adblock.plugin` | 插件主文件（安装入口） |
| `icon.png` | 插件图标 |

## 安装

Loon →「配置」→「插件」→「+」→ 从链接安装：
`https://raw.githubusercontent.com/liuxianlake/zygz/main/loonplugin/hupu/hupu-adblock.plugin`

需要 Loon ≥ 3.5.1(983)，iOS / iPadOS。`[Mitm] hostname` 只含规则实际命中的 4 个域名：
`goblin.hupu.com`、`fairy.mobileapi.hupu.com`、`games.mobileapi.hupu.com`、`bbs.mobileapi.hupu.com`。

## 参数

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| 精简首页模块 `legoFilter` | 开 | 剔除指定入口卡片与含「我的应用」的卡片；首页白屏时可先关掉此项 |

「AI工坊」推广卡的剔除是独立规则，不受 `legoFilter` 影响。

## 规则概要

- 开屏/信息流（`goblin.hupu.com/.../interfaceAd/getOther`）：mock 成结构完整的空广告 JSON
- 推广/榜单/红点接口：`reject_dict(200)` 返回 `{}`
- 正常响应精准摘字段：`response.json.delete(...)`
- 首页 lego 数据：`response.json.jq(...)` 精简入口 + 剔除 AI工坊卡

## 排障

- 首页白屏：先关掉「精简首页模块」；若仍白屏，请回报是哪个页面/接口。
- 广告重新出现：抓包确认接口路径是否变化（规则正则带 `(?:$|[?/])` 结尾边界）。
- 若某页面被误伤（正常卡片被摘）：多为卡片内容里出现「AI工坊」字样导致整卡被剔除，可反馈该接口。
