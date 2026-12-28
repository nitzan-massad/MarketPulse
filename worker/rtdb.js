// Admin access to the Realtime Database from the Worker (the WebCrypto twin of accessToken in
// ci/track-requests.mjs). Errors carry the status only: response bodies can name the account.
import { b64u } from "./webpush.js";

const DB = "https://marketpulse-df5d9-default-rtdb.europe-west1.firebasedatabase.app";
const TIMEOUT_MS = 20_000;

/** Service-account JSON -> an OAuth token, valid for an hour. */
export async function accessToken(json) {
  const sa = JSON.parse(json);
  const te = new TextEncoder();
  const part = (o) => b64u(te.encode(JSON.stringify(o)));
  const iat = Math.floor(Date.now() / 1000);
  const unsigned = `${part({ alg: "RS256", typ: "JWT" })}.${part({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email",
    aud: "https://oauth2.googleapis.com/token",
    iat,
    exp: iat + 3600,
  })}`;
  const der = Uint8Array.from(atob(sa.private_key.replace(/-----[^-]+-----|\s/g, "")), (c) => c.charCodeAt(0));
  const alg = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("pkcs8", der, alg, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign(alg, key, te.encode(unsigned)));
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${b64u(sig)}` }).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`token ${r.status}`);
  return (await r.json()).access_token;
}

async function call(token, method, path, { query = "", body, max = Infinity } = {}) {
  const r = await fetch(`${DB}/${path}.json${query}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`rtdb ${method} ${r.status}`);
  let size = 0;
  let text = "";
  const utf8 = new TextDecoder();
  for await (const chunk of r.body) {
    if ((size += chunk.length) > max) throw new Error("rtdb: too big");
    text += utf8.decode(chunk, { stream: true });
  }
  return JSON.parse(text + utf8.decode());
}
/** `max` bytes: past it the read stops and throws, so one account's data can't fill the Worker's memory. */
export const read = (token, path, { query, max = 1_000_000 } = {}) => call(token, "GET", path, { query, max });
/** Root-relative multi-path update: all of it lands, or none. Empty = no request. */
export const patch = (token, body) => (Object.keys(body).length ? call(token, "PATCH", "", { body }) : null);
