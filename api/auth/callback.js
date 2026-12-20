import { seal, verifyState } from "../../lib/seal.js";
import { LOCAL_CB, REDIRECT, tokenRequest, userInfo } from "../../lib/tiktok.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(res, status, title, body) {
  res.status(status).setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} — Slotcast</title><link rel="icon" href="/icon.png"><link rel="stylesheet" href="/style.css"></head>
<body><main><div class="logo"><a href="/"><img src="/icon.png" alt=""></a>Slotcast</div>${body}
<footer><a href="/terms">Terms of Service</a> · <a href="/privacy">Privacy Policy</a></footer></main></body></html>`);
}

export default async function handler(req, res) {
  const { code, state, error, error_description } = req.query;
  if (error) return page(res, 400, "Not connected", `<h1>Not connected</h1><p>${esc(error_description || error)}</p><p><a href="/">Back</a></p>`);
  const st = verifyState(state);
  const cookie = /(?:^|;\s*)sc_state=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
  if (!st || st.n !== cookie) return page(res, 400, "Expired", `<h1>Link expired</h1><p><a href="/api/auth/login">Try again</a></p>`);
  try {
    const tok = await tokenRequest({ code, grant_type: "authorization_code", redirect_uri: REDIRECT });
    const user = await userInfo(tok.access_token);
    const key = seal({ o: tok.open_id, r: tok.refresh_token, n: user.display_name ?? "", t: Date.now() });
    res.setHeader("Set-Cookie", "sc_state=; Path=/api/auth; Max-Age=0");
    if (st.cb && LOCAL_CB.test(st.cb)) {
      // Возврат в терминал: форма POST на локальный сервер CLI, ключ не попадает в адресную строку и историю.
      return page(res, 200, "Connected", `
<h1>Connected${user.display_name ? `: ${esc(user.display_name)}` : ""}</h1>
<p>Returning to your terminal…</p>
<form id="f" method="post" action="${esc(st.cb)}">
<input type="hidden" name="key" value="${esc(key)}"><input type="hidden" name="ln" value="${esc(st.ln)}">
<button class="btn">Continue</button></form>
<p class="dim">If nothing happens, press Continue. If it still fails, run <code>slotcast login</code> again.</p>
<script>document.getElementById("f").submit()</script>`);
    }
    return page(res, 200, "Connected", `
<h1>Connected${user.display_name ? `: ${esc(user.display_name)}` : ""}</h1>
${user.avatar_url ? `<p><img src="${esc(user.avatar_url)}" alt="" width="72" height="72" style="border-radius:50%"></p>` : ""}
<p>Copy this connection key into your project. It is shown once and is not stored on our servers.</p>
<pre id="k" style="white-space:pre-wrap;word-break:break-all">${esc(key)}</pre>
<p><button class="btn" onclick="navigator.clipboard.writeText(document.getElementById('k').textContent);this.textContent='Copied'">Copy key</button></p>
<p>Then, in your project folder:</p>
<pre>slotcast connect &lt;account-alias&gt; &lt;key&gt;</pre>
<p class="dim">Keep the key secret: it lets Slotcast publish to this TikTok account. To revoke access, remove Slotcast in TikTok → Settings → Security → Manage app permissions.</p>`);
  } catch (e) {
    return page(res, 502, "Error", `<h1>TikTok error</h1><p>${esc(e.message)}</p><p><a href="/api/auth/login">Try again</a></p>`);
  }
}
