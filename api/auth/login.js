import crypto from "node:crypto";
import { signState } from "../../lib/seal.js";
import { REDIRECT, SCOPES } from "../../lib/tiktok.js";

export default function handler(req, res) {
  const nonce = crypto.randomBytes(12).toString("base64url");
  const state = signState({ n: nonce, t: Date.now() });
  res.setHeader("Set-Cookie", `sc_state=${nonce}; Path=/api/auth; HttpOnly; Secure; SameSite=Lax; Max-Age=900`);
  const url = new URL("https://www.tiktok.com/v2/auth/authorize/");
  url.search = new URLSearchParams({
    client_key: process.env.TIKTOK_CLIENT_KEY, scope: SCOPES, response_type: "code",
    redirect_uri: REDIRECT, state,
  });
  res.redirect(302, url.toString());
}
