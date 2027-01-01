/**
 * PANLIAN（pinglian.lol）Cookie 捕获脚本（Request Script）
 *
 * 触发时机：手机浏览器访问 pinglian.lol 的 /api/ 接口时（插件 request 规则匹配）。
 * 策略（与烧饼论坛插件一致，按需捕获）：
 *   · auto 模式（默认）：仅在「从未捕获过」或「签到脚本已标记失效」时才尝试捕获；
 *     已有可用 Cookie 时，浏览网站/重新登录都不会覆盖它。
 *   · always 模式：每次浏览都校验并更新（慎用）。
 *   · 写入前用候选 Cookie 访问一次 GET /api/tasks 校验登录态：
 *       接口返回 success=true 才保存；未登录（401）或校验失败一律丢弃，
 *       绝不把游客态 Cookie 覆盖进已存的好 Cookie。
 *   · 除 Cookie 外，一并保存网页请求带的 X-LP-Device 设备标识和 User-Agent，
 *     签到脚本原样复用，和浏览器里发出的请求保持一致。
 *
 * 存储键：
 *   pinglian_cookie          登录 Cookie
 *   pinglian_device          捕获时的 X-LP-Device 设备标识
 *   pinglian_ua              捕获时的 User-Agent
 *   pinglian_cookie_ts       捕获时间戳
 *   pinglian_cookie_tried    最近一次被校验的候选 Cookie 指纹（去重，不存明文）
 *   pinglian_cookie_tryts    最近一次校验时间
 *   pinglian_cookie_invalid  由签到脚本写入 "1" 表示现存 Cookie 已失效 → 允许重新捕获
 *
 * $argument（由插件传入）：
 *   capture_mode  auto / always
 */

var COOKIE_KEY = "pinglian_cookie";
var DEVICE_KEY = "pinglian_device";
var UA_KEY = "pinglian_ua";
var TS_KEY = "pinglian_cookie_ts";
var TRIED_KEY = "pinglian_cookie_tried";
var TRYTS_KEY = "pinglian_cookie_tryts";
var INVALID_KEY = "pinglian_cookie_invalid";

var SITE_HOST = "pinglian.lol";
var ORIGIN = "https://pinglian.lol";
var TASKS_API = ORIGIN + "/api/tasks";
var RETRY_WINDOW = 5 * 60 * 1000; // 同一个候选值最多每 5 分钟校验一次

var arg = typeof $argument === "object" && $argument !== null ? $argument : {};
var reqUrl = String($request.url || "");

// 请求头统一转小写键，兼容不同大小写写法
var H = {};
(function () {
  var raw = $request.headers || {};
  for (var k in raw) {
    H[String(k).toLowerCase()] = raw[k];
  }
})();

function headerValue(name) {
  var v = H[name] || "";
  if (v && typeof v === "object" && v.join) v = v.join(name === "cookie" ? "; " : " ");
  return String(v || "");
}

var cookie = headerValue("cookie");
var device = headerValue("x-lp-device");
var ua = headerValue("user-agent");

function finish() {
  $done({});
}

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
  $notification.post(NOTIFY_TITLE, subtitle, content || "");
}

/** 候选 Cookie 的轻量指纹：避免把明文 Cookie 二次落盘到 TRIED_KEY */
function cookieTagOf(c) {
  var s = String(c || "");
  var h = 5381;
  for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return "h:" + s.length + ":" + h.toString(16);
}

function friendlyError(e) {
  var s = String(e || "").trim();
  if (!s) return "未知错误";
  if (/timeout|timed out|超时/i.test(s)) return "连接超时";
  if (/offline|not connected|无网络|网络/i.test(s)) return "本机网络不通";
  if (/hostname|could not be found|dns|resolve|解析/i.test(s)) return "域名解析失败";
  if (/refused|reset|closed|interrupted/i.test(s)) return "连接被中断";
  if (/cancel/i.test(s)) return "请求被取消";
  return s.replace(/^Error:\s*/i, "");
}

/** 写入 Cookie 并清理状态（清掉「失效」标记 → 回到「不再覆盖」的按需状态） */
function commit() {
  var ok = $persistentStore.write(cookie, COOKIE_KEY);
  if (device) $persistentStore.write(device, DEVICE_KEY);
  if (ua) $persistentStore.write(ua, UA_KEY);
  $persistentStore.write(String(Date.now()), TS_KEY);
  $persistentStore.write("", TRIED_KEY);
  $persistentStore.write("", INVALID_KEY);
  if (ok) {
    console.log("pinglian-cookie: Cookie 已保存（长度 " + cookie.length + "）");
    notify("✅ Cookie 已捕获并通过登录校验", lines([
      "💤 自动签到将按计划执行"
    ]));
  } else {
    console.log("pinglian-cookie: Cookie 写入失败");
    notify("❌ Cookie 保存失败", lines([
      "👉 请重启 Loon 后重新访问网站"
    ]));
  }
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

function main() {
  var host = "";
  var hm = reqUrl.match(/^https?:\/\/([^\/:]+)/i);
  if (hm) host = hm[1].toLowerCase();

  // 只认本站精确域名，绝不把别站的 Cookie 当成本站的存下来
  if (host !== SITE_HOST) {
    return finish();
  }
  // 防止本脚本自己发起的校验请求被再次拦截（若 Loon 会拦截内部请求）
  if (headerValue("x-pinglian-internal") === "1") {
    return finish();
  }
  if (!cookie) {
    return finish();
  }

  var stored = $persistentStore.read(COOKIE_KEY);
  var storedDevice = $persistentStore.read(DEVICE_KEY) || "";
  if (stored === cookie && (!device || storedDevice === device)) {
    return finish(); // 与已存一致，无需处理
  }

  var invalid = String($persistentStore.read(INVALID_KEY) || "");
  var mode = String(arg.capture_mode || "auto").toLowerCase();
  var canCapture = !stored || invalid === "1" || mode === "always";
  if (!canCapture) {
    console.log("pinglian-cookie: 已存 Cookie 尚未失效，按需模式跳过覆盖（候选长度 " + cookie.length + "）");
    return finish();
  }

  var now = Date.now();
  var cookieTag = cookieTagOf(cookie);
  var tried = String($persistentStore.read(TRIED_KEY) || "");
  var tryts = parseInt($persistentStore.read(TRYTS_KEY) || "0", 10) || 0;
  var isFirstTry = tried !== cookieTag; // 是否首次见到这个候选值（用于决定要不要弹通知）
  if (!isFirstTry && now - tryts < RETRY_WINDOW) {
    console.log("pinglian-cookie: 该候选 Cookie 刚校验过，暂时跳过");
    return finish();
  }

  console.log("pinglian-cookie: 开始校验候选 Cookie（长度 " + cookie.length + "，模式 " + mode + "）");

  // 先记录候选指纹，避免同一候选值被反复校验（只存指纹，不二次存明文 Cookie）
  $persistentStore.write(cookieTag, TRIED_KEY);
  $persistentStore.write(String(now), TRYTS_KEY);

  var headers = {
    "Cookie": cookie,
    "User-Agent": ua || "",
    "Accept": "application/json",
    "Referer": ORIGIN + "/tasks",
    "X-Pinglian-Internal": "1"
  };
  if (device) headers["X-LP-Device"] = device;

  $httpClient.get(
    {
      url: TASKS_API,
      headers: headers,
      "auto-cookie": false,
      insecure: false,
      timeout: 8000
    },
    function (err, resp, data) {
      if (err) {
        // 无法确认登录态时不写入，避免把游客 Cookie 覆盖进已存的好 Cookie
        console.log("pinglian-cookie: 校验请求失败（" + err + "），本轮不保存，保留原有 Cookie");
        if (isFirstTry) {
          notify("⚠️ 暂未保存 Cookie（校验失败）", lines([
            "⚠️ " + friendlyError(err),
            "🔐 已保留原有 Cookie",
            "👉 下次浏览网站时会自动再试"
          ]));
        }
        return finish();
      }

      var code = resp && resp.status ? Number(resp.status) : 0;
      var json = null;
      try { json = JSON.parse(String(data || "")); } catch (e) { json = null; }

      if (code === 200 && json && json.success === true) {
        cookie = mergeSetCookie(cookie, resp);
        commit();
        return finish();
      }

      console.log(
        "pinglian-cookie: 候选 Cookie 未通过校验（HTTP " + code +
          "，success=" + (json ? String(json.success) : "无JSON") + "），已丢弃，保留原有 Cookie"
      );
      if (isFirstTry) {
        notify("⚠️ 未保存 Cookie（疑似未登录）", lines([
          "💬 当前浏览会话看起来还是游客态",
          "🔐 已保留原有 Cookie",
          "👉 若确实已登录，请下拉刷新一次页面"
        ]));
      }
      return finish();
    }
  );
}

main();
