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
console.log('keys:', keys.length);
async function bare(key, content, label) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 30000);
  try {
    const resp = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ model: 'models/gemini-4-hydrogen', input: [{ type: 'user_input', content }], generation_config: { max_output_tokens: 1024 } }),
      signal: ac.signal,
    });
    const text = await resp.text();
    console.log(label, fp(key), '->', resp.status, text.slice(0, 300).replace(/\n/g, ' '));
    return resp.status === 200;
  } catch (e) {
    console.log(label, fp(key), '-> EXC:', String(e).slice(0, 100));
    return false;
  } finally { clearTimeout(t); }
}
// 1. bare text-only, no thinking, no tools
for (const key of keys.slice(0, 5)) {
  if (await bare(key, [{ type: 'text', text: 'Reply with exactly: ok' }], 'text-only')) {
    // 2. bare + inline tiny PDF on a working key
    const pdfText = 'The secret answer word is ZEBRA42.';
    const stream = `BT /F1 24 Tf 72 720 Td (${pdfText}) Tj ET`;
    const objs = ['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
    let pdf = '%PDF-1.4\n'; const offsets = [];
    objs.forEach((o, i) => { offsets.push(pdf.length); pdf += `${i+1} 0 obj\n${o}\nendobj\n`; });
    const xref = pdf.length;
    pdf += `xref\n0 ${objs.length+1}\n0000000000 65535 f \n` + offsets.map(o => String(o).padStart(10,'0') + ' 00000 n \n').join('');
    pdf += `trailer\n<< /Size ${objs.length+1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    const pdfB64 = Buffer.from(pdf, 'binary').toString('base64');
    await bare(key, [{ type: 'text', text: 'What is the secret answer word in the attached PDF? Reply with just the word.' }, { type: 'document', data: pdfB64, mime_type: 'application/pdf' }], 'inline-pdf');
    // 3. bare + real book by URL
    await bare(key, [{ type: 'text', text: 'According to the attached FLL rulebook PDF, how many precision tokens does each team start with? One short English sentence.' }, { type: 'document', uri: 'https://pub-9b07ff19511b4468a47d28bb2cb58176.r2.dev/fll-rules/Bioglow.pdf', mime_type: 'application/pdf' }], 'url-pdf');
    break;
  }
}
