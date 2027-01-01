// Builds and emails quotations, invoices and receipts (same design and wording as Q.I.R.P).
import { labels, help } from './_content.js';
import { pdfBuffer } from './_pdf.js';
import { emailHTML } from './_email.js';

const E = process.env;
export const founder = () => E.NOTIFY_EMAIL || 'founder@getlinked.co.za';
export const today = (d) => new Date(d || Date.now()).toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' });

export const document = (type, { ref, name, items, total, ...extra }) => ({
  reference: ref, date: today(), clientName: name,
  items: items.map((i) => ({ description: i.name, quantity: i.qty, amount: i.price, notes: i.includes })),
  sub: total, discount: 0, taxRate: 0, tax: 0, total,
  message: help[type], ...extra, type
});

async function brevo(mail) {
  const r = await fetch('https://api.brevo.com/v3/smtp/email', { method: 'POST', headers: { 'api-key': E.BREVO_API_KEY, 'Content-Type': 'application/json', accept: 'application/json' }, body: JSON.stringify(mail) });
  if (!r.ok) throw Error('Email failed: ' + (await r.text()).slice(0, 300));
}

// Client email first; a failed founder copy must not make the client get it twice.
export async function send(p, emails, agent, site) {
  const mail = {
    sender: { name: 'GET LINK', email: E.BREVO_SENDER_EMAIL },
    subject: `${labels[p.type]} | GET LINK`,
    htmlContent: emailHTML(p, site),
    attachment: [{ name: `${p.reference}.pdf`, content: (await pdfBuffer(p)).toString('base64') }]
  };
  await brevo({ ...mail, to: emails.map((email) => ({ email })) });
  await brevo({ ...mail, to: [{ email: founder() }], subject: `FOUNDER COPY | ${labels[p.type]} | ${p.reference} | Agent: ${agent}` }).catch((e) => console.error(e));
}
