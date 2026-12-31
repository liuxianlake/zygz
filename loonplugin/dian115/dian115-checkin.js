/**
 * 癫影（m.dian115.com）每日签到脚本（Cron Script）
 *
 * 签到有积分，两种模式：lucky 运气签到（49% 拿 3~10 倍、10% 拿 1 倍、
 * 20% 空签、21% 倒扣 1 倍）/ normal 普通签到（稳拿当日积分），由插件参数选择。
 * 网站每个请求都要带浏览器验证凭证与数字签名（portal-browser-request/v2），
 * 本脚本纯 JS 复刻：临时生成 P-256 密钥对 → 换 session → ECDSA 签名发请求。
 * 存储键：dian115_cookie / dian115_ua / dian115_cookie_invalid
 * $argument：signin_mode / notify / notify_when_signed
 */
/* ── 纯 JS SHA-256 / HMAC / ECDSA P-256（Loon 脚本环境无 WebCrypto） ──
 * 用途：复刻癫影网页端的浏览器验证签名（portal-browser-request/v2）。
 * 密钥对每次运行临时生成、不落盘；签名 k 用 RFC 6979 确定性生成。
 */
var B0 = BigInt(0), B1 = BigInt(1), B2 = BigInt(2), B3 = BigInt(3);
var EC_P = BigInt("115792089210356248762697446949407573530086143415290314195533631308867097853951");
var EC_A = EC_P - B3;
var EC_B = BigInt("41058363725152142129326129780047268409114441015993725554835256314039467401291");
var EC_GX = BigInt("48439561293906451759052585252797914202762949526041747995844080717082404635286");
var EC_GY = BigInt("36134250956749795798585127919587881956611106672985015071877198253568414405109");
var EC_N = BigInt("115792089210356248762697446949407573529996955224135760342422259061068512044369");

function mod(a, m) { var r = a % m; return r < B0 ? r + m : r; }
function powmod(a, e, m) {
  var r = B1; a = mod(a, m);
  while (e > B0) { if (e & B1) r = (r * a) % m; a = (a * a) % m; e = e >> B1; }
  return r;
}
function modInv(a, m) { return powmod(a, m - B2, m); }

/* Jacobian 坐标点运算，避免每步求逆 */
function jacDouble(P) {
  if (!P || P[1] === B0) return null;
  var x = P[0], y = P[1], z = P[2];
  var yy = (y * y) % EC_P, yyyy = (yy * yy) % EC_P, zz = (z * z) % EC_P;
  var S = (BigInt(4) * x % EC_P) * yy % EC_P;
  var M = (BigInt(3) * ((x - zz + EC_P) % EC_P) % EC_P) * ((x + zz) % EC_P) % EC_P; // a=-3 优化
  var x3 = mod(M * M - B2 * S, EC_P);
  var y3 = mod(M * mod(S - x3, EC_P) - BigInt(8) * yyyy, EC_P);
  var z3 = (B2 * y % EC_P) * z % EC_P;
  return [x3, y3, z3];
}
function jacAdd(P, Q) {
  if (!P) return Q;
  if (!Q) return P;
  var x1 = P[0], y1 = P[1], z1 = P[2], x2 = Q[0], y2 = Q[1], z2 = Q[2];
  var z1z1 = (z1 * z1) % EC_P, z2z2 = (z2 * z2) % EC_P;
  var u1 = x1 * z2z2 % EC_P, u2 = x2 * z1z1 % EC_P;
  var s1 = y1 * z2 % EC_P * z2z2 % EC_P, s2 = y2 * z1 % EC_P * z1z1 % EC_P;
  if (u1 === u2) {
    if (s1 !== s2) return null;
    return jacDouble(P);
  }
  var h = mod(u2 - u1, EC_P), r = mod(s2 - s1, EC_P);
  var hh = h * h % EC_P, hhh = h * hh % EC_P;
  var x3 = mod(r * r - hhh - B2 * u1 % EC_P * hh, EC_P);
  var y3 = mod(r * mod(u1 * hh % EC_P - x3, EC_P) - s1 * hhh, EC_P);
  var z3 = h * z1 % EC_P * z2 % EC_P;
  return [x3, y3, z3];
}
function scalarMult(k, affine) {
  var R = null, Q = [affine[0], affine[1], B1];
  while (k > B0) {
    if (k & B1) R = jacAdd(R, Q);
    Q = jacDouble(Q);
    k = k >> B1;
  }
  if (!R) return null;
  var zi = modInv(R[2], EC_P), zi2 = zi * zi % EC_P;
  return [R[0] * zi2 % EC_P, R[1] * zi2 % EC_P * zi % EC_P];
}

var SHA_K = [
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
];
function sha256Bytes(msg) {
  var H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  var bytes = msg.slice();
  var bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  bytes.push(0,0,0,0,(bitLen >>> 24) & 255,(bitLen >>> 16) & 255,(bitLen >>> 8) & 255,bitLen & 255);
  var w = new Array(64);
  function rotr(x, n) { return ((x >>> n) | (x << (32 - n))) >>> 0; }
  for (var off = 0; off < bytes.length; off += 64) {
    var i, t;
    for (i = 0; i < 16; i++) {
      w[i] = ((bytes[off+i*4] << 24) | (bytes[off+i*4+1] << 16) | (bytes[off+i*4+2] << 8) | bytes[off+i*4+3]) >>> 0;
    }
    for (i = 16; i < 64; i++) {
      var s0 = (rotr(w[i-15],7) ^ rotr(w[i-15],18) ^ (w[i-15] >>> 3)) >>> 0;
      var s1 = (rotr(w[i-2],17) ^ rotr(w[i-2],19) ^ (w[i-2] >>> 10)) >>> 0;
      w[i] = (w[i-16] + s0 + w[i-7] + s1) >>> 0;
    }
    var a=H[0],b=H[1],c=H[2],d=H[3],e=H[4],f=H[5],g=H[6],h=H[7];
    for (t = 0; t < 64; t++) {
      var S1 = (rotr(e,6) ^ rotr(e,11) ^ rotr(e,25)) >>> 0;
      var ch = ((e & f) ^ (~e & g)) >>> 0;
      var t1 = (h + S1 + ch + SHA_K[t] + w[t]) >>> 0;
      var S0 = (rotr(a,2) ^ rotr(a,13) ^ rotr(a,22)) >>> 0;
      var maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      var t2 = (S0 + maj) >>> 0;
      h=g; g=f; f=e; e=(d+t1)>>>0; d=c; c=b; b=a; a=(t1+t2)>>>0;
    }
    H = [(H[0]+a)>>>0,(H[1]+b)>>>0,(H[2]+c)>>>0,(H[3]+d)>>>0,(H[4]+e)>>>0,(H[5]+f)>>>0,(H[6]+g)>>>0,(H[7]+h)>>>0];
  }
  var out = [];
  for (var j = 0; j < 8; j++) out.push((H[j]>>>24)&255,(H[j]>>>16)&255,(H[j]>>>8)&255,H[j]&255);
  return out;
}
function hmacSha256(key, msg) {
  if (key.length > 64) key = sha256Bytes(key);
  var k = key.slice();
  while (k.length < 64) k.push(0);
  var ipad = [], opad = [], i;
  for (i = 0; i < 64; i++) { ipad.push(k[i] ^ 0x36); opad.push(k[i] ^ 0x5c); }
  return sha256Bytes(opad.concat(sha256Bytes(ipad.concat(msg))));
}
function utf8Bytes(str) {
  var out = [];
  for (var i = 0; i < str.length; i++) {
    var c = str.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}
function bytesToBigInt(bytes) {
  var v = B0;
  for (var i = 0; i < bytes.length; i++) v = (v << BigInt(8)) + BigInt(bytes[i]);
  return v;
}
function bigIntToBytes(v, len) {
  var out = new Array(len);
  for (var i = len - 1; i >= 0; i--) { out[i] = Number(v & BigInt(255)); v = v >> BigInt(8); }
  return out;
}
var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
function b64url(bytes) {
  var out = "";
  for (var i = 0; i < bytes.length; i += 3) {
    var a = bytes[i], b = i + 1 < bytes.length ? bytes[i+1] : 0, c = i + 2 < bytes.length ? bytes[i+2] : 0;
    out += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)];
    if (i + 1 < bytes.length) out += B64[((b & 15) << 2) | (c >> 6)];
    if (i + 2 < bytes.length) out += B64[c & 63];
  }
  return out;
}
/* 临时随机数：Math.random + 时间混合后哈希（密钥对每次运行临时生成，不作长期身份） */
var randCounter = 0;
function randomBytes(n) {
  var seed = "";
  for (var i = 0; i < 16; i++) seed += Math.random().toString(36) + "|" + Date.now() + "|" + (randCounter++) + ";";
  var out = [];
  while (out.length < n) {
    out = out.concat(sha256Bytes(utf8Bytes(seed + "#" + out.length)));
    seed += Math.random().toString(36);
  }
  return out.slice(0, n);
}
function ecGenerateKeyPair() {
  var d;
  do { d = bytesToBigInt(randomBytes(32)); } while (d === B0 || d >= EC_N);
  var Q = scalarMult(d, [EC_GX, EC_GY]);
  return {
    priv: d,
    publicJwk: { kty: "EC", crv: "P-256", x: b64url(bigIntToBytes(Q[0], 32)), y: b64url(bigIntToBytes(Q[1], 32)) }
  };
}
/* ECDSA P-256 + SHA-256，RFC 6979 确定性 k，输出 raw r||s */
function ecSign(priv, message) {
  var hash = sha256Bytes(utf8Bytes(message));
  var z = bytesToBigInt(hash);
  var bx = bigIntToBytes(priv, 32).concat(bigIntToBytes(mod(z, EC_N), 32));
  var V = [], K = [], i;
  for (i = 0; i < 32; i++) { V.push(1); K.push(0); }
  K = hmacSha256(K, V.concat([0]).concat(bx));
  V = hmacSha256(K, V);
  K = hmacSha256(K, V.concat([1]).concat(bx));
  V = hmacSha256(K, V);
  while (true) {
    V = hmacSha256(K, V);
    var k = bytesToBigInt(V);
    if (k >= B1 && k < EC_N) {
      var R = scalarMult(k, [EC_GX, EC_GY]);
      var r = mod(R[0], EC_N);
      if (r !== B0) {
        var s = modInv(k, EC_N) * mod(z + r * priv, EC_N) % EC_N;
        if (s !== B0) return bigIntToBytes(r, 32).concat(bigIntToBytes(s, 32));
      }
    }
    K = hmacSha256(K, V.concat([0]));
    V = hmacSha256(K, V);
  }
}

/* ── 癫影浏览器验证会话 ── */
var SITE_ORIGIN = "https://m.dian115.com";
var API_BASE = SITE_ORIGIN + "/api/portal";

function portalHeaders(cookie, ua) {
  var h = {
    "Content-Type": "application/json",
    "X-Requested-With": "XMLHttpRequest",
    "Accept": "application/json",
    "Referer": SITE_ORIGIN + "/me/signin",
    "User-Agent": ua || "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    "X-Dian115-Internal": "1"
  };
  if (cookie) h["Cookie"] = cookie;
  return h;
}
function httpJson(method, url, headers, bodyObj, cb) {
  var opts = { url: url, headers: headers, "auto-cookie": false, insecure: false, timeout: 15000 };
  if (bodyObj !== undefined && bodyObj !== null) opts.body = JSON.stringify(bodyObj);
  var fn = method === "POST" ? $httpClient.post : $httpClient.get;
  fn(opts, function (err, resp, data) {
    if (err) return cb(String(err), 0, null);
    var code = resp && resp.status ? Number(resp.status) : 0;
    var json = null;
    try { json = JSON.parse(String(data || "")); } catch (e) { json = null; }
    cb("", code, json);
  });
}
/**
 * 建立浏览器验证会话：challenge 取 proof → 临时密钥对 → browser-session 换 session_id。
 * cb(errText, session|null)；session.enabled=false 表示站点未开启验证，可直接发请求。
 */
function portalSession(cookie, ua, cb) {
  httpJson("GET", API_BASE + "/auth/browser-challenge", portalHeaders(cookie, ua), null, function (err, code, json) {
    if (err) return cb("challenge 网络失败：" + err, null);
    if (!json) return cb("challenge 返回异常（HTTP " + code + "）", null);
    if (json.enabled === false) return cb("", { enabled: false });
    if (!json.proof) return cb("challenge 未返回 proof（HTTP " + code + "）", null);
    var proof = String(json.proof);
    var kp = ecGenerateKeyPair();
    var headers = portalHeaders(cookie, ua);
    headers["X-Portal-Browser-Proof"] = proof;
    httpJson("POST", API_BASE + "/auth/browser-session", headers,
      { public_jwk: kp.publicJwk, signature_version: 2 },
      function (err2, code2, json2) {
        if (err2) return cb("browser-session 网络失败：" + err2, null);
        if (!json2) return cb("browser-session 返回异常（HTTP " + code2 + "）", null);
        if (json2.enabled === false) return cb("", { enabled: false });
        if (!json2.session_id) {
          return cb("browser-session 未返回 session_id（HTTP " + code2 +
            (json2.code ? "，" + json2.code : "") + "）", null);
        }
        var offset = json2.server_time_ms ? Number(json2.server_time_ms) - Date.now() : 0;
        cb("", {
          enabled: true, proof: proof, sessionId: String(json2.session_id),
          offset: offset, priv: kp.priv
        });
      });
  });
}
/** 带浏览器验证签名的请求；path 为 /api/portal/... 全路径（可带查询串） */
function portalRequest(session, cookie, ua, method, path, bodyObj, cb) {
  var headers = portalHeaders(cookie, ua);
  if (session && session.enabled) {
    var ts = String(Math.round(Date.now() + session.offset));
    var nonce = b64url(randomBytes(24));
    var msg = "portal-browser-request/v2\n" + session.sessionId + "\n" + method + "\n" + path + "\n" + ts + "\n" + nonce;
    var sig = b64url(ecSign(session.priv, msg));
    headers["X-Portal-Browser-Proof"] = session.proof;
    headers["X-Portal-Browser-TS"] = ts;
    headers["X-Portal-Browser-Nonce"] = nonce;
    headers["X-Portal-Browser-Sig"] = sig;
    headers["X-Portal-Browser-Session"] = session.sessionId;
    headers["X-Portal-Browser-Version"] = "2";
  }
  httpJson(method, SITE_ORIGIN + path, headers, bodyObj, cb);
}
function isProofError(json) {
  return json && (json.code === "browser_proof_required" || json.code === "browser_proof_invalid");
}
function isAuthError(code, json) {
  return code === 401 || (json && (json.code === "invalid_token" || json.code === "token_revoked" || json.code === "no_token"));
}

/* ── 每日签到（Cron Script） ──
 * 流程：浏览器验证会话 → GET /me 读积分 → POST /signin {mode} → GET /me 复核积分。
 * mode 由插件参数决定：lucky 运气签到（默认）/ normal 普通签到。
 * 浏览器验证失败时自动重建会话重试一次（与网页端行为一致）；
 * 网络失败延迟重试；already_signed 视为今日已签到。
 */
var COOKIE_KEY = "dian115_cookie";
var UA_KEY = "dian115_ua";
var INVALID_KEY = "dian115_cookie_invalid";
var NOTIFY_TITLE = "癫影签到";
var RETRY_DELAYS = [2000, 4000];
var LUCKY_TIER = { jackpot: "大奖", normal: "平手", blank: "空签", penalty: "倒霉" };

var arg = typeof $argument === "object" && $argument !== null ? $argument : {};
var MODE = String(arg.signin_mode || "lucky").toLowerCase() === "normal" ? "normal" : "lucky";
var NOTIFY = arg.notify === undefined ? true : !!arg.notify && String(arg.notify) !== "false";
var NOTIFY_WHEN_SIGNED = !!arg.notify_when_signed && String(arg.notify_when_signed) !== "false";

var cookie = $persistentStore.read(COOKIE_KEY) || "";
var ua = $persistentStore.read(UA_KEY) || "";

function finish() { $done({}); }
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
  return s.replace(/^Error:\s*/i, "");
}
function modeLabel() { return MODE === "lucky" ? "运气签到" : "普通签到"; }

function failNeedLogin(detail) {
  $persistentStore.write("1", INVALID_KEY);
  console.log("dian115-checkin: 登录已失效（" + detail + "），已标记待重新捕获");
  notify("🔑 Cookie 已失效", lines([
    "👉 请在手机浏览器打开 m.dian115.com 重新登录一次",
    "💤 登录后 Cookie 会自动更新，之后恢复自动签到"
  ]));
  finish();
}
function failProof(detail) {
  console.log("dian115-checkin: 浏览器验证未通过（" + detail + "），今日签到未消耗");
  notify("⚠️ 签到失败（浏览器验证未通过）", lines([
    "⚠️ 网站拒绝了脚本的浏览器验证签名，今日签到还没用掉",
    "👉 请先手动签到，并把这条脚本的日志发给 Muse 看"
  ]));
  finish();
}
function failNetwork(stage, errText) {
  console.log("dian115-checkin: " + stage + "网络失败（" + errText + "）");
  notify("⚠️ 签到失败（网络问题）", lines([
    "⚠️ " + friendlyError(errText),
    "👉 可稍后点定时脚本的运行按钮补签"
  ]));
  finish();
}

/* 带会话重建与网络重试的请求封装：cb(errText, httpCode, json) */
function requestWithRetry(sessionRef, method, path, bodyObj, attempt, proofRetried, cb) {
  portalRequest(sessionRef.session, cookie, ua, method, path, bodyObj, function (err, code, json) {
    if (err) {
      if (attempt < RETRY_DELAYS.length) {
        var delay = RETRY_DELAYS[attempt];
        console.log("dian115-checkin: " + method + " " + path + " 失败（" + friendlyError(err) +
          "），" + delay / 1000 + "s 后重试");
        setTimeout(function () {
          requestWithRetry(sessionRef, method, path, bodyObj, attempt + 1, proofRetried, cb);
        }, delay);
        return;
      }
      return cb(err, 0, null);
    }
    if (isProofError(json) && !proofRetried) {
      console.log("dian115-checkin: 浏览器验证被拒（" + json.code + "），重建会话后重试一次");
      portalSession(cookie, ua, function (err2, session2) {
        if (err2) return cb("", code, json);
        sessionRef.session = session2;
        requestWithRetry(sessionRef, method, path, bodyObj, attempt, true, cb);
      });
      return;
    }
    cb("", code, json);
  });
}

function main() {
  if (!cookie) {
    console.log("dian115-checkin: 尚无已捕获的 Cookie");
    notify("🔑 还没有 Cookie", lines([
      "👉 请先在手机浏览器打开 m.dian115.com 并登录一次",
      "💤 捕获成功后会自动签到"
    ]));
    return finish();
  }
  console.log("dian115-checkin: 脚本已执行，Cookie 已存储（" + cookie.length + " 字符），模式 " + MODE);

  portalSession(cookie, ua, function (err, session) {
    if (err) {
      if (/网络失败/.test(err)) return failNetwork("浏览器验证", err);
      return failProof(err);
    }
    var ref = { session: session };
    requestWithRetry(ref, "GET", "/api/portal/me", null, 0, false, function (err1, code1, json1) {
      if (err1) return failNetwork("读积分", err1);
      if (isAuthError(code1, json1)) return failNeedLogin("HTTP " + code1);
      if (isProofError(json1)) return failProof(json1.code);
      var pointsBefore = json1 && json1.user ? json1.user.points : null;
      console.log("dian115-checkin: 签到前积分 " + (pointsBefore === null || pointsBefore === undefined ? "未知" : pointsBefore));

      requestWithRetry(ref, "POST", "/api/portal/signin", { mode: MODE }, 0, false, function (err2, code2, json2) {
        if (err2) return failNetwork("签到提交", err2);
        if (isAuthError(code2, json2)) return failNeedLogin("签到提交 HTTP " + code2);
        if (isProofError(json2)) return failProof(json2.code);

        if (json2 && json2.code === "already_signed") {
          console.log("dian115-checkin: 今日已签到（already_signed）");
          if (NOTIFY_WHEN_SIGNED) {
            notify("✅ 今日已签到", lines([
              pointsBefore !== null && pointsBefore !== undefined ? "🪙 当前积分：" + pointsBefore : ""
            ]));
          }
          return finish();
        }
        if (!json2 || typeof json2.award !== "number") {
          var msg = json2 && json2.msg ? String(json2.msg) : "";
          console.log("dian115-checkin: 签到返回异常（HTTP " + code2 +
            (json2 && json2.code ? "，" + json2.code : "") + (msg ? "，" + msg : "") + "）");
          notify("⚠️ 签到失败", lines([
            msg ? "💬 网站提示：" + msg : "⚠️ 接口返回 HTTP " + code2,
            "👉 可打开网站手动签到，或点定时脚本的运行按钮重试"
          ]));
          return finish();
        }

        var award = json2.award;
        var tier = json2.lucky_tier ? (LUCKY_TIER[json2.lucky_tier] || json2.lucky_tier) : "";
        console.log("dian115-checkin: signin-result success | " + modeLabel() +
          (tier ? "·" + tier : "") + "，award=" + award);

        requestWithRetry(ref, "GET", "/api/portal/me", null, 0, false, function (err3, code3, json3) {
          var pointsAfter = !err3 && json3 && json3.user ? json3.user.points : null;
          var subtitle, emoji;
          if (award > 0) { emoji = "✅"; subtitle = "签到成功（+" + award + " 积分）"; }
          else if (award === 0) { emoji = "🍀"; subtitle = "签到完成，本次空签"; }
          else { emoji = "😅"; subtitle = "签到完成，倒霉签 " + award + " 积分"; }
          notify(emoji + " " + subtitle, lines([
            "🎲 模式：" + modeLabel() + (tier ? " · " + tier : ""),
            pointsAfter !== null && pointsAfter !== undefined
              ? "🪙 当前积分：" + pointsAfter
              : (pointsBefore !== null && pointsBefore !== undefined ? "🪙 签到前积分：" + pointsBefore : "")
          ]));
          finish();
        });
      });
    });
  });
}

main();
