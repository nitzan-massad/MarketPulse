// Web Push on WebCrypto: payload encryption (RFC 8291, aes128gcm) and the VAPID header (RFC 8292).
// Checked against RFC 8291's own worked example in ci/test-worker-push.mjs.
const te = new TextEncoder();
const EC = { name: "ECDH", namedCurve: "P-256" };

export const b64u = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) out.set(p, i), (i += p.length);
  return out;
}

async function hkdf(salt, ikm, info, len) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, len * 8));
}

/** `keys` = the browser subscription's { p256dh, auth }. salt and pair are passed only by the test. */
export async function encrypt(text, keys, salt = crypto.getRandomValues(new Uint8Array(16)), pair) {
  pair ??= await crypto.subtle.generateKey(EC, true, ["deriveBits"]);
  const theirs = unb64u(keys.p256dh);
  const ours = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const theirKey = await crypto.subtle.importKey("raw", theirs, EC, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: theirKey }, pair.privateKey, 256));
  const ikm = await hkdf(unb64u(keys.auth), shared, concat(te.encode("WebPush: info\0"), theirs, ours), 32);
  const [cek, iv] = await Promise.all([
    hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16),
    hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12),
  ]);
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // 0x02 ends the last (only) record; header = salt, record size 4096, key length, our public key
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, concat(te.encode(text), [2]));
  return concat(salt, [0, 0, 16, 0, ours.length], ours, new Uint8Array(sealed));
}

/** Authorization header proving to the push service that the pushes come from us. */
export async function vapidHeader(endpoint, privateKey, publicKey, now = Date.now()) {
  const p = unb64u(publicKey);
  const jwk = { kty: "EC", crv: "P-256", x: b64u(p.slice(1, 33)), y: b64u(p.slice(33)), d: privateKey };
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const part = (o) => b64u(te.encode(JSON.stringify(o)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({
    aud: new URL(endpoint).origin,
    exp: Math.floor(now / 1000) + 12 * 3600,
    sub: "https://marketpulse-app.web.app",
  })}`;
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, te.encode(unsigned));
  return `vapid t=${unsigned}.${b64u(new Uint8Array(sig))}, k=${publicKey}`;
}
