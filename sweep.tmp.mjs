import { execSync } from 'node:child_process';
// reuse key loading from bare-test by copy: quick inline
const FIREBASE = { apiKey: 'AIzaSyAShqcVG0F-Vjkg8uVK9QYRjgLGyUAI_PI', appId: '1:804828140815:web:9a617392dea1e037649a7a', projectId: 'sync-727-referee' };
const PEPPER = new Uint8Array([6,36,137,151,87,141,117,86,10,199,46,157,137,155,129,81,29,110,25,29,52,222,53,150,86,112,3,94,95,128,116,37]);
const b64url = s => { let b = s.replace(/-/g,'+').replace(/_/g,'/'); while (b.length % 4) b += '='; return b; };
const b2u8 = b64 => new Uint8Array(Buffer.from(b64, 'base64'));
const authR = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${FIREBASE.apiKey}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true }) });
const { idToken } = await authR.json();
const r = await fetch(`https://firestore.googleapis.com/v1/projects/${FIREBASE.projectId}/databases/(default)/documents/secrets/api_keys?key=${FIREBASE.apiKey}`, { headers: { Authorization: 'Bearer ' + idToken } });
const doc = await r.json();
const values = (doc.fields?.gemini_keys?.arrayValue?.values || []).map(v => v.stringValue).filter(Boolean);
const enc = new TextEncoder();
const material = Buffer.concat([Buffer.from(PEPPER), enc.encode(FIREBASE.apiKey), enc.encode('|'), enc.encode(FIREBASE.appId), enc.encode('|'), enc.encode(FIREBASE.projectId)]);
const baseKey = await crypto.subtle.importKey('raw', material, 'PBKDF2', false, ['deriveKey']);
const keys = [];
for (const entry of values) {
  try {
    if (entry.startsWith('AIza')) { keys.push(entry); continue; }
    if (!entry.startsWith('ENC1.')) continue;
    const env = JSON.parse(Buffer.from(b64url(entry.slice(5)), 'base64').toString('utf8'));
    const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b2u8(b64url(env.s)), iterations: 210000, hash: 'SHA-256' }, baseKey, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const plain = new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b2u8(b64url(env.i)) }, key, b2u8(b64url(env.c))));
    if (plain.startsWith('AIza') && !keys.includes(plain)) keys.push(plain);
  } catch { }
}
console.log('keys:', keys.length);
let ok200 = 0, s503 = 0, other = 0;
// sweep 30 keys on interactions
for (const key of keys.slice(0, 30)) {
  const resp = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ model: 'models/gemini-4-hydrogen', input: [{ type: 'user_input', content: [{ type: 'text', text: 'Reply with exactly: ok' }] }], generation_config: { max_output_tokens: 16 } }),
  });
  if (resp.status === 200) { ok200++; console.log('SUCCESS on a key:', (await resp.text()).slice(0, 200)); break; }
  else if (resp.status === 503) s503++;
  else { other++; console.log('other status', resp.status, (await resp.text()).slice(0, 120)); }
}
console.log('interactions sweep: ok=%d 503=%d other=%d', ok200, s503, other);
// generateContent endpoint on hydrogen, 3 keys
for (const key of keys.slice(0, 3)) {
  const resp = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Reply with exactly: ok' }] }] }),
  });
  console.log('generateContent ->', resp.status, (await resp.text()).slice(0, 150).replace(/\n/g, ' '));
}
