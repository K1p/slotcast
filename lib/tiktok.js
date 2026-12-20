// Вызовы TikTok OAuth на сервере.
export const REDIRECT = "https://slotcast-kappa.vercel.app/api/auth/callback";
export const SCOPES = "user.info.basic,video.publish";

export async function tokenRequest(params) {
  const r = await fetch("https://open.tiktokapis.com/v2/oauth/token/", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "Cache-Control": "no-cache" },
    body: new URLSearchParams({
      client_key: process.env.TIKTOK_CLIENT_KEY,
      client_secret: process.env.TIKTOK_CLIENT_SECRET,
      ...params,
    }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error(j.error_description || j.error || `TikTok token error ${r.status}`);
  return j;
}

export async function userInfo(accessToken) {
  const r = await fetch("https://open.tiktokapis.com/v2/user/info/?fields=open_id,avatar_url,display_name", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const j = await r.json();
  return j.data?.user ?? {};
}
export const LOCAL_CB = /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}\/cb$/;
