import { readFileSync } from 'node:fs';
// key loading identical to sweep2; factored by copy
const FIREBASE = { apiKey: 'AIzaSyAShqcVG0F-Vjkg8uVK9QYRjgLGyUAI_PI', appId: '1:804828140815:web:9a617392dea1e037649a7a', projectId: 'sync-727-referee' };
const PEPPER = new Uint8Array([6,36,137,151,87,141,117,86,10,199,46,157,137,155,129,81,29,110,25,29,52,222,53,150,86,112,3,94,95,128,116,37]);
const b64url = s => { let b = s.replace(/-/g,'+').replace(/_/g,'/'); while (b.length % 4) b += '='; return b; };
const b2u8 = b64 => new Uint8Array(Buffer.from(b64, 'base64'));
const fp = k => { let h=0x811c9dc5; for (const c of k) { h ^= c.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(36); };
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
await new Promise(res => setTimeout(res, 60000));
const BOOK = 'https://pub-9b07ff19511b4468a47d28bb2cb58176.r2.dev/fll-rules/Bioglow.pdf';
for (const key of keys.slice(0, 25)) {
  const resp = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ model: 'models/gemini-4-hydrogen', input: [{ type: 'user_input', content: [{ type: 'text', text: 'ok?' }] }], generation_config: { max_output_tokens: 8 } }),
  });
  await resp.text();
  if (resp.status !== 200) continue;
  console.log('probe OK on key', fp(key), '- bare real-book PDF call (no thinking/tools/search):');
  const t0 = Date.now();
  const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), 40000);
  try {
    const r2 = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions?alt=sse', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ model: 'models/gemini-4-hydrogen', input: [{ type: 'user_input', content: [
        { type: 'text', text: 'According to the attached FLL rulebook PDF (BIOGLOW season): how many precision tokens does each team have? One short English sentence.' },
        { type: 'document', uri: BOOK, mime_type: 'application/pdf' },
      ]}], generation_config: { max_output_tokens: 2048 }, stream: true }),
      signal: ac.signal,
    });
    const body = await r2.text();
    console.log('url-pdf status:', r2.status, 'in', ((Date.now()-t0)/1000).toFixed(1) + 's');
    console.log('ANSWER:', body.slice(0, 1200));
  } catch (e) { console.log('pdf call aborted/failed after', ((Date.now()-t0)/1000).toFixed(1) + 's', String(e).slice(0, 120)); }
  finally { clearTimeout(timer); }
  process.exit(0);
}
console.log('still 503 on 25 keys after waiting');
