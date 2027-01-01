import { put, get, list as ls, del } from '@vercel/blob';
import { blocked, count } from './_limit.js';
import crypto from 'node:crypto';
import { money, shortDate, esc } from './_content.js';
import { siteURL } from './_email.js';
import { document, send, today } from './_docs.js';
import seed from '../products.json' with { type: 'json' };
const E = process.env;
const load = async (path) => { const r = await get(path, { access: 'private', useCache: false }); return r ? new Response(r.stream).json() : null; };
const save = (path, data) => put(path, JSON.stringify(data), { access: 'private', allowOverwrite: true, contentType: 'application/json' });
const all = async (prefix) => { let out = [], cursor; do { const r = await ls({ prefix, cursor }); out.push(...r.blobs.map((x) => x.pathname)); cursor = r.cursor; } while (cursor); return out; };
const hmac = (s) => crypto.createHmac('sha256', E.SESSION_SECRET).update(s).digest('base64url');
const sign = (user) => { const p = Buffer.from(JSON.stringify({ user, exp: Date.now() + 43200000 })).toString('base64url'); return p + '.' + hmac(p); };
const who = (req) => { const [p, s] = (req.headers.authorization || '').split('.'); if (!s || s !== hmac(p)) return null; const d = JSON.parse(Buffer.from(p, 'base64url')); return d.exp > Date.now() ? d.user : null; };
const hash = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');
const paystack = async (path, body) => { const r = await (await fetch('https://api.paystack.co/' + path, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + E.PAYSTACK_SECRET_KEY, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })).json(); if (!r.status) throw Error(r.message); return r.data; };
// Q.I.R.P style: LINK-[initials or first 3 letters]-dd.mm.yy, then .2, .3 for repeats.
const claim = async (order, name) => {
  const words = name.replace(/[^a-zA-Z0-9 ]/g, ' ').trim().split(/\s+/).filter(Boolean);
  const code = (words.length > 1 ? words.map((w) => w[0]).join('') : words[0] || 'CLIENT').slice(0, 3).toUpperCase();
  for (let n = 1; n < 1000; n++) {
    const ref = `LINK-${code}${n > 1 ? '.' + n : ''}-${shortDate(today())}`;
    // Paystack references can never be reused, so each one also carries the time.
    const full = { ...order, ref, payRef: `${ref}-${Date.now()}`, created: Date.now() };
    try { await put(`orders/${ref}.json`, JSON.stringify(full), { access: 'private', contentType: 'application/json' }); return full; }
    catch (e) { if (!/already exists/i.test(e.message)) throw e; }
  }
  throw Error('Could not create a reference number');
};
const made = (o) => o.created || Number(o.ref.split('-')[1]); // older orders keep the time in the reference
// Sends the receipt once, only after Paystack confirms the money arrived.
const confirm = async (payRef, site) => {
  const ref = /^LINK-\d{13}-[0-9a-f]{4}$/.test(payRef) ? payRef : /^(LINK-[A-Z0-9]{1,3}(?:\.\d+)?-\d\d\.\d\d\.\d\d)-\d+$/.exec(payRef)?.[1];
  if (!ref) return null; // not a POS payment
  const o = await load(`orders/${ref}.json`); if (!o || (o.payRef || o.ref) !== payRef) return null;
  const t = await paystack('transaction/verify/' + payRef);
  if (t.status !== 'success' || t.currency !== 'ZAR') return null;
  const amount = t.amount / 100, done = { ref, amount };
  if (!o.email || (await load(`paid/${ref}.json`))) return done;
  // Claim first: Paystack can report the same payment twice at the same moment.
  const lock = `receipts/${ref}.json`;
  try { await put(lock, '{}', { access: 'private', contentType: 'application/json' }); }
  catch (e) { if (/already exists/i.test(e.message)) return done; throw e; }
  const paid = today(t.paid_at);
  try {
    await send(document('receipt', { ...o, ...o.details, ref: `${ref}-R`, total: amount, date: paid,
      notes: `Paid: ${money(amount)} on ${shortDate(paid)} via Paystack.\nPayment for: ${ref}\nPaystack reference: ${t.reference}`,
      message: `Thank you, we have received your payment of ${money(amount)} for ${ref}. Your receipt is attached.` }), o.emails || [o.email], o.by, site);
  } catch (e) { await del(lock); throw e; } // release so a retry can send it
  await save(`paid/${ref}.json`, { at: Date.now() });
  return done;
};
const thanks = (res, title, text) => res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>GET LINK</title><body style="font-family:Arial,sans-serif;background:#f7f6f3;color:#252525;text-align:center;padding:60px 20px"><h1 style="font-family:Georgia,serif;color:#7b1c1c">${esc(title)}</h1><p>${esc(text)}</p><p style="font-size:12px;color:#6f6963">GET LINK (PTY) LTD • office@getlinked.co.za • +27 74 571 8332</p>`);

export default async function handler(req, res) {
  try {
    const a = req.query.a, b = req.body || {};
    if (!E.SESSION_SECRET || !E.LINK_PASSWORD) throw Error('Add SESSION_SECRET and LINK_PASSWORD in Vercel');
    const site = siteURL(req);
    if (a === 'webhook') { // Paystack reports the payment
      if (b.event === 'charge.success') await confirm(String(b.data?.reference || ''), site);
      return res.json({ ok: true });
    }
    if (a === 'paid') { // the client is sent back here after paying
      const done = await confirm(String(req.query.reference || ''), site);
      return done ? thanks(res, 'Thank you, payment received', `${money(done.amount)} for ${done.ref}.`) : thanks(res, 'Payment not completed', 'No successful payment was found. You can use the Pay button again.');
    }
    if (a === 'login' || a === 'register') {
      if (blocked(req, 'pw', 10)) throw Error('Too many attempts. Try again in 15 minutes.');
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
      return res.json({ token: sign(u.user), user: u.user, photo: u.photo, vip: !!u.vip });
    }
    const user = who(req); if (!user || (user !== 'LINK' && !(await load(`users/${user.toLowerCase()}.json`)))) return res.status(401).json({ error: 'Please log in again' });
    const saved = await load('products.json');
    const products = (saved?.length ? saved : seed).map((p) => { const s = seed.find((x) => x.id === p.id); return p.cat && p.cat !== 'undefined' ? p : { ...p, cat: s?.cat || 'F.L.A.M', value: s?.value || false }; });
    if (a === 'products') return res.json(user === 'LINK' ? products : products.map(({ cost, ...p }) => p));
    if (a === 'board' || a === 'remove' || a === 'vip') {
      if (user !== 'LINK') throw Error('Only LINK can see this');
      if (a === 'remove') { const key = String(b.user).toLowerCase(); if (!/^[\w.-]{3,30}$/.test(key) || key === 'link') throw Error('That profile cannot be deleted'); await del(`users/${key}.json`); return res.json({ ok: true }); }
      if (a === 'vip') { const key = String(b.user).toLowerCase(); if (!/^[\w.-]{3,30}$/.test(key)) throw Error('Unknown profile'); const u = await load(`users/${key}.json`); if (!u) throw Error('Unknown profile'); await save(`users/${key}.json`, { ...u, vip: !!b.vip }); return res.json({ ok: true }); }
      const users = (await Promise.all((await all('users/')).map(load))).map((u) => ({ user: u.user, photo: u.photo, vip: !!u.vip }));
      const done = new Set([...(await all('paid/')), ...(await all('verified/'))].map((x) => x.split('/')[1]));
      const orders = await Promise.all((await all('orders/')).map(async (path) => {
        const o = await load(path); let paid = o.type === 'receipt' || done.has(o.ref + '.json');
        if (!paid && (o.type !== 'quote' || o.payable)) { const t = await paystack('transaction/verify/' + (o.payRef || o.ref)).catch(() => null); if (t?.status === 'success') { paid = true; await save(`verified/${o.ref}.json`, {}); } }
        const cost = o.items.reduce((s, i) => s + (i.cost ?? products.find((p) => p.id === i.id)?.cost ?? 0) * i.qty, 0);
        return { created: made(o), date: today(made(o)), ref: o.ref, type: o.type, agent: o.by, client: o.name || o.details?.contactPerson, contact: o.details?.contactPerson, phone: o.details?.contactNumber, service: o.details?.serviceName, serviceDate: o.details?.serviceDate, email: (o.emails || [o.email]).join('; '), items: o.items.map((i) => `${i.qty} x ${i.name}`).join('; '), total: o.total, cost, profit: o.total - cost, status: paid ? 'paid' : o.type === 'quote' ? 'quote' : 'unpaid' };
      }));
      return res.json({ users, orders: orders.sort((x, y) => y.created - x.created) });
    }
    if (a === 'save') {
      if (user !== 'LINK') throw Error('Only LINK can change products');
      const list = b.products.map((p) => ({ id: String(p.id), name: String(p.name).trim(), includes: String(p.includes), unit: String(p.unit), price: Number(p.price), cat: String(p.cat), value: !!p.value, cost: Math.max(0, Number(p.cost) || 0) }));
      if (b.products.some((p) => !p.cat || p.cat === 'undefined')) throw Error('This page is out of date: refresh it, then save again');
      if (!list.length) throw Error('Nothing to save: the product list is empty');
      if (list.some((p) => !p.name || !(p.price > 0))) throw Error('Every product needs a name and a price above 0');
      await save('products.json', list); return res.json(list);
    }
    if (a === 'order') {
      const { type } = b, d = b.details || {};
      const text = (v, max = 120) => String(v ?? '').trim().slice(0, max);
      const name = text(b.name), emails = [...new Set(String(b.email || '').toLowerCase().split(/[,;\s]+/).filter(Boolean))], email = emails[0] || '';
      const details = { clientType: d.clientType === 'company' ? 'company' : 'individual', contactPerson: text(d.contactPerson), contactNumber: text(d.contactNumber, 40), serviceName: text(d.serviceName), serviceDate: text(d.serviceDate, 10), serviceTime: text(d.serviceTime, 5), serviceLocation: text(d.serviceLocation, 200), paymentType: d.paymentType === 'monthly' ? 'monthly' : 'once-off', notes: text(d.notes, 1500) }; if (!['quote', 'invoice', 'qr'].includes(type)) throw Error('Unknown action');
      if (type !== 'qr' && !name && !details.contactPerson) throw Error('Enter the client or company name');
      if ((type !== 'qr' && !email) || emails.length > 5 || emails.some((x) => !/^\S+@\S+\.\S+$/.test(x))) throw Error('Check the client’s email (up to 5, separated by commas)');
      const items = b.items.map((i) => { const p = products.find((x) => x.id === i.id), qty = Math.floor(i.qty); if (!p || !(qty > 0)) throw Error('Cart is out of date, please refresh'); return { ...p, qty }; });
      if (!items.length) throw Error('Cart is empty');
      const total = items.reduce((s, i) => s + i.price * i.qty, 0);
      // Saved first, so the number is taken and a payment can always be matched to its order.
      const order = await claim({ type, name, email, emails, details, items, total, by: user, payable: true }, name || details.contactPerson);
      const { ref } = order;
      let url;
      try { url = (await paystack('transaction/initialize', { email: email || E.BREVO_SENDER_EMAIL, amount: Math.round(total * 100), currency: 'ZAR', reference: order.payRef, callback_url: `${site}/api?a=paid`, metadata: { name, email, by: user } })).authorization_url; }
      catch (e) { await del(`orders/${ref}.json`); throw e; }
      if (type !== 'qr') {
        const doc = type === 'quote' ? 'quotation' : 'invoice';
        try { await send(document(doc, { ...order, ...details, payUrl: url, payLabel: doc === 'quotation' ? 'Confirm & Pay' : 'Pay now' }), emails, user, site); }
        catch (e) { await del(`orders/${ref}.json`); throw e; }
      }
      return res.json({ ref, url, total });
    }
    throw Error('Unknown request');
  } catch (e) { if (['login', 'register'].includes(req.query.a)) count(req, 'pw'); res.status(400).json({ error: e.message }); }
}
