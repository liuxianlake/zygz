/**
 * sb.sb（烧饼论坛）签到脚本（Cron Script）v3
 *
 * 流程：
 *   1. GET 签到页，提取 _csrf / Cap 端点 / 真正的提交地址
 *   2. 若站点启用了 Cap 人机验证：走完整验证流程换取 cap-token
 *        challenge -> 复现探测脚本(state) + PoW 求解 -> redeem -> cap-token
 *   3. POST 签到（form-urlencoded：_csrf / message / cap-token）
 *   4. 解析结果块（JSON 优先，HTML 兜底），发通知
 *
 * 依赖 sb-cookie.js 捕获的 Cookie（存储键 sb_forum_cookie / sb_forum_ua / sb_forum_cookie_ts）。
 *
 * 插件对象参数（$argument）：
 *   checkin_url      签到页地址（默认 https://sb.sb/signin/）
 *   checkin_method   POST（默认）/ GET（仅测试用）
 *   signin_message   签到留言，可留空
 *   success_keyword  备用成功关键字，一般留空
 *   notify           是否推送通知（Boolean）
 *
 * ── 2026-09-29 修订（两处根因修复）──────────────────────────────────────
 * 【根因 1】站点改为 AJAX-only：不带 X-Requested-With: XMLHttpRequest 的
 *           POST 会被拒（实测 404/403）→ POST 显式带该头，优先按 JSON 解析。
 * 【根因 2】签到页「搜索表单」也带 _csrf 且在 DOM 前面，旧解析误选 /search/
 *           → 改为两轮筛选（action 匹配 signin/checkin/daily，或含 message 输入）。
 * 另：删除失效的 response.url 判断（Loon 的 response 只有 {status, headers,
 *     h2_trailers}），改用实测页面特征。
 *
 * ── 2026-10-05 修订（与 Cookie 捕获脚本配合的「按需捕获」闭环）────────────
 * 签到脚本在确认失效时写标记 sb_forum_cookie_invalid=1，捕获脚本据此重新捕获；
 * 签到成功则清除标记。
 *
 * ── 2026-10-06 修订（★ 本次：新增 Cap 人机验证）─────────────────────────
 * 现象：自动签到返回「人机验证未通过，请重新验证后再试。」
 * 根因：站点接入 Cap（capjs.net）工作量证明验证。签发表单挂载
 *       <cap-widget data-cap-api-endpoint="https://capjs.net/xxx/">，前端 JS 在
 *       提交前要求表单内含隐藏字段 cap-token；没有该字段即被服务端拒绝。
 * 对策：脚本内实现完整的 Cap 验证流程（纯 JS，无外部依赖）：
 *       ① POST {endpoint}challenge 取挑战 {c,s,d} + token + instrumentation
 *       ② 解压 instrumentation（base64 + deflate-raw）得到探测脚本，
 *          提取其中的确定性计算块并执行，复现出 state（服务端会比对期望值）
 *       ③ 按 FNV-1a + xorshift32 派生的 salt/target 做 PoW，解出 c 个 nonce
 *       ④ POST {endpoint}redeem 提交 solutions + instr → 换取 cap-token
 *       ⑤ POST 签到表单时带上 cap-token
 *       验证端点从签到页的 data-cap-api-endpoint 动态解析，站点换 key 也不失效。
 *
 * ⚠️ 性能：PoW 需要约 80 × 65536 次 SHA-256（纯 JS），iPhone 上大约
 *    10~60 秒。请把 cron 的 timeout 设到 300 秒。这是 Cap 的设计
 *    目的（拖慢自动化），属正常现象，不是卡死。
 *
 * ── 2026-10-08 修订（★ 本次：Cap 请求换出口重试）───────────────────────
 * 现象：昨天签到成功，今天日志停在
 *       「cap 失败 -> 挑战请求失败: … Request timeout.」
 * 根因：并非站点改机制，而是 **capjs.net 这个验证域名在当前出口时通时不通**
 *       （实测直连 3 次失败 2 次，走代理 3 次全成功）。签到页请求走代理没问题，
 *       但 Cap 验证域名按内置路由走了直连，于是间歇性超时。
 * 对策：
 *   ① cap 的 challenge / redeem 请求均做「换出口重试」——依次尝试
 *      跟随内置路由 → PROXY 策略组 → 跟随内置路由（共 3 次）；
 *   ② 插件新增「Cap 验证出口」参数（cap_node），可固定指定策略组/节点名；
 *   ③ 因网络问题失败时，通知里会直接给出该怎么填。
 * 另：站点签到地址已由 /signin/ 变为 /checkin/，脚本从表单 action 自动跟随，
 *     无需改配置。
 *
 * ── 2026-11-09 修订（★ 本次：Cap 一次性 token 被原样重试作废）──────────
 * 现象：challenge 拿到挑战、PoW 也算完了，redeem 却返回
 *       「HTTP 403 Challenge already redeemed」。
 * 根因：① redeem 是**一次性消费**请求（服务端收到即把 challenge token 标记
 *         为已兑换，防重放）。旧代码对 redeem 也套了「换出口重试」，
 *         而第一次是**客户端**超时（Loon 报 Request timeout），
 *         请求其实已经到了服务端并兑换成功，只是响应在回程丢了 ——
 *         于是第二个出口拿同一枚 token 去换，必然 403。
 *           challenge 可安全重试（每次都生成新挑战），redeem 绝对不行。
 *       ② 出口经验没复用：challenge 已在某出口成功，redeem 却仍从
 *         「默认路由」重新开始，白吃一次 15~25s 超时。
 * 对策：
 *       ① redeem 失败一律「重新申请挑战 → 重解 PoW → 用新 token 再兑换」，
 *          不再原样重发；最多 3 轮 + 75s 墙钟预算；
 *       ② 某出口打通 challenge 后，本轮后续请求直接以它为起点；
 *          成功出口写入 $persistentStore(sb_cap_route)，下次首发就用它；
 *       ③ 移除硬编码的 "PROXY" 兜底 —— 很多 Loon 配置里没有这个策略组，
 *          Loon 会提示 "can not find policy: proxy, use the global first
 *          node" 并回退到全局第一个节点，等于白填。现在 cap_node 留空
 *          就只用内置分流（推荐配合自己的分流规则），填了就按填的走，
 *          支持逗号分隔多个；
 *       ④ 签到 POST 网络超时后重来一次（重新取 cap-token，因为 cap-token
 *          同样一次性）。
 *
 * ── 2026-11-09 修订之二（★ Cap 协议被彻底重写，instrumentation 换成绑定校验）──
 * 现象：路由和重试都正常了，但 redeem 稳定返回
 *       「HTTP 403 Blocked by instrumentation」(reason = instr_host_unreachable)
 * 根因：Cap 在 2026-11-08 重写了 instrumentation（仓库改名 tiagozip/cap）：
 *       ① 载荷从 { i, state, p, ts } 变成 { i, state, d }，多了一个
 *          `d`（bound data，一段键名排序后的 JSON 字符串）；
 *       ② 服务端不再下发 expectedVals，改为下发 binding，用
 *          hashWith(FNV-1a) 对 `d` 的序列化结果算 g1/g2，再推导期望 state ——
 *          也就是说 state 与 d 必须自洽，且 d 要通过它自己的
 *          detectAutomation（站点已开 blockAutomatedBrowsers）；
 *       ③ 客户端脚本被加固到跑不起来：强制要求真实 Window/Document/Navigator、
 *          instanceof 校验、(0,eval) 栈检查、window.onload 与 postMessage 握手。
 * 对策：不再试图执行那段脚本，改为「解析常量 + 自己算」：
 *       ① 解压脚本，抠出 initVals / clientEqs 那一段（纯算术）在 mock DOM 里跑，
 *          得到 dvKey 的 4 个值；
 *       ② 抠出两道门槛的 seed（k, s）、每个变量自己的盐、以及是否需要异或 g1/g2；
 *       ③ 自造一份合理的 d（字段对齐服务端 buildProbe，含 hp 宿主探测），
 *          按 Cap 的 canonicalize 规则序列化；
 *       ④ state[i] = ((dvKey[v] ^ salt ^ g1? ^ g2?) & 0x7FFFFFFF) % 900000 + 100000
 *       实测：两次全新挑战均拿到 cap-token（2026-11-09）。
 * ⚠️ 这条路依赖 Cap 的脚本模板结构。哪天它再改，日志会报
 *    「人机验证载荷构造失败: 未找到 xxx」，届时需要重新对齐模板。
 *
 * ── 2026-12-13 修订（signal 自检成为硬闸门）──
 * 现象：challenge 正常、PoW 正常，redeem 稳定 403
 *       「Blocked by instrumentation (automated_browser_detected)」。
 * 根因：Cap 在 2026-12-12（tiagozip/cap 7b9c8b5）把 detectAutomation 的
 *       signals_bot 提升为 gating 检查（failed = gating && !passed）。
 *       它要求 d.p.sg 存在，且 mathRandom / nodeProcess / automationMarkers /
 *       frameWebdriver 四项齐全、自检未抛错（s=0）；我们此前自造的 d 里
 *       没有 sg，于是被判「no signal result」——与 hp 脱落时的报错不同，
 *       这次是「指纹字段齐全但自检数据缺失」。
 * 对策：d.p.sg 补齐这 4 项（数值不参与比对，只校验存在性 + 无自动化标记）。
 *       实测：本地复现同一 403，补齐后 detectAutomation 全闸门通过。
 * ⚠️ 日后若又出现 automated_browser_detected，先看 detect.js 新加的 gating
 *    项是否要求新的 d 字段（非 gating 的只会进 riskFlags，不影响放行）。
 *
 * ── 2026-12-23 修订（首个 GET / POST 加同路由重试）────────────
 * 现象：8:30 cron 报 GET https://sb.sb/signin/ 失败
 *       「LNGCDAsyncSocketTLSError … certificate verify failed」，
 *       手动运行同一脚本则完全成功。
 * 根因：并非站点或脚本逻辑问题，而是单个请求偶发 TLS 握手/出口异常
 *       （与 2026-12-08 capjs.net 那次同类）。当时首个 GET 与最终 POST
 *       都是一次性请求，一次抖动就整轮放弃；而所有请求又显式
 *       insecure:false 严格校验证书，握手对象不对就直接失败。
 * 对策：① GET 签到页失败后同路由重试 2 次（间隔 2s / 4s，GET 幂等）；
 *       ② POST 仅在「请求未发出」（TLS 握手/证书/DNS/连接被拒）时同路由
 *          重试 2 次 —— 此时 cap-token 未被消费，重发安全；超时/连接中断
 *          仍走原有 onRetry（重新取 cap-token）路径，不拿旧 token 硬试；
 *       ③ friendlyError 把证书类错误翻成「TLS 证书校验失败（出口异常）」。
 *
 * ── 2026-12-31 修订（Cap 换成 seal 封装，layout 解析失效）────────────
 * 现象：Cookie、签到页、_csrf、PoW 都正常，redeem 三轮稳定 403
 *       「Blocked by instrumentation (failed_challenge)」；日志里没有
 *       「检测到 layout 封装，d 已加密」一行，d=1384 字节（明文长度）。
 * 根因：Cap 上游 2026-12-28（tiagozip/cap a7006f3）把 instrumentation
 *       脚本打乱压缩、载荷改成 seal 封装：顶层/探针/signal 改为按种子
 *       洗牌的位置数组，嵌套对象键名改成 16 位哈希，序列化后用脚本内
 *       嵌的 ChaCha 密钥加密（nonce + 密文 base64）。旧 capParseLayout
 *       找的是上一版 x=..|0,c=.. 的 xorshift 封装，解析不到就静默回退
 *       明文 d，服务端 openLayout 解不开/对不上 → failed_challenge。
 * 对策：① 从脚本里抠出封装表 T、洗牌种子与 ChaCha 密钥字，自己按
 *          同等算法打包（位置数组 + 哈希键）并加密，不执行服务端脚本；
 *       ② 探针字段表对齐新版 SHAPE（48 字段版与加 tm 的 49 字段版都认），
 *          形状对不上就明确报错停下，不再发注定失败的明文重试三轮；
 *       ③ 上一版 legacy 封装保留为回退，服务端回滚时仍可工作；
 *       ④ 插件去掉 generic 手动入口，验证改点 cron 脚本的运行按钮。
 *       离线已用上游新版代码生成挑战并跑通服务端同等校验逻辑；
 *       是否签到成功仍以 Loon 里手动运行一次的日志为准。
 *
 * ── 2026-12-31 修订之二（★ 本次：redeem 请求未发出时原样重试）────────
 * 现象：修复后实测签到成功（连续 126 天），但 redeem 第 1 轮报
 *       「LNGCDAsyncSocketTLSError … certificate verify failed」，
 *       脚本把 redeem 网络失败一律当 token 可能已消费，重新申请挑战
 *       + 重算 PoW（多花约 6 秒）后第 2 轮才成功；签到 POST 同类
 *       失败已有同路由重试，一次就过。
 * 根因：TLS 握手阶段失败属于「请求未发出」，服务端没收到、token
 *       未被消费，原样重发安全；旧逻辑不区分失败阶段，白算一轮。
 * 对策：redeem 失败先用 isPreSendError 判断：请求未发出类延迟
 *       2s / 4s 原样重试同一载荷（同出口、最多 2 次，不占重新申请
 *       挑战的轮次）；超时/连接中断等可能已到服务端的仍绝不原样
 *       重发、重新申请挑战；原样重试若回 already redeemed（误判
 *       兜底），同样走重新申请挑战流程。
 *
 * ── 2027-01-02 修订（★ 本次：Cap 探针新增 au/ck/ld 三字段，49→52）──
 * 现象：自动与手动运行均失败；手动日志显示挑战参数正常，但构造载荷时
 *       报「seal 探针字段数对不上（52）」，脚本按规矩停下未发载荷。
 * 根因：capjs.net 已部署 capjs-core 0.1.31（2026-12-31 发布），
 *       SHAPE.p 探针在 tm 后新增 au（音频样本是否被改）、ck（时钟
 *       读数是否被量化）、ld（锁定模式）三字段，其余封装不变。
 * 对策：探针字段表新增 52 字段版（48/49 版保留兼容），探针数据补
 *       au=[0,0]、ck=0、ld=false（正常浏览器取值，均非拦截项）。
 *       离线已用上游最新代码生成挑战跑通服务端校验 20/20，并用
 *       capjs.net 真实公开挑战样本验证可解析打包（未兑换）。
 * 附带：当日 sb.sb 与 capjs.net 均偶发 TLS certificate verify
 *       failed（证书本身有效，疑似出口链路问题），脚本既有重试可
 *       覆盖，连续失败时手动再运行一次即可。
 */

var COOKIE_KEY = "sb_forum_cookie";
var UA_KEY = "sb_forum_ua";
var TS_KEY = "sb_forum_cookie_ts";
var INVALID_KEY = "sb_forum_cookie_invalid";
var DEFAULT_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1";

/** Cap 验证端点默认值（签到页没解析到时回退用） */
var DEFAULT_CAP_ENDPOINT = "https://capjs.net/415786673b/";

/** 脚本启动时刻，用于总量控制（避免打满插件 300s 超时） */
var SCRIPT_STARTED_AT = Date.now();

/** 单个 cap 请求的超时（ms）。cap 服务响应通常 < 1s，15s 足够 */
var CAP_TIMEOUT = 15000;

/** 整个 cap 流程最多重来几轮（每轮 = 新挑战 + 重新解 PoW + 重新 redeem） */
var CAP_FLOW_MAX = 3;

/**
 * 单次取得 cap-token 的墙钟预算（ms），超出即放弃。
 * 2026-12-19：75s → 600s。cron 在锁屏后台时 JS 会被 iOS 挂起（实测 PoW 6s 拖成
 * 621s），预算太小会导致「总算完但 token 已过期、又来不及重新来一轮」。
 */
var CAP_FLOW_BUDGET = 600000;

/** 记住「上次把 cap 打通的那个出口」，下次优先用；空 = 从未成功过 */
var CAP_ROUTE_KEY = "sb_cap_route";

/** 签到 POST 最多提交几次（超时会重来一次，重来必须换新的 cap-token） */
var POST_MAX_ATTEMPTS = 2;

/** 距脚本启动超过这个时长就不再重试签到（给 cap 重算留出时间） */
var POST_RETRY_BUDGET = 150000;

/** 网络层失败后的同路由重试间隔（ms）：最多重试 2 次 */
var NET_RETRY_DELAYS = [2000, 4000];

var arg = typeof $argument === "object" && $argument !== null ? $argument : {};

function notify(subtitle, content, opts) {
  // 宽松判断：默认开启，仅当明确为 false 时才静默
  if (arg.notify !== false && arg.notify !== "false") {
    if (opts) $notification.post("烧饼论坛签到", subtitle, content, opts);
    else $notification.post("烧饼论坛签到", subtitle, content);
  }
}

// 通知正文分行：过滤空行后按 \n 拼接
function lines(arr) {
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    var s = String(arr[i] == null ? "" : arr[i]).trim();
    if (s) out.push(s);
  }
  return out.join("\n");
}

// 把底层报错翻成人话，避免通知里出现 "Error: timeout" 这类原始串
function friendlyError(e) {
  var s = String(e || "").trim();
  if (!s) return "未知错误";
  if (/timeout|timed out|超时/i.test(s)) return "连接超时";
  if (/offline|not connected|无网络|网络/i.test(s)) return "本机网络不通";
  if (/hostname|could not be found|dns|resolve|解析/i.test(s)) return "域名解析失败";
  if (/refused|reset|closed|interrupted/i.test(s)) return "连接被中断";
  if (/cancel/i.test(s)) return "请求被取消";
  if (/certificate|SSL routines|TLSError|cert verify/i.test(s)) return "TLS 证书校验失败（出口异常）";
  return s.replace(/^Error:\s*/i, "");
}

/**
 * 判断错误是否发生在「请求发出之前」（TLS 握手/证书/连接被拒/DNS/本机断网）。
 * 这类失败服务端肯定没收到，重发不会重复提交，也不会消费一次性 cap-token。
 */
function isPreSendError(e) {
  return /TLSError|certificate|SSL routines|SSL|handshake|refused|could not be found|dns|resolve|解析|offline|not connected/i.test(String(e || ""));
}

/**
 * 把签到结果原文拆成「连续天数」和「烧饼金额」两行。
 * 站点原文形如：「签到成功。连续签到第 12 天，基础 3 饼共 15 饼」（见 README 抓包记录）。
 * 解析不到任何字段时原样回退成一行 💬，绝不编造数字。
 */
function signLines(text) {
  var t = String(text || "").trim();
  var out = [];

  var ms = t.match(/连续[^0-9]{0,6}(\d+)\s*天/);
  if (ms) out.push("📊 连续签到第 " + ms[1] + " 天");

  var mg = t.match(/基础[^0-9]{0,4}([\d,]+)\s*(?:烧饼|饼)/) ||
    t.match(/获得[^0-9]{0,4}([\d,]+)\s*(?:烧饼|饼)/) ||
    t.match(/奖励[^0-9]{0,4}([\d,]+)\s*(?:烧饼|饼)/);
  var mt = t.match(/共\s*([\d,]+)\s*(?:烧饼|饼)/);
  var gain = mg ? mg[1] : "";
  var total = mt ? mt[1] : "";
  if (gain || total) {
    var bits = [];
    if (gain) bits.push("+" + gain + " 烧饼");
    if (total) bits.push("共 " + total + " 烧饼");
    out.push("🍪 " + bits.join(" · "));
  }

  if (!out.length && t) out.push("💬 " + t);
  return out;
}

/**
 * 标记现存 Cookie 已失效 → 下次浏览论坛时，Cookie 捕获脚本才会重新捕获。
 * 这是「按需捕获」闭环的开关：只有这里置 1，捕获脚本才会覆盖 Cookie。
 */
function markCookieInvalid(reason) {
  $persistentStore.write("1", INVALID_KEY);
  console.log("sb-checkin: 已标记 Cookie 失效 -> " + reason);
}

/** 清除失效标记：Cookie 仍然有效，不要让捕获脚本再覆盖它 */
function clearCookieInvalid() {
  $persistentStore.write("", INVALID_KEY);
}

function statusOf(resp) {
  var c = resp && resp.status ? Number(resp.status) : 0;
  return isNaN(c) ? 0 : c;
}

function stripTags(html) {
  return String(html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function brief(body) {
  var text = stripTags(
    String(body || "")
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
  );
  return text.length > 160 ? text.slice(0, 160) + "…" : text;
}

function pageTitle(html) {
  var m = String(html || "").match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? stripTags(m[1]) : "";
}

/** 地区限制页（该站按地区封锁，封锁时返回 404） */
function looksRegionBlocked(html) {
  return String(html || "").indexOf("暂未对您所在地区开放") !== -1;
}

/**
 * 登录页特征判定（实测：登录页 title 为「登录 - 烧饼论坛」，
 * 含 type="password" 输入、含 action="/login" 表单）
 */
function looksLoggedOut(html) {
  var h = String(html || "");
  if (!h) return false;
  if (h.indexOf("登录 - 烧饼论坛") !== -1) return true;
  if (/type=["']password["']/i.test(h)) return true;
  if (/<form[^>]+action=["'][^"']*\/login/i.test(h)) return true;
  return false;
}

/** 把 href 解析成绝对地址 */
function resolveUrl(href, origin) {
  if (/^https?:\/\//i.test(href)) return href;
  if (href.charAt(0) === "/") return origin + href;
  return origin + "/" + href;
}

/**
 * 从签到页里解析真正的提交表单：返回 { action, csrf } 或 null。
 * 2026-09-29 修复：签到页上「搜索表单」也带 _csrf 且排在前面，
 * 之前"第一个含 _csrf 的表单"会误选 /search/。
 * 2026-12-17：
 *  - 返回选中表单自己的 _csrf，不再取页面第一个匹配；
 *  - 对 action 做同源校验：页面里若出现指向其它域名的提交地址直接跳过，
 *    避免把 Cookie / _csrf 带到外域。
 * 现在的优先级：
 *   1) action 明确是签到路径（signin/checkin/daily）的表单
 *   2) 含 message 输入（签到留言框）的表单
 *   3) 都没有 → 返回 null，由调用方回退到配置的 checkin_url
 */
function findSubmitForm(html, origin, pageUrl) {
  var forms = String(html || "").match(/<form\b[^>]*>[\s\S]*?<\/form>/gi) || [];
  var byMessage = null;
  var om = String(origin || "").match(/^https?:\/\/([^\/:]+)/i);
  var originHost = om ? om[1].toLowerCase() : "";

  function formCsrf(f) {
    var cm = f.match(/name=["']_csrf["'][^>]*value=["']([^"']+)["']/i) ||
             f.match(/value=["']([^"']+)["'][^>]*name=["']_csrf["']/i);
    return cm ? cm[1] : "";
  }
  function sameOrigin(u) {
    var m = String(u || "").match(/^https?:\/\/([^\/:]+)/i);
    return !!(m && originHost && m[1].toLowerCase() === originHost);
  }

  for (var i = 0; i < forms.length; i++) {
    var f = forms[i];
    if (!/name=["']_csrf["']/i.test(f)) continue;             // 必须含 _csrf
    var am = f.match(/action=["']([^"']*)["']/i);
    var action = am ? am[1] : "";
    if (/\/login\b/i.test(action)) continue;                   // 排除登录表单
    var resolved = action ? resolveUrl(action, origin) : pageUrl;
    if (action && !sameOrigin(resolved)) {                      // 拒绝跨域提交地址
      console.log("sb-checkin: 跳过可疑表单（action 指向非本站域名）：" + resolved.slice(0, 100));
      continue;
    }
    var item = { action: resolved, csrf: formCsrf(f) };
    if (/signin|checkin|daily/i.test(action)) return item;
    if (!byMessage && /name=["']message["']/i.test(f)) byMessage = item;
  }
  return byMessage;
}

/** Cap 端点白名单：只允许 capjs.net（及其子域）或与签到页同源 */
function capEndpointAllowed(ep, origin) {
  var m = String(ep || "").match(/^https:\/\/([^\/:]+)/i);
  if (!m) return false;
  var h = m[1].toLowerCase();
  if (h === "capjs.net" || /\.capjs\.net$/i.test(h)) return true;
  var om = String(origin || "").match(/^https?:\/\/([^\/:]+)/i);
  return !!(om && om[1].toLowerCase() === h);
}

/** 从页面解析 Cap 验证端点（校验 host，避免把验证请求/载荷发往任意域名） */
function findCapEndpoint(html, origin) {
  var m = String(html || "").match(/data-cap-api-endpoint=["']([^"']+)["']/i);
  if (!m) return "";
  var ep = m[1];
  if (!/^https?:\/\//i.test(ep)) ep = resolveUrl(ep, origin);
  if (ep.charAt(ep.length - 1) !== "/") ep += "/";
  if (!capEndpointAllowed(ep, origin)) {
    console.log("sb-checkin: 忽略可疑的 Cap 端点（不在白名单内）：" + ep.slice(0, 120));
    return "";
  }
  return ep;
}

/* ======================================================================
 * Cap 人机验证（PoW + Instrumentation）
 * 纯 JS 实现：base64 解码 / inflate-raw 解压 / SHA-256 / PoW / 探测脚本复现
 * ==================================================================== */

var CAP_B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function capB64ToBytes(input) {
  var s = String(input || "").replace(/[\s]/g, "");
  var map = capB64ToBytes._m;
  if (!map) {
    map = capB64ToBytes._m = {};
    for (var i = 0; i < CAP_B64.length; i++) map[CAP_B64.charAt(i)] = i;
    map["-"] = 62;
    map["_"] = 63;
  }
  var out = [];
  var acc = 0, bits = 0;
  for (var j = 0; j < s.length; j++) {
    var v = map[s.charAt(j)];
    if (v === undefined) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 0xff); }
  }
  return out;
}

/* ---- inflate（deflate-raw），用于解压 instrumentation 脚本 ---- */
var CAP_LBASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
var CAP_LEXT  = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
var CAP_DBASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
var CAP_DEXT  = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
var CAP_CLCIDX = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

function capInflateRaw(src) {
  var pos = 0, bitbuf = 0, bitcnt = 0;
  var out = [];
  var MAX_OUT = 400000;              // 输出上限，防止异常流把内存吃满

  function getBit() {
    if (bitcnt === 0) {
      if (pos >= src.length) throw new Error("inflate: 数据意外结束");
      bitbuf = src[pos++] & 0xff;
      bitcnt = 8;
    }
    var b = bitbuf & 1;
    bitbuf >>= 1;
    bitcnt--;
    return b;
  }
  function getBits(n) {
    var v = 0;
    for (var i = 0; i < n; i++) v |= getBit() << i;
    return v;
  }
  function buildHuff(lengths) {
    var maxLen = 0, i;
    for (i = 0; i < lengths.length; i++) if (lengths[i] > maxLen) maxLen = lengths[i];
    var blCount = [], nextCode = [];
    for (i = 0; i <= maxLen; i++) { blCount[i] = 0; nextCode[i] = 0; }
    for (i = 0; i < lengths.length; i++) blCount[lengths[i]]++;
    blCount[0] = 0;
    var code = 0;
    for (i = 1; i <= maxLen; i++) { code = (code + blCount[i - 1]) << 1; nextCode[i] = code; }
    var table = {};
    for (i = 0; i < lengths.length; i++) {
      var l = lengths[i];
      if (l) { table[(l << 16) | nextCode[l]] = i; nextCode[l]++; }
    }
    return { table: table, maxLen: maxLen };
  }
  function decodeSym(h) {
    var code = 0;
    for (var l = 1; l <= h.maxLen; l++) {
      code = (code << 1) | getBit();
      var sym = h.table[(l << 16) | code];
      if (sym !== undefined) return sym;
    }
    throw new Error("huffman code error");
  }
  function inflateHuff(litH, distH) {
    for (;;) {
      var sym = decodeSym(litH);
      if (sym < 256) { out.push(sym); }
      else if (sym === 256) { break; }
      else {
        var li = sym - 257;
        var length = CAP_LBASE[li] + getBits(CAP_LEXT[li]);
        var dsym = decodeSym(distH);
        var dist = CAP_DBASE[dsym] + getBits(CAP_DEXT[dsym]);
        var start = out.length - dist;
        if (start < 0) throw new Error("inflate: 回溯越界");
        for (var i = 0; i < length; i++) out.push(out[start + i]);
      }
    }
  }

  var fixedLit = null, fixedDist = null;
  for (;;) {
    // 空转保护：bfinal=0 且 stored block 长度为 0 的异常流会让旧代码无限循环
    if (out.length > MAX_OUT) throw new Error("inflate: 输出过长");
    if (pos > src.length) throw new Error("inflate: 数据意外结束");
    var bfinal = getBit();
    var btype = getBits(2);
    if (btype === 0) {
      bitcnt = 0;
      if (pos + 4 > src.length) throw new Error("inflate: stored block 越界");
      var len = (src[pos] & 0xff) | ((src[pos + 1] & 0xff) << 8);
      pos += 4;
      if (pos + len > src.length) throw new Error("inflate: stored block 越界");
      for (var s = 0; s < len; s++) out.push(src[pos++] & 0xff);
      if (!bfinal && len === 0) throw new Error("inflate: 空 block 且未结束");
    } else if (btype === 1) {
      if (!fixedLit) {
        var fl = [], fd = [], k;
        for (k = 0; k < 144; k++) fl[k] = 8;
        for (; k < 256; k++) fl[k] = 9;
        for (; k < 280; k++) fl[k] = 7;
        for (; k < 288; k++) fl[k] = 8;
        for (k = 0; k < 30; k++) fd[k] = 5;
        fixedLit = buildHuff(fl);
        fixedDist = buildHuff(fd);
      }
      inflateHuff(fixedLit, fixedDist);
    } else if (btype === 2) {
      var hlit = getBits(5) + 257;
      var hdist = getBits(5) + 1;
      var hclen = getBits(4) + 4;
      var clLen = [], j;
      for (j = 0; j < 19; j++) clLen[j] = 0;
      for (j = 0; j < hclen; j++) clLen[CAP_CLCIDX[j]] = getBits(3);
      var clHuff = buildHuff(clLen);
      var lens = [];
      while (lens.length < hlit + hdist) {
        var sym2 = decodeSym(clHuff);
        if (sym2 < 16) lens.push(sym2);
        else if (sym2 === 16) {
          var prev = lens[lens.length - 1], r = 3 + getBits(2);
          while (r--) lens.push(prev);
        } else if (sym2 === 17) {
          var r2 = 3 + getBits(3);
          while (r2--) lens.push(0);
        } else {
          var r3 = 11 + getBits(7);
          while (r3--) lens.push(0);
        }
      }
      inflateHuff(buildHuff(lens.slice(0, hlit)), buildHuff(lens.slice(hlit, hlit + hdist)));
    } else {
      throw new Error("bad block type");
    }
    if (bfinal) break;
  }
  return out;
}

function capUtf8(bytes) {
  var out = "", i = 0;
  while (i < bytes.length) {
    var c = bytes[i++];
    if (c < 0x80) out += String.fromCharCode(c);
    else if (c < 0xe0) out += String.fromCharCode(((c & 0x1f) << 6) | (bytes[i++] & 0x3f));
    else if (c < 0xf0) out += String.fromCharCode(((c & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f));
    else {
      var cp = ((c & 7) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
      cp -= 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}

/* ---- SHA-256（返回复用的 32 字节缓冲，调用方须立即比对 / 拷贝） ---- */
var CAP_K = [
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
];
var _capW = new Array(64);
var _capMsg = new Array(128);
var _capOut = new Uint8Array(32);
var _capLastLen = -1;

/**
 * 把 salt（hex 字符串，逐字符作为字节）写进消息缓冲开头。
 * 返回 salt 字节长度。PoW 每个挑战调用一次，之后复用缓冲。
 */
function capMsgSetSalt(salt) {
  for (var i = 0; i < salt.length; i++) _capMsg[i] = salt.charCodeAt(i) & 0xff;
  return salt.length;
}

/**
 * 计算 sha256(salt + nonceStr)，salt 已在缓冲开头。
 * 填充区只在消息长度变化时重写（nonce 位数变化不频繁），省掉大量重复写入。
 * 结果放在 _capOut 中（会被下次调用覆盖）。
 */
function capMsgHashNonce(saltLen, nonceStr) {
  var np = nonceStr.length;
  var len = saltLen + np;
  var total = ((len + 9 + 63) >> 6) << 6;
  var msg = _capMsg;
  if (msg.length < total) msg = _capMsg = new Array(total);
  var i;
  for (i = 0; i < np; i++) msg[saltLen + i] = nonceStr.charCodeAt(i) & 0xff;
  if (len !== _capLastLen) {
    msg[len] = 0x80;
    for (i = len + 1; i < total; i++) msg[i] = 0;
    var bl = len * 8;
    msg[total - 8] = 0; msg[total - 7] = 0; msg[total - 6] = 0; msg[total - 5] = 0;
    msg[total - 4] = (bl >>> 24) & 0xff;
    msg[total - 3] = (bl >>> 16) & 0xff;
    msg[total - 2] = (bl >>> 8) & 0xff;
    msg[total - 1] = bl & 0xff;
    _capLastLen = len;
  }
  return capHashMsg(total);
}

/** 对 _capMsg 前 total 字节做 SHA-256 压缩，结果写入 _capOut */
function capHashMsg(total) {
  var msg = _capMsg;
  var i;

  var h0=0x6a09e667,h1=0xbb67ae85,h2=0x3c6ef372,h3=0xa54ff53a,
      h4=0x510e527f,h5=0x9b05688c,h6=0x1f83d9ab,h7=0x5be0cd19;
  var w = _capW;

  for (var off = 0; off < total; off += 64) {
    for (i = 0; i < 16; i++) {
      w[i] = ((msg[off + i*4] << 24) | (msg[off + i*4 + 1] << 16) |
              (msg[off + i*4 + 2] << 8) | msg[off + i*4 + 3]);
    }
    for (i = 16; i < 64; i++) {
      var x = w[i - 15], y = w[i - 2];
      var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      var s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    var a=h0,b=h1,c=h2,d=h3,e=h4,f=h5,g=h6,hh=h7;
    for (i = 0; i < 64; i++) {
      var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      var ch = (e & f) ^ (~e & g);
      var t1 = (hh + S1 + ch + CAP_K[i] + w[i]) | 0;
      var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      var maj = (a & b) ^ (a & c) ^ (b & c);
      var t2 = (S0 + maj) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + hh) | 0;
  }
  _capOut[0]=(h0>>>24)&0xff; _capOut[1]=(h0>>>16)&0xff; _capOut[2]=(h0>>>8)&0xff; _capOut[3]=h0&0xff;
  _capOut[4]=(h1>>>24)&0xff; _capOut[5]=(h1>>>16)&0xff; _capOut[6]=(h1>>>8)&0xff; _capOut[7]=h1&0xff;
  _capOut[8]=(h2>>>24)&0xff; _capOut[9]=(h2>>>16)&0xff; _capOut[10]=(h2>>>8)&0xff; _capOut[11]=h2&0xff;
  _capOut[12]=(h3>>>24)&0xff; _capOut[13]=(h3>>>16)&0xff; _capOut[14]=(h3>>>8)&0xff; _capOut[15]=h3&0xff;
  _capOut[16]=(h4>>>24)&0xff; _capOut[17]=(h4>>>16)&0xff; _capOut[18]=(h4>>>8)&0xff; _capOut[19]=h4&0xff;
  _capOut[20]=(h5>>>24)&0xff; _capOut[21]=(h5>>>16)&0xff; _capOut[22]=(h5>>>8)&0xff; _capOut[23]=h5&0xff;
  _capOut[24]=(h6>>>24)&0xff; _capOut[25]=(h6>>>16)&0xff; _capOut[26]=(h6>>>8)&0xff; _capOut[27]=h6&0xff;
  _capOut[28]=(h7>>>24)&0xff; _capOut[29]=(h7>>>16)&0xff; _capOut[30]=(h7>>>8)&0xff; _capOut[31]=h7&0xff;
  return _capOut;
}

/* ---- FNV-1a + xorshift32 PRNG（与 Cap 服务端一致） ---- */
function capFnv1a(str) {
  var hash = 2166136261;
  for (var i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
  }
  return hash >>> 0;
}
function capFnv1aResume(state, str) {
  var h = state;
  for (var i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h += (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24);
  }
  return h >>> 0;
}
function capPrngFromHash(initialHash, length) {
  var state = initialHash;
  var result = "";
  while (result.length < length) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    var hex = state.toString(16);
    while (hex.length < 8) hex = "0" + hex;
    result += hex;
  }
  return result.substring(0, length);
}

/**
 * 求解 PoW：对每个挑战 i 找出最小 nonce，使
 * sha256(salt_i + nonce) 的前 difficulty 位十六进制等于 target_i
 */
function capSolvePoW(token, c, size, difficulty) {
  var tokenFnv = capFnv1a(token);
  var solutions = [];
  var fullBytes = difficulty >> 1;
  var partialNibble = (difficulty & 1) ? 0 : -1;

  for (var i = 0; i < c; i++) {
    var saltSeed = capFnv1aResume(tokenFnv, String(i + 1));
    var targetSeed = capFnv1aResume(saltSeed, "d");
    var salt = capPrngFromHash(saltSeed, size);
    var target = capPrngFromHash(targetSeed, difficulty);

    var tb = new Array(fullBytes);
    for (var j = 0; j < fullBytes; j++) tb[j] = parseInt(target.substr(j * 2, 2), 16);
    var pn = -1;
    if (difficulty & 1) pn = parseInt(target.charAt(difficulty - 1), 16);

    // salt 写入复用的消息缓冲（逐字符作为字节）
    var saltLen = capMsgSetSalt(salt);

    var nonce = 0;
    for (;;) {
      var ns = String(nonce);
      var h = capMsgHashNonce(saltLen, ns);
      var ok = true;
      for (var p = 0; p < fullBytes; p++) { if (h[p] !== tb[p]) { ok = false; break; } }
      if (ok && pn >= 0 && (h[fullBytes] >> 4) !== pn) ok = false;
      if (ok) break;
      nonce++;
    }
    solutions.push(nonce);
  }
  return solutions;
}

/* ---- 探测载荷构造（Cap 2026-11 新协议：state 由 d 反推） ---- */

/** 最小 DOM 节点 mock：供客户端脚本里的 domHelper 使用 */
function capMockNode() {
  var n = {
    style: {}, innerText: "", textContent: "", parentNode: null, children: [],
    appendChild: function (c) { c.parentNode = n; n.children.push(c); return c; },
    removeChild: function (c) {
      var i = n.children.indexOf(c);
      if (i >= 0) n.children.splice(i, 1);
      c.parentNode = null;
      return c;
    }
  };
  Object.defineProperty(n, "lastElementChild", {
    get: function () { return n.children.length ? n.children[n.children.length - 1] : null; }
  });
  return n;
}

/**
 * 从解压后的探测脚本里抠出构造 state 所需的全部常量。
 * 那段脚本本身在 Loon 里跑不起来（它强制要求真实 Window/Document/Worker），
 * 但真正决定 state 的只有 initVals + clientEqs 这一段纯算术，可以自己算。
 *
 * 返回 { id, vars, body, seeds, salts, folds } 或 { error }
 */
function capParseInstrScript(script) {
  var idM = script.match(/nonce:\s*"([0-9a-fA-F]{8,})"/);
  var id = idM ? idM[1] : "";

  // 4 个初始变量：var A=1;var B=2;var C=3;var D=4;
  var vm = script.match(/var (\w+)=(-?\d+);var (\w+)=(-?\d+);var (\w+)=(-?\d+);var (\w+)=(-?\d+);/);
  if (!vm) return { error: "未找到初始化变量" };
  var vars = [vm[1], vm[3], vm[5], vm[7]];

  var start = typeof vm.index === "number" ? vm.index : script.indexOf(vm[0]);
  if (start < 0) return { error: "未找到初始化变量位置" };
  var end = script.indexOf(";})();", start);
  if (end < 0) return { error: "未找到脚本主体结尾" };
  var body = script.slice(start, end);
  if (!/return\s+\w+\s*$/.test(body)) return { error: "未找到返回值" };

  // 两道哈希门槛：G1=H(ser,(k1^H(mix,s1))>>>0)  G2=H(ser,(k2^H(mix,s2))>>>0)
  var seedRe = /(\w+)=(\w+)\((\w+),\((-?\d+)\^(\w+)\((.+?),(\d+)\)\)>>>0\)/g;
  var seeds = [], sm;
  while ((sm = seedRe.exec(script))) {
    seeds.push({ name: sm[1], k: Number(sm[4]), s: Number(sm[7]) });
    if (seeds.length >= 2) break;
  }
  if (seeds.length < 2) return { error: "未找到哈希门槛" };

  // 每个变量的盐，以及它要不要异或 G1 / G2
  var saltRe = /\["(\w+)"\]=\(\(\w+\["\1"\]\^(\d+)((?:\^\w+)*)\)&0x7FFFFFFF\)%900000\+100000;/g;
  var salts = {}, folds = {}, m2, n = 0;
  while ((m2 = saltRe.exec(script))) {
    salts[m2[1]] = Number(m2[2]);
    folds[m2[1]] = m2[3] || "";
    n++;
  }
  if (n !== vars.length) return { error: "盐值数量不符（" + n + "/" + vars.length + "）" };

  return { id: id, vars: vars, body: body, seeds: seeds, salts: salts, folds: folds };
}

/**
 * 静态白名单：探测脚本段来自浏览器端，只应是「纯算术 + 局部变量」。
 * 拒绝任何能触达 Loon 全局对象（$xxx）或逃逸求值环境的构造，避免被污染的
 * Cap 响应把执行权限带进 Loon 运行时（可读 $persistentStore 里的 Cookie）。
 * 注（2026-12-18）：新版探测脚本用局部函数 `F.prototype=p` 做原型链算术，
 * 局部函数上的 prototype 赋值本身无害；真正危险的是触碰内建对象原型
 * （Object/Function.prototype 等，可沿原型链摸到全局）→ 只拦这一种。
 */
var CAP_INSTR_MAX_LEN = 200000;
var CAP_INSTR_BAD = /(?:\$[A-Za-z_]|\beval\b|\bFunction\b|\bconstructor\b|\bglobalThis\b|\bimport\b|\brequire\b|\bprocess\b|\bfetch\b|\bXMLHttpRequest\b|\bpostMessage\b|\bWebSocket\b|\bdocument\.cookie\b|\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b|\b__proto__\b|\b(?:Object|Array|String|Number|Boolean|Symbol|BigInt|RegExp|Date|Error|Promise|Reflect|Proxy|Map|Set|Performance|EventTarget|Event|Navigator|Window|Document|Element|Node)\.prototype\b)/;
function capInstrBodyAllowed(body) {
  var s = String(body || "");
  if (!s || s.length > CAP_INSTR_MAX_LEN) return "长度异常";
  var m = s.match(CAP_INSTR_BAD);
  if (m) return "出现不允许的标识：" + m[0];
  return "";
}

/** 在 mock DOM 里跑 initVals + clientEqs，得到 4 个 dvKey 值 */
function capBuildDvKey(body, ua) {
  var docMock = { createElement: function () { return capMockNode(); }, body: capMockNode() };
  var navMock = { userAgent: ua || DEFAULT_UA };
  // 额外把 Loon 注入的全局对象也作为形参遮蔽成 undefined，纵深防御
  var fn = new Function(
    "navigator", "document", "window",
    "$persistentStore", "$httpClient", "$notification", "$done", "$argument",
    "$environment", "$loon", "$script", "$request", "$response", "$utils",
    body
  );
  var out = fn(navMock, docMock, {},
    undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined);
  if (!out || typeof out !== "object") throw new Error("dvKey 为空");
  return out;
}

/** 与 Cap 的 serializeBound 等价：键名排序后再 JSON 化 */
function capCanon(v) {
  var i, k, out, keys;
  if (Array.isArray(v)) {
    out = [];
    for (i = 0; i < v.length; i++) {
      out.push(v[i] === undefined || typeof v[i] === "function" ? null : capCanon(v[i]));
    }
    return out;
  }
  if (v && typeof v === "object") {
    out = {};
    keys = [];
    for (k in v) { if (Object.prototype.hasOwnProperty.call(v, k)) keys.push(k); }
    keys.sort();
    for (i = 0; i < keys.length; i++) {
      var x = v[keys[i]];
      if (x !== undefined && typeof x !== "function") out[keys[i]] = capCanon(x);
    }
    return out;
  }
  return v;
}

/**
 * 构造探测数据 d。字段名与 Cap 服务端 buildProbe 的产物一一对应。
 * 服务端不比对固定指纹：它拿 binding 对 d 的序列化结果做哈希、反推期望 state，
 * 因此只要我们报的数据能通过它自己的自动化检测，state 就能算准。
 */
function capBuildD(ua) {
  var u = ua || DEFAULT_UA;
  return {
    v: 1,
    el: 1200,
    p: {
      ua: u,
      productSub: "20030107",
      webdriver: false,
      oscpu: "__undefined",
      deviceMemory: null,
      uaDataPresent: false,
      uaData: null,
      plugins: { length: 0 },
      pdfViewerEnabled: true,
      engine: { hasMozInnerScreenX: false, hasChrome: false },
      screen: { width: 390, height: 844 },
      outerWH: [390, 664],
      isExtended: null,
      fontWidths: [905.34, 903.11, 903.56, 903.22, 902.45, 903.01, 900.88, 905.12,
        902.67, 901.34, 903.78, 902.19, 905.55, 903.41, 902.88, 904.02, 901.77],
      maxTouchPoints: 5,
      langs: [1, true],
      mainNav: {
        ua: u, platform: "iPhone", languages: "zh-CN", hc: 8,
        tz: "Asia/Shanghai", brands: null, brave: false, gl: "Apple GPU"
      },
      tamper: null,
      // signal 自检结果。2026-12-13 起这是**硬闸门**：缺 sg 时服务端
      // detectAutomation 的 signals_bot 直接判「no signal result」失败，
      // redeem 一律 403 automated_browser_detected。
      // 服务端只要求 4 个必需项存在且自检未抛错（s=0）、mathRandom 不恒定、
      // automationMarkers 不含自动化标记；不比对具体数值。
      // tm = 各探针耗时记录（2026-12-29 新增字段）；空数组表示无超时/报错项，
      // 服务端只拿它做报告，不参与放行判定。旧版形状没有这个键，会被忽略。
      tm: [],
      // 2027-01-02 新增三字段：au 音频样本是否被改 [0,0]=原样；
      // ck 时钟读数是否被量化到 16.667ms，0=精确；ld 锁定模式（WebGL/音频/FileReader 全关），false=未开启。
      au: [0, 0],
      ck: 0,
      ld: false,
      sg: {
        mathRandom: { s: 0, v: [0.5731, 0.2958] },
        nodeProcess: { s: 0, v: false },
        automationMarkers: { s: 0, v: [] },
        frameWebdriver: { s: 0, v: false }
      }
    },
    vp: [390, 664],
    hp: {
      nav: { ua: u, platform: "iPhone", languages: "zh-CN", hc: 8, brands: null, webdriver: false },
      doc: false,
      cdp: false,
      ha: []
    },
    ag: [],
    ce: 0,
    ia: null,
    bh: null
  };
}

/* ---- Cap layout 封装 -------------------------------------------------------------
 * 两代封装，capBuildInstr 先认新版、再认旧版，都认不出就明确报错：
 *
 * 【新版 seal，2026-12-28 起】binding.ly = [种子, 16 字节密钥 hex]。
 *   ① 顶层 / 探针 p / signal sg 三层改成位置数组：槽位顺序由种子驱动
 *      xorshift 洗牌决定（slotOrder），字段名不再出现在载荷里；
 *   ② 其余嵌套对象（mainNav、hp、engine 等）键名改成
 *      hashWith(种子, 键名) >>> 16 的 16 位哈希；
 *   ③ 打包结果 canonical 序列化后，前面加 1 字节压缩标记（0=未压缩），
 *      用脚本内嵌的 ChaCha 密钥加密，nonce(12) + 密文再 base64。
 *   封装表 T（每层槽位/哈希/子层编号）、种子、密钥字都直接嵌在下发的
 *   探测脚本里，抠出来自己算即可，不执行服务端脚本。
 *
 * 【旧版 legacy，2026-12-19 起】binding.ly = [种子, x, c]。
 *   ① 载荷 d 必须是 ly[1]/ly[2] 驱动的 xorshift 流加密 + base64；
 *   ② 数据键名按 aliasLayout(ly[0], "t:"|"p:", key) 改写，state 基于
 *      「改名后的 canonical JSON」计算。ly[0] 不在响应里，但 hashWith
 *      每字节「先异或再乘 FNV prime（mod 2^32）」可逆 → 从别名键反推。
 * ------------------------------------------------------------------------------------ */
var CAP_FNV_INV = 899433627;   // 16777619 在 mod 2^32 下的逆元
var CAP_TOP_KEYS = ["v", "el", "p", "vp", "hp", "ag", "ce", "ia", "bh", "lw", "is"];

function capHashWith(seed, str) {
  var h = seed >>> 0;
  for (var i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0;
  }
  return h >>> 0;
}

function capHashSeedInvert(finalHash, str) {
  var h = finalHash >>> 0;
  for (var i = str.length - 1; i >= 0; i--) {
    h = ((Math.imul(h, CAP_FNV_INV) >>> 0) ^ str.charCodeAt(i)) >>> 0;
  }
  return h >>> 0;
}

function capAliasKey(seed, ns, k) {
  return "k" + capHashWith(seed, ns + k).toString(36);
}

/** 从探测脚本里解析 layout = { seed, x, y }；无 layout（旧版）时返回 null */
function capParseLayout(script) {
  var em = String(script || "").match(/x=(-?\d+)\|0,c=(\d+)/);
  if (!em) return null;
  var ly = { x: Number(em[1]) | 0, y: Number(em[2]) & 255 };
  var re = /\bk[0-9a-z]{2,12}\b/g;
  var seen = {}, m, tries = 0;
  while ((m = re.exec(script)) && tries < 400) {
    var tok = m[0];
    if (seen[tok]) continue;
    seen[tok] = 1;
    tries++;
    if (tok.length < 4) continue;
    var hv = parseInt(tok.slice(1), 36);
    if (!isFinite(hv)) continue;
    var seed = capHashSeedInvert(hv, "t:v");
    if (!(seed >= 1 && seed <= 0x7fffffff)) continue;
    var ok = true;
    for (var i = 0; i < CAP_TOP_KEYS.length; i++) {
      if (script.indexOf(capAliasKey(seed, "t:", CAP_TOP_KEYS[i])) < 0) { ok = false; break; }
    }
    if (!ok) continue;
    if (script.indexOf(capAliasKey(seed, "p:", "ua")) < 0) continue;
    if (script.indexOf(capAliasKey(seed, "p:", "mainNav")) < 0) continue;
    ly.seed = seed;
    return ly;
  }
  return null;
}

/** 按 layout 改写数据键名（顶层 t:，p 内层 p:） */
function capAliasD(data, seed) {
  var out = {};
  for (var k in data) {
    if (!Object.prototype.hasOwnProperty.call(data, k)) continue;
    var v = data[k];
    if (k === "p" && v && typeof v === "object") {
      var p2 = {};
      for (var pk in v) {
        if (Object.prototype.hasOwnProperty.call(v, pk)) p2[capAliasKey(seed, "p:", pk)] = v[pk];
      }
      out[capAliasKey(seed, "t:", k)] = p2;
    } else {
      out[capAliasKey(seed, "t:", k)] = v;
    }
  }
  return out;
}

function capUtf8Bytes(s) {
  var out = [];
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) {
      out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      var c2 = s.charCodeAt(i + 1);
      if (c2 >= 0xdc00 && c2 <= 0xdfff) {
        var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
        i++;
      } else {
        out.push(0xef, 0xbf, 0xbd);
      }
    } else {
      out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
  }
  return out;
}

function capB64Encode(bytes) {
  var out = "", i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    var n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += CAP_B64[(n >> 18) & 63] + CAP_B64[(n >> 12) & 63] + CAP_B64[(n >> 6) & 63] + CAP_B64[n & 63];
  }
  var rem = bytes.length - i;
  if (rem === 1) {
    var n1 = bytes[i] << 16;
    out += CAP_B64[(n1 >> 18) & 63] + CAP_B64[(n1 >> 12) & 63] + "==";
  } else if (rem === 2) {
    var n2 = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += CAP_B64[(n2 >> 18) & 63] + CAP_B64[(n2 >> 12) & 63] + CAP_B64[(n2 >> 6) & 63] + "=";
  }
  return out;
}

/** encryptLayout 等价实现：xorshift32(ly.x) 流加密 + base64 */
function capEncryptLayout(ly, text) {
  var bytes = capUtf8Bytes(text);
  var x = ly.x | 0, c = ly.y & 255;
  var enc = [];
  for (var i = 0; i < bytes.length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    c = bytes[i] ^ (x & 255) ^ c;
    enc.push(c & 255);
  }
  return capB64Encode(enc);
}


/* ---- 新版 seal 封装（2026-12-28 起）---- */

// 顶层字段顺序与 Cap 服务端 SHAPE 一致（位置数组的原始下标）
var CAP_TOP_KEYS_V2 = ["v", "el", "vp", "ag", "ia", "ce", "lw", "is", "wa", "p", "hp", "bh"];
// 探针字段顺序：48 字段版（2026-12-28）、加 tm 的 49 字段版（2026-12-29）、52 字段版（2027-01-02）
var CAP_PROBE_KEYS_48 = ["ua", "productSub", "webdriver", "oscpu", "deviceMemory",
  "uaDataPresent", "pdfViewerEnabled", "outerWH", "isExtended", "fontWidths",
  "maxTouchPoints", "juggler", "evalLen", "langs", "activeText", "lies", "cv", "dr",
  "tzo", "ws", "na", "ig", "sd", "no", "fm", "em", "urlq", "sm", "mct", "gp", "mz",
  "voices", "lc", "nl", "mc", "kbd", "uaData", "plugins", "engine", "screen",
  "stealth", "glsh", "tamper", "mainNav", "workerNav", "sg", "hev", "gpu"];
var CAP_PROBE_KEYS_49 = CAP_PROBE_KEYS_48.slice(0, 36).concat(["tm"], CAP_PROBE_KEYS_48.slice(36));
// 52 字段版（2027-01-02，capjs-core 0.1.31）：tm 后再加 au/ck/ld
var CAP_PROBE_KEYS_52 = CAP_PROBE_KEYS_48.slice(0, 36).concat(["tm", "au", "ck", "ld"], CAP_PROBE_KEYS_48.slice(36));
// signal 字段顺序与服务端 SHAPE.p.sg 一致
var CAP_SIGNAL_KEYS = ["attackGlobals", "automationMarkers", "createElementOverride",
  "cssTrigonometry", "deviceMemory", "eventIsTrusted", "fontList", "frameWebdriver",
  "getterToStringTrap", "hardwareConcurrency", "instanceOverrides", "intlLocale",
  "languages", "languagesWritable", "mathRandom", "mathResults", "mimeTypePrototypes",
  "monochromeDepth", "nanSignByte", "navigatorMethodNames", "nodeProcess", "oscpu",
  "pdfViewerEnabled", "platform", "pluginIntegrity", "pluginPrototypes",
  "radioFontFamily", "requestInitReads", "strippedBrowser", "timezone", "touchSupport",
  "userAgent", "vendor", "vendorGlobals", "webgl2Limits", "webglRenderer"];

/**
 * 从探测脚本里抠新版 seal 封装：封装表 T、洗牌种子、ChaCha 密钥字。
 * 脚本里没有封装表 → 返回 null（交给 legacy 解析）；有表但形状对不上
 * → 返回 { error }，让上层明确报错，而不是发注定失败的载荷。
 */
function capParseSealLayout(script) {
  var tm = String(script || "").match(/var T=(\[\[[\s\S]*?\]\]),f=function\(v,n\)/);
  if (!tm) return null;
  var table;
  try { table = JSON.parse(tm[1]); } catch (e) { return { error: "seal 封装表解析失败" }; }
  if (!Array.isArray(table) || table.length < 11) return { error: "seal 封装表形状异常" };
  for (var i = 0; i < table.length; i++) {
    if (!Array.isArray(table[i]) || !table[i].length) return { error: "seal 封装表形状异常" };
    for (var j = 0; j < table[i].length; j++) {
      var e = table[i][j];
      var okEntry = typeof e === "number" ||
        (Array.isArray(e) && e.length === 2 && typeof e[0] === "number" && typeof e[1] === "number");
      if (!okEntry) return { error: "seal 封装表形状异常" };
    }
  }
  // 三层位置数组的长度必须与已知字段表对得上，否则槽位映射不可信
  if (table[0].length !== CAP_TOP_KEYS_V2.length) {
    return { error: "seal 顶层字段数对不上（" + table[0].length + "），Cap 协议可能又更新了" };
  }
  var probeKeys = table[1].length === CAP_PROBE_KEYS_52.length ? CAP_PROBE_KEYS_52 :
    table[1].length === CAP_PROBE_KEYS_49.length ? CAP_PROBE_KEYS_49 :
    table[1].length === CAP_PROBE_KEYS_48.length ? CAP_PROBE_KEYS_48 : null;
  if (!probeKeys) {
    return { error: "seal 探针字段数对不上（" + table[1].length + "），Cap 协议可能又更新了" };
  }
  if (!table[10] || table[10].length !== CAP_SIGNAL_KEYS.length) {
    return { error: "seal signal 字段数对不上，Cap 协议可能又更新了" };
  }
  var sm = script.match(/\(q\[j\],(\d+)\)>>>16/);
  if (!sm) return { error: "未找到 seal 洗牌种子" };
  var km = script.match(/w=\[1634760805,824206446,2036477238,1797285236,(-?\d+),(-?\d+),(-?\d+),(-?\d+),(-?\d+),(-?\d+),(-?\d+),(-?\d+),0\]/);
  if (!km) return { error: "未找到 seal 加密密钥" };
  var keyWords = [Number(km[1]), Number(km[2]), Number(km[3]), Number(km[4])];
  if (keyWords[0] !== Number(km[5]) || keyWords[1] !== Number(km[6]) ||
      keyWords[2] !== Number(km[7]) || keyWords[3] !== Number(km[8])) {
    return { error: "seal 加密密钥校验不符" };
  }
  return { table: table, seed: Number(sm[1]), keyWords: keyWords, probeKeys: probeKeys };
}

/** 与服务端 slotOrder 等价：种子驱动 xorshift，逐层洗牌出槽位顺序 */
function capSlotOrders(seed, table) {
  var x = seed | 0;
  var orders = [];
  for (var n = 0; n < table.length; n++) {
    var order = [];
    for (var i = 0; i < table[n].length; i++) order.push(i);
    for (var j = order.length - 1; j > 0; j--) {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      var k = (x >>> 0) % (j + 1);
      var tmp = order[j]; order[j] = order[k]; order[k] = tmp;
    }
    orders.push(order);
  }
  return orders;
}

/** 把命名对象按槽位顺序摆成位置数组；没有的字段留空位（打包成 {} 空洞） */
function capPositional(obj, keys, order) {
  var out = new Array(order.length);
  for (var slot = 0; slot < order.length; slot++) {
    var key = keys[order[slot]];
    if (key && obj && Object.prototype.hasOwnProperty.call(obj, key)) out[slot] = obj[key];
  }
  return out;
}

/** 与客户端 pack 等价：位置数组原样递归，嵌套对象键名换 16 位哈希 */
function capPackLayout(table, seed, data) {
  function pack(v, n) {
    if (v === undefined || typeof v === "function") return {};
    if (n < 0 || v === null || typeof v !== "object") return v;
    var t = table[n], o = [], i;
    function child(e) { return typeof e === "number" ? -1 : e[1]; }
    if (Array.isArray(v)) {
      for (i = 0; i < t.length; i++) o[i] = pack(v[i], child(t[i]));
      return o;
    }
    for (i = 0; i < t.length; i++) o[i] = {};
    var extra = {}, hasExtra = false;
    var q = Object.keys(v);
    for (var j = 0; j < q.length; j++) {
      var key = q[j];
      var h = +key >= 0 ? +key : capHashWith(seed, key) >>> 16;
      for (i = 0; i < t.length; i++) {
        if ((typeof t[i] === "number" ? t[i] : t[i][0]) === h) break;
      }
      if (i < t.length) o[i] = pack(v[key], child(t[i]));
      else { extra[key] = v[key]; hasExtra = true; }
    }
    if (hasExtra) o[t.length] = extra;
    return o;
  }
  return pack(data, 0);
}

/** 与客户端 seal 等价：ChaCha 流加密（未压缩标记 0），nonce + 密文 base64 */
function capSealText(keyWords, text) {
  var body = capUtf8Bytes(text);
  var plain = [0].concat(body);
  var nonce = [];
  for (var i = 0; i < 12; i++) nonce.push((Math.random() * 256) | 0);
  var w = [1634760805, 824206446, 2036477238, 1797285236,
    keyWords[0] | 0, keyWords[1] | 0, keyWords[2] | 0, keyWords[3] | 0,
    keyWords[0] | 0, keyWords[1] | 0, keyWords[2] | 0, keyWords[3] | 0, 0];
  for (i = 0; i < 12; i += 4) {
    w.push(nonce[i] | (nonce[i + 1] << 8) | (nonce[i + 2] << 16) | (nonce[i + 3] << 24));
  }
  var x = new Array(16);
  var out = nonce.slice();
  function mix(a, b, c, d, up, down) {
    x[a] = (x[a] + x[b]) | 0;
    var t = x[d] ^ x[a];
    x[d] = (t << up) | (t >>> (32 - up));
    x[c] = (x[c] + x[d]) | 0;
    t = x[b] ^ x[c];
    x[b] = (t << down) | (t >>> (32 - down));
  }
  function quarter(a, b, c, d) {
    mix(a, b, c, d, 16, 12);
    mix(a, b, c, d, 8, 7);
  }
  for (var at = 0; at < plain.length; at += 64) {
    for (i = 0; i < 16; i++) x[i] = w[i] | 0;
    for (var r = 0; r < 10; r++) {
      for (i = 0; i < 4; i++) quarter(i, i + 4, i + 8, i + 12);
      for (i = 0; i < 4; i++) {
        quarter(i, ((i + 1) & 3) + 4, ((i + 2) & 3) + 8, ((i + 3) & 3) + 12);
      }
    }
    for (i = 0; i < 64 && at + i < plain.length; i++) {
      out.push(plain[at + i] ^ (((x[i >> 2] + w[i >> 2]) | 0) >>> ((i & 3) * 8)) & 255);
    }
    w[12] = (w[12] + 1) | 0;
  }
  return capB64Encode(out);
}

/** 新版 seal：命名 d → 位置数组 → 打包 → 序列化 → 加密，返回 { ser, dOut } */
function capBuildSealedD(seal, baseD) {
  var orders = capSlotOrders(seal.seed, seal.table);
  var probe = {};
  for (var k in baseD.p) {
    if (Object.prototype.hasOwnProperty.call(baseD.p, k)) probe[k] = baseD.p[k];
  }
  probe.sg = capPositional(baseD.p.sg, CAP_SIGNAL_KEYS, orders[10]);
  var top = {};
  for (var t in baseD) {
    if (Object.prototype.hasOwnProperty.call(baseD, t)) top[t] = baseD[t];
  }
  top.p = capPositional(probe, seal.probeKeys, orders[1]);
  var data = capPositional(top, CAP_TOP_KEYS_V2, orders[0]);
  var ser = JSON.stringify(capCanon(capPackLayout(seal.table, seal.seed, data)));
  return { ser: ser, dOut: capSealText(seal.keyWords, ser) };
}

/**
 * 完整构造 instrumentation 载荷：{ i, state, d }
 * 成功返回 { instr }，失败返回 { error }
 */
function capBuildInstr(blob, ua) {
  var script;
  try {
    script = capUtf8(capInflateRaw(capB64ToBytes(blob)));
  } catch (e) {
    return { error: "探测脚本解压失败: " + String(e && e.message ? e.message : e) };
  }

  var p = capParseInstrScript(script);
  if (p.error) return p;
  if (!p.id) return { error: "未找到挑战 nonce" };

  var unsafe = capInstrBodyAllowed(p.body);
  if (unsafe) return { error: "探测脚本未通过安全校验（" + unsafe + "）" };

  var dvKey;
  try {
    dvKey = capBuildDvKey(p.body, ua);
  } catch (e) {
    return { error: "dvKey 计算失败: " + String(e && e.message ? e.message : e) };
  }

  var baseD = capBuildD(ua);
  var ser, dOut;
  var seal = capParseSealLayout(script);
  if (seal && seal.error) return { error: seal.error };
  if (seal) {
    var sealed = capBuildSealedD(seal, baseD);
    ser = sealed.ser;
    dOut = sealed.dOut;
    console.log("sb-checkin: [cap] 检测到新版 layout 封装，d 已打包加密（" + dOut.length + " 字符）");
  } else {
    var lay = capParseLayout(script);
    if (!lay) {
      // 两种封装都认不出：发出去只会 failed_challenge，明确报错停下，
      // 不要像 2026-12-31 那样静默回退明文、白重试三轮。
      return { error: "未找到 layout 封装（Cap 协议可能又更新了），已停止发送注定失败的明文载荷" };
    }
    ser = JSON.stringify(capCanon(capAliasD(baseD, lay.seed)));
    dOut = capEncryptLayout(lay, ser);
    console.log("sb-checkin: [cap] 检测到 layout 封装，d 已加密（" + dOut.length + " 字符）");
  }

  // mix = 4 个 dvKey 值按变量顺序用逗号拼接（服务端与客户端一致）
  var parts = [];
  for (var i = 0; i < p.vars.length; i++) parts.push(String(dvKey[p.vars[i]]));
  var mix = parts.join(",");

  var g1Name = p.seeds[0].name, g2Name = p.seeds[1].name;
  var G1 = capFnv1aResume((p.seeds[0].k ^ capFnv1aResume(p.seeds[0].s, mix)) >>> 0, ser);
  var G2 = capFnv1aResume((p.seeds[1].k ^ capFnv1aResume(p.seeds[1].s, mix)) >>> 0, ser);

  var state = {};
  for (var j = 0; j < p.vars.length; j++) {
    var v = p.vars[j];
    var bits = (dvKey[v] ^ p.salts[v]) >>> 0;
    // 按完整标识符匹配（避免 vkuaqdm / vkuaqdm2 这类前缀撞车）
    var ft = "," + String(p.folds[v] || "").replace(/\^/g, ",") + ",";
    if (ft.indexOf("," + g1Name + ",") >= 0) bits = (bits ^ G1) >>> 0;
    if (ft.indexOf("," + g2Name + ",") >= 0) bits = (bits ^ G2) >>> 0;
    state[v] = ((bits & 0x7fffffff) % 900000) + 100000;
  }

  return { instr: { i: p.id, state: state, d: dOut } };
}

/**
 * 解析「Cap 验证出口」参数，得到候选出口列表。
 * cap_node 支持逗号 / 空格分隔多个策略组或节点名；留空则只用内置分流。
 * 列表末尾总会补上「跟随内置分流」（null）作为兜底。
 * ⚠️ 不再硬编码任何策略组名：填入不存在的名字时 Loon 只会提示
 *    "can not find policy: xxx, use the global first node" 并静默回退，
 *    既达不到目的，又白耗一次超时。
 */
function capParseNodes(raw) {
  var list = [];
  var s = String(raw === undefined || raw === null ? "" : raw).trim();
  if (s && s !== "false") {
    var parts = s.split(/[,，\s]+/);
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i].trim();
      if (p && p !== "false") list.push(p);
    }
  }
  list.push(null);                     // 兜底：跟随内置分流
  return list;
}

/** 候选出口去重，并把「上次成功的出口」提到最前 */
function capNodePlan() {
  var cand = capParseNodes(arg.cap_node);
  var uniq = [], seen = {}, i, k;
  for (i = 0; i < cand.length; i++) {
    k = cand[i] === null ? "__direct__" : String(cand[i]);
    if (seen[k]) continue;
    seen[k] = 1;
    uniq.push(cand[i]);
  }
  var learned = String($persistentStore.read(CAP_ROUTE_KEY) || "").trim();
  if (learned) {
    for (i = 0; i < uniq.length; i++) {
      k = uniq[i] === null ? "__direct__" : String(uniq[i]);
      if (k === learned) {
        if (i > 0) uniq.unshift(uniq.splice(i, 1)[0]);
        break;
      }
    }
  }
  return uniq;
}

/** 把「打通过的出口」记下来，下次首发就用它 */
function capRememberRoute(node) {
  try {
    $persistentStore.write(node ? String(node) : "__direct__", CAP_ROUTE_KEY);
  } catch (e) {
    /* 存储失败不影响签到 */
  }
}

/** 出口的可读名，用于日志 */
function capNodeName(node) {
  return node ? String(node) : "默认路由";
}

/**
 * 完整走一遍 Cap 验证，换取 cap-token。
 * @param endpoint   形如 https://capjs.net/xxx/
 * @param ua         与浏览器一致的 User-Agent
 * @param siteOrigin 站点源，用于 Origin / Referer
 * @param cb         function(errMsg, token)
 */
function capFetchToken(endpoint, ua, siteOrigin, cb) {
  var nodes = capNodePlan();
  var goodIdx = 0;                     // 已确认可用的出口下标
  var startedAt = Date.now();
  var flow = 0;                        // 第几轮（1 = 首次）
  var lastErr = "";                    // 最后一次失败原因，用于最终上报

  var names = [];
  for (var ni = 0; ni < nodes.length; ni++) names.push(capNodeName(nodes[ni]));
  console.log("sb-checkin: [cap] 出口候选：" + names.join(" -> "));

  function capHeaders() {
    return {
      "User-Agent": ua || DEFAULT_UA,
      "Accept": "application/json, text/plain, */*",
      "Accept-Language": "zh-CN,zh;q=0.9",
      "Content-Type": "application/json",
      "Origin": siteOrigin,
      "Referer": siteOrigin + "/"
    };
  }

  /**
   * 发一次 cap 请求。遇到网络错误时从 startIdx 起轮换出口。
   * 回调给出 usedIdx：最后一个真正返回响应的出口下标，
   * 后续请求直接以它为起点，不再回到「已证明不通」的出口。
   * noRetry=true 时禁止换出口重发同一请求（redeem 用：token 一次性，重发必 403）。
   */
  function capPost(path, body, startIdx, done, noRetry) {
    var idx = startIdx % nodes.length;
    var tries = 0;
    function once() {
      var node = nodes[idx];
      var opts = {
        url: endpoint + path,
        headers: capHeaders(),
        body: body,
        "auto-cookie": false,
        insecure: false,
        timeout: CAP_TIMEOUT
      };
      if (node) opts.node = node;
      console.log("sb-checkin: [cap] POST " + path + "（出口：" + capNodeName(node) + "）");
      $httpClient.post(opts, function (err, resp, data) {
        if (err && !noRetry && tries < nodes.length - 1) {
          tries++;
          idx = (idx + 1) % nodes.length;
          console.log("sb-checkin: [cap] " + path + " 失败（" + err + "），换出口重试");
          return once();
        }
        done(err, resp, data, idx);
      });
    }
    once();
  }

  /**
   * 一轮完整流程：challenge -> 探测脚本 + PoW -> redeem
   * 失败标记：网络层失败和「兑换被拒」都走重来（换新挑战）；
   * 协议层的异常（格式错、参数错、探测脚本解不出）直接判失败，重试也无用。
   */
  function startFlow() {
    if (flow >= CAP_FLOW_MAX) {
      return cb(lastErr
        ? lastErr + "（已重试 " + flow + " 轮）"
        : "人机验证未通过（已重试 " + flow + " 轮）");
    }
    if (Date.now() - startedAt > CAP_FLOW_BUDGET) {
      return cb("人机验证超时（超出 " + Math.round(CAP_FLOW_BUDGET / 1000) + " 秒预算）");
    }
    flow++;
    if (flow > 1) {
      console.log("sb-checkin: [cap] 第 " + flow + " 轮：重新申请挑战（上一枚 token 已被服务端消费，不能复用）");
    }

    capPost("challenge", "{}", goodIdx, function (err, resp, data, idx) {
      if (err) {
        lastErr = "挑战请求失败（出口均无响应）: " + err;
        console.log("sb-checkin: [cap] " + lastErr + "，重来");
        return startFlow();
      }
      goodIdx = idx;

      var code = statusOf(resp);
      var raw = String(data || "");
      if (code !== 200) return cb("挑战请求 HTTP " + code + " " + raw.slice(0, 120));

      var ch = null;
      try { ch = JSON.parse(raw); } catch (e) { ch = null; }
      if (!ch || !ch.challenge || !ch.token) return cb("挑战响应格式异常: " + raw.slice(0, 120));

      var cNum = Number(ch.challenge.c) || 0;
      var sNum = Number(ch.challenge.s) || 0;
      var dNum = Number(ch.challenge.d) || 0;
      if (!cNum || !sNum || !dNum) return cb("挑战参数异常");
      console.log("sb-checkin: [cap] 挑战参数 c=" + cNum + " s=" + sNum + " d=" + dNum +
        (ch.instrumentation ? "（含 instrumentation）" : ""));

      // 1) 构造 instrumentation 载荷（每轮挑战都要重做：nonce 和盐值都是新的）
      var instr = null;
      if (ch.instrumentation) {
        var t1 = Date.now();
        var r = capBuildInstr(ch.instrumentation, ua);
        if (r.error) return cb("人机验证载荷构造失败: " + r.error);
        instr = r.instr;
        console.log("sb-checkin: [cap] 探测载荷构造完成（" + (Date.now() - t1) + "ms，d=" +
          instr.d.length + " 字节）");
      }

      // 2) 求解 PoW（同步，耗时较长）
      var t0 = Date.now();
      var solutions;
      try {
        solutions = capSolvePoW(ch.token, cNum, sNum, dNum);
      } catch (e) {
        return cb("工作量证明计算失败: " + String(e && e.message ? e.message : e));
      }
      console.log("sb-checkin: [cap] PoW 求解完成，耗时 " + (Date.now() - t0) + "ms");

      // ⚠️ 2026-12-19：锁屏/后台时 JS 被 iOS 挂起 → PoW 算完挑战可能已过期（TTL 5 分钟），
      // 拿过期 token 去 redeem 必 403。这里发现已到期就丢弃这轮、重置预算、换新挑战重来；
      // 用户解锁后新挑战几秒就能通过，不再白跑一次失效的 redeem。
      var expiresAt = Number(ch.expires) || 0;
      if (expiresAt && Date.now() >= expiresAt - 3000) {
        lastErr = "挑战已过期（PoW 耗时 " + (Date.now() - t0) + "ms，脚本可能被后台挂起），已换新挑战重来";
        console.log("sb-checkin: [cap] " + lastErr);
        startedAt = Date.now();
        return startFlow();
      }

      // 3) 兑换 cap-token
      var payload = { token: ch.token, solutions: solutions };
      if (instr) payload.instr = instr;
      var redeemBody = JSON.stringify(payload);

      // redeemRetry = 已做的「请求未发出」原样重试次数（不占 CAP_FLOW 轮次，
      // 轮次只数重新申请挑战的次数）。同出口、同载荷，noRetry=true 禁止换出口。
      function redeemOnce(redeemRetry) {
      capPost("redeem", redeemBody, goodIdx, function (err2, resp2, data2, idx2) {
        goodIdx = idx2;

        if (err2) {
          // 「请求未发出」类失败（TLS 握手/证书/DNS/连接被拒）：服务端没收到，
          // token 未被消费，原样重试同一载荷安全，省一轮重新申请挑战 + PoW。
          if (isPreSendError(err2) && redeemRetry < NET_RETRY_DELAYS.length) {
            var wait = NET_RETRY_DELAYS[redeemRetry];
            console.log("sb-checkin: [cap] 兑换请求未发出（" + friendlyError(err2) +
              "），token 未消费，" + (wait / 1000) + "s 后原样重试兑换（第 " +
              (redeemRetry + 1) + " 次）");
            setTimeout(function () { redeemOnce(redeemRetry + 1); }, wait);
            return;
          }
          // 其余网络层失败（超时/连接中断等）：这枚 token 可能已被服务端消费
          // （响应丢在回程），不能原样重发，只能连同 challenge 一起重来
          lastErr = "兑换请求失败（出口均无响应）: " + err2;
          console.log("sb-checkin: [cap] " + lastErr + "，重来");
          return startFlow();
        }

        var code2 = statusOf(resp2);
        var raw2 = String(data2 || "");
        var r2 = null;
        try { r2 = JSON.parse(raw2); } catch (e) { r2 = null; }

        if (code2 === 200 && r2 && r2.success && r2.token) {
          if (idx2 > 0) capRememberRoute(nodes[idx2]);   // 只有「换过出口才成功」才值得记
          console.log("sb-checkin: [cap] 已取得 cap-token（出口：" + capNodeName(nodes[idx2]) +
            "，第 " + flow + " 轮）");
          return cb(null, r2.token);
        }

        // 把服务端给的 reason / flags / checks 全打出来，便于定位是哪一项没过
        var eMsg = r2 && r2.error ? String(r2.error) : "";
        var rMsg = r2 && r2.reason ? String(r2.reason) : "";
        var extra = "";
        if (r2 && r2.flags) extra += " flags=" + JSON.stringify(r2.flags).slice(0, 200);
        if (r2 && r2.checks) extra += " checks=" + JSON.stringify(r2.checks).slice(0, 240);
        var reason = eMsg + (rMsg ? " (" + rMsg + ")" : "");
        if (!reason) reason = raw2.slice(0, 160) || "（空响应）";
        lastErr = "兑换失败（HTTP " + code2 + "）: " + reason;
        console.log("sb-checkin: [cap] " + lastErr + extra);

        // 关键：redeem 是一次性消费请求。服务端已给出响应，说明这枚 token
        // 已被消费（包括原样重试时回 already redeemed 的误判兜底情况），
        // 不能再原样重试，只能申请新挑战重来（仍受 CAP_FLOW_MAX 总轮次上限）。
        if (/already redeemed/i.test(reason)) {
          console.log("sb-checkin: [cap] token 已被服务端消费，重新申请挑战重来");
        }
        return startFlow();
      }, true);
      }
      redeemOnce(0);
    });
  }

  startFlow();
}

/* ======================================================================
 * 主流程
 * ==================================================================== */

function main() {
  var cookie = $persistentStore.read(COOKIE_KEY);
  console.log("sb-checkin: 脚本已执行，Cookie " + (cookie ? "已存储 (" + cookie.length + " 字符)" : "未存储"));
  var _om0 = String(arg.checkin_url || "https://sb.sb/signin/").match(/^https?:\/\/[^\/]+/);
  var _origin0 = _om0 ? _om0[0] : "https://sb.sb";
  if (!cookie) {
    notify("🍪 未找到 Cookie", lines([
      "👉 请先用浏览器登录一次论坛",
      "🔐 插件会自动捕获并保存 Cookie"
    ]), { openUrl: _origin0 + "/" });
    console.log("sb-checkin: 缺少 Cookie");
    $done();
    return;
  }

  var savedAt = parseInt($persistentStore.read(TS_KEY) || "0", 10) || 0;
  // 作为正文里的独立一行，缺失时由 lines() 自动过滤
  var savedLine = savedAt ? "🕒 Cookie 保存于 " + new Date(savedAt).toLocaleString() : "";

  var url = String(arg.checkin_url || "https://sb.sb/signin/").trim() || "https://sb.sb/signin/";
  var method = String(arg.checkin_method || "POST").toUpperCase();

  var originMatch = url.match(/^https?:\/\/[^\/]+/);
  var origin = originMatch ? originMatch[0] : "https://sb.sb";
  var ua = $persistentStore.read(UA_KEY) || DEFAULT_UA;

  function headersFor(extra) {
    var h = {
      "Cookie": cookie,
      "User-Agent": ua,
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "zh-CN,zh;q=0.9",
      "Referer": origin + "/signin/",
      "Origin": origin
    };
    if (extra) {
      for (var k in extra) { h[k] = extra[k]; }
    }
    return h;
  }

  // 统一：显式管理 Cookie，禁用 Loon 内部 Cookie 罐的复用/覆盖
  // insecure:false 显式校验证书（Loon 默认 true 会放行不受信任证书）
  function baseOptions(withUrl) {
    return { url: withUrl, headers: headersFor(), "auto-cookie": false, insecure: false, timeout: 20000 };
  }

  /**
   * 第 3 步：POST 签到（可带 capToken）
   * @param onRetry 重来入口（null = 不再重试）。
   *                cap-token 是一次性的，超时类失败重来必须重新走一遍 Cap 验证。
   * @param attempt 同路由尝试次数（仅「请求未发出」类失败时递增，不耗 cap-token）。
   */
  function doCheckin(target, csrf, capToken, onRetry, attempt) {
    var tryNo = attempt || 1;
    var msg = String(arg.signin_message || "").trim();
    var body = "_csrf=" + encodeURIComponent(csrf) + "&message=" + encodeURIComponent(msg);
    if (capToken) body += "&cap-token=" + encodeURIComponent(capToken);

    // ⚠️ 站点为 AJAX 接口：不带 X-Requested-With 头的 POST 会被拒绝（实测 404/403）
    var postOpts = baseOptions(target);
    postOpts.headers = headersFor({
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Requested-With": "XMLHttpRequest"
    });
    postOpts.body = body;
    console.log("sb-checkin: POST " + target + "（含 cap-token=" + (capToken ? "是" : "否") +
      (tryNo > 1 ? "，第 " + tryNo + " 次尝试" : "") + "）");

    $httpClient.post(postOpts, function (err2, resp2, data2) {
      if (err2) {
        // 请求根本没发出去（TLS 握手/证书/DNS/连接被拒）时 cap-token 不会被消费，
        // 同路由重试安全；超时/连接中断可能已到服务端，交给 onRetry 换新 cap-token
        if (isPreSendError(err2) && tryNo <= NET_RETRY_DELAYS.length) {
          var wait = NET_RETRY_DELAYS[tryNo - 1];
          console.log("sb-checkin: POST 失败（第 " + tryNo + " 次，请求未发出）：" + err2 +
            "，" + (wait / 1000) + "s 后同路由重试");
          setTimeout(function () { doCheckin(target, csrf, capToken, onRetry, tryNo + 1); }, wait);
          return;
        }
        if (onRetry) {
          console.log("sb-checkin: POST 失败 " + err2 + "，重新取 cap-token 后重试");
          return onRetry();
        }
        notify("🔌 签到请求失败", lines([
          "📍 提交到：" + target,
          "⚠️ " + friendlyError(err2),
          tryNo > 1 ? "🔁 已同路由重试 " + (tryNo - 1) + " 次" : "",
          "👉 稍后可点定时脚本「sb论坛自动签到」的运行按钮再跑一次"
        ]));
        console.log("sb-checkin: POST 失败 " + err2);
        $done();
        return;
      }
      var html2 = String(data2 || "");
      var code2 = statusOf(resp2);
      console.log("sb-checkin: POST -> HTTP " + code2 + " | " + brief(html2));

      // 1) JSON 响应（站点 AJAX 接口的标准返回：{ok, message, redirect, html}）
      var json = null;
      if (/^\s*\{/.test(html2)) {
        try { json = JSON.parse(html2); } catch (e) { json = null; }
      }
      if (json && typeof json === "object") {
        console.log("sb-checkin: POST JSON -> " + JSON.stringify(json).slice(0, 240));
        var okVal = json.ok === 1 || json.ok === true;
        var jmsg = String(json.message || json.msg || "").trim();
        var jhtml = String(json.html || "");

        // html 字段里可能带签到结果块
        var jr = jhtml.match(/class="signin-result([^"]*)"[^>]*>([\s\S]*?)<\/div>/);
        if (jr) {
          var jcls = jr[1] || "";
          var jtext = stripTags(jr[2]) || jmsg;
          if (jcls.indexOf("success") !== -1) {
            clearCookieInvalid();
            notify("✅ 签到成功", lines(signLines(jtext)));
          } else {
            notify("❌ 签到未成功", lines([
              "💬 " + jtext,
              jmsg && jmsg !== jtext ? "📨 " + jmsg : ""
            ]));
          }
          console.log("sb-checkin: JSON.html signin-result" + jcls + " | " + jtext);
        } else if (/已签到/.test(jmsg)) {
          clearCookieInvalid();
          notify("☑️ 今日已签到", lines(signLines(jmsg).concat(["💤 无需重复签到"])));
        } else if (okVal) {
          clearCookieInvalid();
          notify("✅ 签到成功", lines(signLines(jmsg || "HTTP " + code2)));
        } else if (/人机验证|captcha|cap-token|验证/i.test(jmsg)) {
          notify("🤖 人机验证未通过", lines([
            "💬 " + jmsg,
            "🧩 Cap 验证可能已变更",
            "👉 请把这条提示反馈给作者"
          ]));
          console.log("sb-checkin: 服务端返回人机验证相关错误");
        } else if (/登录|未登录|session/i.test(jmsg)) {
          markCookieInvalid("POST JSON: " + jmsg);
          notify("🔑 Cookie 已失效", lines([
            "💬 服务端：" + jmsg,
            savedLine,
            "👉 请重新登录论坛一次",
            "🔐 插件会自动重新捕获 Cookie"
          ]), { openUrl: origin + "/" });
        } else {
          notify("❌ 签到未成功", lines([
            "💬 " + (jmsg || "服务端未给原因"),
            "🌐 HTTP " + code2
          ]));
        }
        $done();
        return;
      }

      // 2) HTML 响应：签到结果块（旧版页面兼容）
      console.log("sb-checkin: POST -> HTTP " + code2 + " | 标题「" + pageTitle(html2) + "」");
      var rm = html2.match(/class="signin-result([^"]*)"[^>]*>([\s\S]*?)<\/div>/);
      if (rm) {
        var cls = rm[1] || "";
        var text = stripTags(rm[2]);
        if (cls.indexOf("success") !== -1) {
          clearCookieInvalid();
          notify("✅ 签到成功", lines(signLines(text)));
        } else {
          notify("❌ 签到未成功", lines([
            "💬 " + text,
            "🌐 HTTP " + code2
          ]));
        }
        console.log("sb-checkin: signin-result" + cls + " | " + text);
        $done();
        return;
      }

      // 3) 已签到
      if (html2.indexOf("今日已签到") !== -1) {
        clearCookieInvalid();
        notify("☑️ 今日已签到", lines(["💤 无需重复签到"]));
        console.log("sb-checkin: 今日已签到（POST 阶段检测）");
        $done();
        return;
      }

      // 4) 地区限制
      if (looksRegionBlocked(html2)) {
        notify("🚫 地区限制，无法签到", lines([
          "⚠️ 签到请求被地区限制拦截",
          "🌐 HTTP " + code2,
          "👉 请检查代理出口"
        ]));
        console.log("sb-checkin: POST 命中地区限制页");
        $done();
        return;
      }

      // 5) 明确失败：404 / 登录页
      //    注：NodeBB 对「无有效会话」的提交同样返回 404，因此两种情况都标记失效，
      //    让捕获脚本在用户下次浏览论坛时重新捕获（重新捕获本身不会有害）。
      if (code2 === 404 || looksLoggedOut(html2)) {
        var isLogin = looksLoggedOut(html2);
        var why = isLogin
          ? "服务端把请求当成了未登录"
          : "提交地址返回 404（会话失效或接口路径变化）";
        markCookieInvalid("POST " + (isLogin ? "落入登录页" : "HTTP 404"));
        notify(
          "❌ 签到未成功",
          lines([
            "📍 提交到：" + target,
            "🌐 HTTP " + code2 + " · " + why,
            savedLine,
            "👉 " + (isLogin ? "请重新登录论坛一次" : "若反复出现，可能是接口变更"),
            "🏷️ 页面：" + (pageTitle(html2) || "无标题")
          ]),
          isLogin ? { openUrl: origin + "/" } : undefined
        );
        console.log("sb-checkin: POST 失败判定 -> " + why);
        $done();
        return;
      }

      // 6) 兜底：成功关键字 / 状态码
      var kw = String(arg.success_keyword || "").trim();
      if (kw && html2.indexOf(kw) !== -1) {
        clearCookieInvalid();
        notify("✅ 签到成功", lines([
          "🌐 HTTP " + code2,
          "🔎 " + brief(html2)
        ]));
      } else {
        notify("⚠️ 签到结果待确认", lines([
          "🌐 HTTP " + code2,
          "📍 提交到：" + target,
          "🔎 " + brief(html2)
        ]));
      }
      $done();
    });
  }

  // ---------- 第 1 步：GET 签到页 ----------
  /**
   * 拉取签到页。站点曾把签到页由 /signin/ 改为 /checkin/，
   * 若配置地址返回 404，会自动改用新路径再试一次（allowAltPath）。
   */
  function fetchCheckinPage(pageUrl, allowAltPath, attempt) {
    var tryNo = attempt || 1;
    console.log("sb-checkin: 正在请求 " + pageUrl + (tryNo > 1 ? "（第 " + tryNo + " 次尝试）" : ""));
    $httpClient.get(baseOptions(pageUrl), function (err, resp, data) {
    if (err) {
      // 网络/TLS 抖动（如出口握手异常）同路由重试：GET 幂等，安全
      if (tryNo <= NET_RETRY_DELAYS.length) {
        var wait = NET_RETRY_DELAYS[tryNo - 1];
        console.log("sb-checkin: GET 失败（第 " + tryNo + " 次）：" + err + "，" + (wait / 1000) + "s 后重试");
        setTimeout(function () { fetchCheckinPage(pageUrl, allowAltPath, tryNo + 1); }, wait);
        return;
      }
      notify("🔌 签到页打不开", lines([
        "📍 " + pageUrl,
        "⚠️ " + friendlyError(err),
        "🔁 已重试 " + NET_RETRY_DELAYS.length + " 次"
      ]));
      console.log("sb-checkin: GET 失败（已重试 " + NET_RETRY_DELAYS.length + " 次）" + err);
      $done();
      return;
    }
    var html = String(data || "");
    var code = statusOf(resp);
    console.log("sb-checkin: GET -> HTTP " + code + " | 标题「" + pageTitle(html) + "」| " + brief(html));

    // 地区限制（该站对部分地区封锁，返回 404）
    if (looksRegionBlocked(html)) {
      notify("🚫 地区限制，无法签到", lines([
        "⚠️ 论坛提示「暂未对您所在地区开放」",
        "🌐 HTTP " + code,
        "👉 请确认签到请求走了代理出口"
      ]));
      console.log("sb-checkin: 命中地区限制页");
      $done();
      return;
    }

    if (code === 404) {
      // 路径可能已变更（如 /signin/ -> /checkin/），自动改试一次
      var alt = String(pageUrl).replace(/\/signin\/?$/i, "/checkin/");
      if (allowAltPath && alt !== pageUrl) {
        console.log("sb-checkin: " + pageUrl + " 返回 404，自动改试 " + alt);
        return fetchCheckinPage(alt, false);
      }
      notify("❌ 签到页不存在", lines([
        "🌐 HTTP 404 · " + pageUrl,
        "⚠️ 可能是接口路径变化或地区限制",
        "🔎 " + brief(html)
      ]));
      console.log("sb-checkin: GET 404");
      $done();
      return;
    }

    if (code === 401 || code === 403) {
      markCookieInvalid("GET HTTP " + code);
      notify("🔑 Cookie 已失效", lines([
        "🌐 签到页返回 HTTP " + code,
        savedLine,
        "👉 请重新登录论坛一次",
        "🔐 插件会自动重新捕获 Cookie"
      ]), { openUrl: origin + "/" });
      console.log("sb-checkin: GET 未授权 HTTP " + code);
      $done();
      return;
    }

    // 被重定向到登录页
    if (looksLoggedOut(html)) {
      markCookieInvalid("GET 跳转到登录页");
      notify("🔑 Cookie 已失效", lines([
        "⚠️ 签到页跳转到了登录页",
        savedLine,
        "👉 请重新登录论坛一次",
        "🔐 插件会自动重新捕获 Cookie"
      ]), { openUrl: origin + "/" });
      console.log("sb-checkin: 页面为登录页，判定未登录");
      $done();
      return;
    }

    // 已签到
    if (html.indexOf("今日已签到") !== -1) {
      clearCookieInvalid();
      notify("☑️ 今日已签到", lines(["💤 今天已经签过啦，明天再来"]));
      console.log("sb-checkin: 今日已签到（GET 阶段检测）");
      $done();
      return;
    }

    // 解析真实提交表单（站点改版时自动跟随；同时取该表单自己的 _csrf + 校验同源）
    var submitForm = findSubmitForm(html, origin, pageUrl);
    var discovered = submitForm && submitForm.action ? submitForm.action : "";
    var target = discovered || pageUrl;
    console.log("sb-checkin: 签发表单提交地址 = " + (discovered || "(未找到签到表单，回退配置地址)") + " -> " + target);

    var csrfMatch = html.match(/name="_csrf"\s+value="([^"]+)"/);
    var csrf = (submitForm && submitForm.csrf) || (csrfMatch ? csrfMatch[1] : "");
    if (!csrf) {
      markCookieInvalid("GET 页面无 _csrf");
      notify("🧩 无法获取 CSRF Token", lines([
        "📍 " + pageUrl,
        "⚠️ 签到页未包含 _csrf，Cookie 可能已失效",
        savedLine,
        "👉 请重新登录论坛一次"
      ]), { openUrl: origin + "/" });
      console.log("sb-checkin: 未找到 _csrf，HTTP " + code);
      $done();
      return;
    }
    console.log("sb-checkin: 已获取 _csrf (" + csrf.length + " chars)");

    // GET 模式（仅测试用）
    if (method !== "POST") {
      var kw0 = String(arg.success_keyword || "").trim();
      var ok0 = kw0 ? html.indexOf(kw0) !== -1 : code >= 200 && code < 300;
      notify(ok0 ? "✅ 签到页可访问" : "❌ 签到页请求异常", lines([
        "🌐 HTTP " + code,
        "🔎 " + brief(html)
      ]));
      $done();
      return;
    }

    // ---------- 第 2 步：需要人机验证则先换取 cap-token ----------
    var hasCapWidget = /<cap-widget|data-cap-api-endpoint/i.test(html);
    var capEndpoint = hasCapWidget
      ? (findCapEndpoint(html, origin) || DEFAULT_CAP_ENDPOINT)
      : "";
    if (hasCapWidget) {
      console.log("sb-checkin: 检测到 Cap 人机验证，端点 " + capEndpoint);
    } else {
      console.log("sb-checkin: 页面未发现 Cap 验证组件，直接提交");
    }

    /**
     * 提交签到：先按需取 cap-token，再 POST。
     * attempt=1 首次；2 = 上一次 POST 网络超时后的重来。
     * 重来必须重新取 cap-token —— cap-token 同样是一次性的。
     */
    function submit(attempt) {
      var canRetry = attempt < POST_MAX_ATTEMPTS &&
        (Date.now() - SCRIPT_STARTED_AT) < POST_RETRY_BUDGET;
      var onRetry = canRetry ? function () { submit(attempt + 1); } : null;

      if (!hasCapWidget) {
        doCheckin(target, csrf, "", onRetry);
        return;
      }

      capFetchToken(capEndpoint, ua, origin, function (capErr, capToken) {
        if (capErr) {
          var isNetFail = /无响应|均不通|timeout|Timeout|挑战请求失败|兑换请求失败|验证超时/i.test(capErr);
          // 通知里只放「能立刻照做」的两步，完整说明进日志：
          // 通知正文超过 4~5 行会被 iOS 截断，长段落放进去等于白写
          var hintLog = isNetFail
            ? "\ncapjs.net 在当前出口不可达。把它加进你代理论坛用的那份分流规则里：" +
              "\nDOMAIN-SUFFIX,capjs.net" +
              "\n（RULE-SET 规则列表直接加这一行；[Rule] 段则在后面补策略组名）" +
              "\n也可以把插件里的「Cap验证出口」填成真实存在的策略组名（多个用逗号分隔）；" +
              "\n填之前请先在 Loon 里确认这个策略组真的存在 —— 名字不存在时 Loon 只会" +
              "提示 can not find policy 并回退到全局第一个节点，等于白填。"
            : "";
          notify(
            "🤖 人机验证失败",
            lines([
              "⚠️ 无法获取 cap-token：" + capErr,
              isNetFail ? "👉 分流规则加一行：DOMAIN-SUFFIX,capjs.net" : "",
              isNetFail ? "💡 或把「Cap验证出口」填成已存在的策略组名" : "",
              "🚫 本次未提交签到"
            ])
          );
          console.log("sb-checkin: cap 失败 -> " + capErr + hintLog);
          $done();
          return;
        }
        doCheckin(target, csrf, capToken, onRetry);
      });
    }

    submit(1);
    });
  }

  fetchCheckinPage(url, true);
}

try {
  main();
} catch (e) {
  console.log("sb-checkin: 顶层异常 " + (e && e.stack ? e.stack : e));
  notify("💥 执行异常", lines([
    "⚠️ " + friendlyError(e && e.message ? e.message : e),
    "👉 可稍后点定时脚本「sb论坛自动签到」的运行按钮再跑一次"
  ]));
  $done();
}
