/**
 * PANLIAN（pinglian.lol）每日签到脚本（Cron Script）
 *
 * 流程：
 *   1. 读已捕获的 Cookie（pinglian-cookie.js 在浏览网站时按需捕获并校验）；
 *   2. GET /api/tasks 查状态：未登录 → 标记 Cookie 失效并通知重新登录捕获；
 *      今日已签到 → 按参数决定是否通知，直接结束；
 *   3. POST /api/tasks/checkin（空 JSON 体，和网页点「立即签到」发的一样）；
 *   4. 再 GET /api/tasks 复核 checkin.done，确认后通知签到奖励与今日额度，
 *      不靠接口返回的提示文字判断成败。
 *
 * 说明：
 *   · 该站签到无人机验证、没有连续奖励与积分，签到奖励为当天解锁配额 +20 次。
 *   · 「添加链接 +10」任务需要真的添加网盘链接，本脚本不做。
 *   · 请求显式 insecure: false（严格校验证书）；Cookie 只发往 pinglian.lol 本站。
 *   · 网络类失败（TLS 握手/DNS/连接被拒等请求未发出，或超时）延迟 2s/4s 重试；
 *     签到 POST 即使重复发送，服务端也只会回「今日已签到」，不会重复发奖。
 *
 * $argument（由插件传入）：
 *   notify             是否推送签到结果通知（switch）
 *   notify_when_signed 今日已签到时是否也通知（switch，默认关）
 */

var COOKIE_KEY = "pinglian_cookie";
var DEVICE_KEY = "pinglian_device";
var UA_KEY = "pinglian_ua";
var INVALID_KEY = "pinglian_cookie_invalid";

var ORIGIN = "https://pinglian.lol";
var TASKS_API = ORIGIN + "/api/tasks";
var CHECKIN_API = ORIGIN + "/api/tasks/checkin";
var RETRY_DELAYS = [2000, 4000];

var arg = typeof $argument === "object" && $argument !== null ? $argument : {};
var NOTIFY = arg.notify === undefined ? true : !!arg.notify && String(arg.notify) !== "false";
var NOTIFY_WHEN_SIGNED = !!arg.notify_when_signed && String(arg.notify_when_signed) !== "false";

var cookie = $persistentStore.read(COOKIE_KEY) || "";
var device = $persistentStore.read(DEVICE_KEY) || "";
var ua = $persistentStore.read(UA_KEY) || "";

var NOTIFY_TITLE = "PANLIAN签到";

function lines(arr) {
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    var s = String(arr[i] == null ? "" : arr[i]).trim();
    if (s) out.push(s);
  }
  return out.join("\n");
}

function notify(subtitle, content) {
  if (!NOTIFY) return;
  $notification.post(NOTIFY_TITLE, subtitle, content || "");
}

function friendlyError(e) {
  var s = String(e || "").trim();
  if (!s) return "未知错误";
  if (/timeout|timed out|超时/i.test(s)) return "连接超时";
  if (/offline|not connected|无网络|网络/i.test(s)) return "本机网络不通";
  if (/hostname|could not be found|dns|resolve|解析/i.test(s)) return "域名解析失败";
  if (/certificate|ssl|tls/i.test(s)) return "TLS 握手失败";
  if (/refused|reset|closed|interrupted/i.test(s)) return "连接被中断";
  if (/cancel/i.test(s)) return "请求被取消";
  return s.replace(/^Error:\s*/i, "");
}

function baseHeaders() {
  var h = {
    "Cookie": cookie,
    "User-Agent": ua || "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    "Accept": "application/json",
    "Referer": ORIGIN + "/tasks",
    "X-Pinglian-Internal": "1"
  };
  if (device) h["X-LP-Device"] = device;
  return h;
}

/**
 * 发一个请求并解析 JSON 信封 {success, data, message}。
 * 网络错误按 RETRY_DELAYS 重试；拿到 HTTP 响应（含 401）不重试，交给上层判断。
 * cb(errText, httpCode, json)
 */
function requestJson(method, url, bodyObj, attempt, cb) {
  var headers = baseHeaders();
  var opts = {
    url: url,
    headers: headers,
    "auto-cookie": false,
    insecure: false,
    timeout: 15000
  };
  if (method === "POST") {
    headers["Content-Type"] = "application/json";
    headers["Origin"] = ORIGIN;
    opts.body = JSON.stringify(bodyObj || {});
  }
  var fn = method === "POST" ? $httpClient.post : $httpClient.get;
  fn(opts, function (err, resp, data) {
    if (err) {
      if (attempt < RETRY_DELAYS.length) {
        var delay = RETRY_DELAYS[attempt];
        console.log("pinglian-checkin: " + method + " " + url + " 失败（" + friendlyError(err) +
          "），" + delay / 1000 + "s 后重试（第 " + (attempt + 2) + " 次）");
        setTimeout(function () { requestJson(method, url, bodyObj, attempt + 1, cb); }, delay);
        return;
      }
      return cb(String(err), 0, null);
    }
    var code = resp && resp.status ? Number(resp.status) : 0;
    // 网站若轮换会话 Cookie，立刻合并保存，后续请求与下次运行都用新值
    var merged = mergeSetCookie(cookie, resp);
    if (merged !== cookie) {
      cookie = merged;
      $persistentStore.write(cookie, COOKIE_KEY);
      console.log("pinglian-checkin: 已保存网站轮换后的 Cookie（长度 " + cookie.length + "）");
    }
    var json = null;
    try { json = JSON.parse(String(data || "")); } catch (e) { json = null; }
    cb("", code, json);
  });
}


/**
 * 把响应 Set-Cookie 合并进现有 Cookie 串（网站可能轮换会话 Cookie，
 * 浏览器会拿到新值，脚本若一直用旧值会被判失效）。只处理 name=value，
 * 忽略 Path/Expires 等属性；空值视为删除该项。返回合并后的 Cookie 串。
 */
function mergeSetCookie(current, resp) {
  var raw = null;
  var headers = (resp && resp.headers) || {};
  for (var k in headers) {
    if (String(k).toLowerCase() === "set-cookie") { raw = headers[k]; break; }
  }
  if (!raw) return current;
  var items = [];
  if (Object.prototype.toString.call(raw) === "[object Array]") items = raw;
  else items = [String(raw)];
  var jar = {};
  var order = [];
  String(current || "").split(";").forEach(function (part) {
    var i = part.indexOf("=");
    if (i <= 0) return;
    var name = part.slice(0, i).trim();
    if (!name) return;
    if (!(name in jar)) order.push(name);
    jar[name] = part.slice(i + 1).trim();
  });
  var ATTRS = { path:1, domain:1, expires:1, "max-age":1, samesite:1, secure:1, httponly:1, partitioned:1 };
  var changed = false;
  items.forEach(function (item) {
    var re = /(?:^|,)\s*([^=;,\s]+)=([^;]*)/g, m;
    var first = true;
    while ((m = re.exec(String(item))) !== null) {
      var name = m[1].trim();
      if (!first && ATTRS[name.toLowerCase()]) continue;
      first = false;
      if (ATTRS[name.toLowerCase()]) continue;
      var value = m[2].trim();
      if (value === "") {
        if (name in jar) { delete jar[name]; changed = true; }
      } else if (jar[name] !== value) {
        if (!(name in jar)) order.push(name);
        jar[name] = value;
        changed = true;
      }
    }
  });
  if (!changed) return current;
  var out = [];
  order.forEach(function (name) {
    if (name in jar) out.push(name + "=" + jar[name]);
  });
  return out.join("; ");
}

function quotaLine(data) {
  var q = data && data.quota;
  if (!q) return "";
  if (q.unlimited) return "🎟️ 今日解锁查看不限次数";
  if (q.limit === undefined || q.remaining === undefined) return "";
  return "🎟️ 今日额度：已解锁 " + (q.used || 0) + "/" + q.limit + " 次，剩余 " + q.remaining + " 次";
}

function totalLine(data) {
  var c = data && data.checkin;
  if (!c || c.total_days === undefined) return "";
  return "📅 累计签到 " + c.total_days + " 天";
}

function finish() {
  $done({});
}

function failNeedLogin(detail) {
  // 标记失效，下次浏览网站时捕获脚本才会重新捕获
  $persistentStore.write("1", INVALID_KEY);
  console.log("pinglian-checkin: 登录已失效（" + detail + "），已标记待重新捕获");
  notify("🔑 Cookie 已失效", lines([
    "👉 请在手机浏览器打开 pinglian.lol 重新登录一次",
    "💤 登录后 Cookie 会自动更新，之后恢复自动签到"
  ]));
  finish();
}

function failNetwork(stage, errText) {
  console.log("pinglian-checkin: " + stage + "网络失败（" + errText + "），本轮结束");
  notify("⚠️ 签到失败（网络问题）", lines([
    "⚠️ " + friendlyError(errText),
    "👉 可稍后点定时脚本的运行按钮补签"
  ]));
  finish();
}

function main() {
  if (!cookie) {
    console.log("pinglian-checkin: 尚无已捕获的 Cookie");
    notify("🔑 还没有 Cookie", lines([
      "👉 请先在手机浏览器打开 pinglian.lol 并登录一次",
      "💤 捕获成功后会自动签到"
    ]));
    return finish();
  }
  console.log("pinglian-checkin: 脚本已执行，Cookie 已存储（" + cookie.length + " 字符）");

  requestJson("GET", TASKS_API, null, 0, function (err, code, json) {
    if (err) return failNetwork("查状态", err);
    if (code === 401 || (json && json.success === false && /登录/.test(String(json.message || "")))) {
      return failNeedLogin("HTTP " + code);
    }
    if (!json || json.success !== true || !json.data) {
      console.log("pinglian-checkin: 查状态返回异常（HTTP " + code + "）");
      notify("⚠️ 签到失败（状态异常）", lines([
        "⚠️ 接口返回 HTTP " + code,
        "👉 可稍后点定时脚本的运行按钮重试"
      ]));
      return finish();
    }

    var data = json.data;
    var checkin = data.checkin || {};
    if (checkin.disabled) {
      console.log("pinglian-checkin: 当前账号不可参与签到（disabled）");
      notify("⚠️ 当前账号不可参与签到", lines([
        "💬 接口显示仅注册用户可参与"
      ]));
      return finish();
    }
    if (checkin.done) {
      console.log("pinglian-checkin: 今日已签到，累计 " + (checkin.total_days || "?") + " 天");
      if (NOTIFY_WHEN_SIGNED) {
        notify("✅ 今日已签到", lines([totalLine(data), quotaLine(data)]));
      }
      return finish();
    }

    console.log("pinglian-checkin: 今日未签到，开始签到");
    requestJson("POST", CHECKIN_API, {}, 0, function (err2, code2, json2) {
      if (err2) return failNetwork("签到提交", err2);
      if (code2 === 401 || (json2 && json2.success === false && /登录/.test(String(json2.message || "")))) {
        return failNeedLogin("签到提交 HTTP " + code2);
      }
      var msg = json2 && json2.data && json2.data.message
        ? String(json2.data.message)
        : (json2 && json2.message ? String(json2.message) : "");
      console.log("pinglian-checkin: 签到提交返回 HTTP " + code2 +
        "，success=" + (json2 ? String(json2.success) : "无JSON") + (msg ? "，message=" + msg : ""));

      // 复核状态，以 checkin.done 为准
      requestJson("GET", TASKS_API, null, 0, function (err3, code3, json3) {
        if (!err3 && json3 && json3.success === true && json3.data) {
          var d3 = json3.data;
          var c3 = d3.checkin || {};
          if (c3.done) {
            var bonus = c3.bonus || checkin.bonus || 20;
            console.log("pinglian-checkin: signin-result success | 签到成功，奖励 +" + bonus +
              "，累计 " + (c3.total_days || "?") + " 天");
            notify("✅ 签到成功（+" + bonus + " 次解锁配额）", lines([
              totalLine(d3),
              quotaLine(d3)
            ]));
            return finish();
          }
        }
        // 复核没确认到已签到：把接口原话报出来，不假装成功
        console.log("pinglian-checkin: 复核未确认签到（HTTP " + code3 + "）");
        notify("⚠️ 签到结果未确认", lines([
          msg ? "💬 接口提示：" + msg : "⚠️ 接口返回 HTTP " + code2,
          "👉 可打开网站任务页确认，或点定时脚本的运行按钮重试"
        ]));
        finish();
      });
    });
  });
}

main();
