import { put, get } from '@vercel/blob';
import crypto from 'node:crypto';
import seed from '../products.json' with { type: 'json' };
const E = process.env;
const load = async (path) => { const r = await get(path, { access: 'private', useCache: false }); return r ? new Response(r.stream).json() : null; };
const save = (path, data) => put(path, JSON.stringify(data), { access: 'private', allowOverwrite: true, contentType: 'application/json' });
const hmac = (s) => crypto.createHmac('sha256', E.SESSION_SECRET).update(s).digest('base64url');
const sign = (user) => { const p = Buffer.from(JSON.stringify({ user, exp: Date.now() + 43200000 })).toString('base64url'); return p + '.' + hmac(p); };
const who = (req) => { const [p, s] = (req.headers.authorization || '').split('.'); if (!s || s !== hmac(p)) return null; const d = JSON.parse(Buffer.from(p, 'base64url')); return d.exp > Date.now() ? d.user : null; };
const hash = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const paystack = async (path, body) => { const r = await (await fetch('https://api.paystack.co/' + path, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + E.PAYSTACK_SECRET_KEY, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })).json(); if (!r.status) throw Error(r.message); return r.data; };
const mail = async (to, name, subject, html) => { const r = await fetch('https://api.brevo.com/v3/smtp/email', { method: 'POST', headers: { 'api-key': E.BREVO_API_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ sender: { name: 'LINK', email: E.BREVO_SENDER_EMAIL }, to: [{ email: to, name: name || to }], bcc: [{ email: E.BREVO_SENDER_EMAIL }], subject, htmlContent: html }) }); if (!r.ok) throw Error('Email failed: ' + (await r.text())); };
const page = (title, name, rows, total, url) => `<div style="font-family:Georgia,serif;color:#251b12;max-width:560px;margin:auto"><h1 style="color:#7b1c1c;border-bottom:3px solid #d4af37">LINK ${title}</h1><p>Hi ${esc(name || 'there')},</p><table width="100%" cellpadding="6">${rows}<tr><td><b>Total</b></td><td align="right"><b>R ${total.toFixed(2)}</b></td></tr></table>${url ? `<p><a href="${url}" style="background:#7b1c1c;color:#fff;padding:14px 24px;text-decoration:none">Pay securely with Paystack</a></p>` : ''}</div>`;

export default async function handler(req, res) {
  try {
    const a = req.query.a, b = req.body || {};
    if (!E.SESSION_SECRET || !E.LINK_PASSWORD) throw Error('Add SESSION_SECRET and LINK_PASSWORD in Vercel');
    if (a === 'webhook') {
      const ref = String(b.data?.reference || '').replace(/[^\w-]/g, ''); if (!ref) return res.end();
      const t = await paystack('transaction/verify/' + ref), m = t.metadata || {};
      if (t.status === 'success' && m.email && !(await load(`paid/${ref}.json`))) { await mail(m.email, m.name, 'LINK receipt ' + ref, page('receipt', m.name, m.rows, t.amount / 100)); await save(`paid/${ref}.json`, { at: Date.now() }); }
      return res.json({ ok: true });
    }
    if (a === 'login' || a === 'register') {
      const user = String(b.user || '').trim(), key = user.toLowerCase(), pw = String(b.password || '');
      if (!/^[\w.-]{3,30}$/.test(user)) throw Error('Username: 3 to 30 letters or numbers');
      if (key === 'link') { if (a === 'register' || pw !== E.LINK_PASSWORD) throw Error('Wrong username or password'); return res.json({ token: sign('LINK'), user: 'LINK', admin: true }); }
      let u = await load(`users/${key}.json`);
      if (a === 'register') {
        if (!E.SIGNUP_CODE || b.code !== E.SIGNUP_CODE) throw Error('Wrong staff code');
        if (u) throw Error('That username is taken'); if (pw.length < 8) throw Error('Password needs 8 or more characters');
        const salt = crypto.randomBytes(16).toString('hex'), photo = String(b.photo || '');
        u = { user, salt, hash: hash(pw, salt), photo: photo.startsWith('data:image/') && photo.length < 60000 ? photo : '' }; await save(`users/${key}.json`, u);
      } else if (!u || u.hash !== hash(pw, u.salt)) throw Error('Wrong username or password');
      return res.json({ token: sign(u.user), user: u.user, photo: u.photo });
    }
    const user = who(req); if (!user) return res.status(401).json({ error: 'Please log in again' });
    const saved = await load('products.json');
    const products = (saved?.length ? saved : seed).map((p) => { const s = seed.find((x) => x.id === p.id); return p.cat && p.cat !== 'undefined' ? p : { ...p, cat: s?.cat || 'F.L.A.M', value: s?.value || false }; });
    if (a === 'products') return res.json(products);
    if (a === 'save') {
      if (user !== 'LINK') throw Error('Only LINK can change products');
      const list = b.products.map((p) => ({ id: String(p.id), name: String(p.name).trim(), includes: String(p.includes), unit: String(p.unit), price: Number(p.price), cat: String(p.cat), value: !!p.value }));
      if (b.products.some((p) => !p.cat || p.cat === 'undefined')) throw Error('This page is out of date: refresh it, then save again');
      if (!list.length) throw Error('Nothing to save: the product list is empty');
      if (list.some((p) => !p.name || !(p.price > 0))) throw Error('Every product needs a name and a price above 0');
      await save('products.json', list); return res.json(list);
    }
    if (a === 'order') {
      const { type, name, email } = b; if (!['quote', 'invoice', 'receipt', 'qr'].includes(type)) throw Error('Unknown action');
      if (type !== 'qr' && !/^\S+@\S+\.\S+$/.test(email)) throw Error('Enter the client’s email');
      const items = b.items.map((i) => { const p = products.find((x) => x.id === i.id), qty = Math.floor(i.qty); if (!p || !(qty > 0)) throw Error('Cart is out of date, please refresh'); return { ...p, qty }; });
      if (!items.length) throw Error('Cart is empty');
      const total = items.reduce((s, i) => s + i.price * i.qty, 0), ref = `LINK-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
      const rows = items.map((i) => `<tr><td>${i.qty} × ${esc(i.name)}${i.value ? ' <span style="background:#1b7b61;color:#fff;border:2px solid #d4af37;border-radius:9px;padding:0 6px;font-size:11px">VALUE</span>' : ''}<br><small>${esc(i.includes)}</small></td><td align="right">R ${(i.price * i.qty).toFixed(2)}</td></tr>`).join('');
      let url = '';
      if (type === 'invoice' || type === 'qr') url = (await paystack('transaction/initialize', { email: email || E.BREVO_SENDER_EMAIL, amount: Math.round(total * 100), currency: 'ZAR', reference: ref, metadata: { name, email, rows } })).authorization_url;
      if (type !== 'qr') await mail(email, name, `LINK ${type} ${ref}`, page(type, name, rows, total, url));
      await save(`orders/${ref}.json`, { ref, type, name, email, items, total, by: user });
      return res.json({ ref, url, total });
    }
    throw Error('Unknown request');
  } catch (e) { res.status(400).json({ error: e.message }); }
}
