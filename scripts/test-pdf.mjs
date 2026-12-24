// Login-Test + PDF-Abruf gegen das qwen-dashboard via Port-Forward.
// Credentials kommen ausschließlich aus der safe-admin-Umgebung (U/P).
const base = 'http://127.0.0.1:18702';
const res = await fetch(`${base}/login`, {
  method: 'POST',
  redirect: 'manual',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base },
  body: new URLSearchParams({ username: process.env.U, password: process.env.P }),
});
console.log('login status:', res.status, '->', res.headers.get('location'));
const cookie = (res.headers.get('set-cookie') || '').split(';')[0];

// PDF mit Session
const pdf = await fetch(`${base}/handbuch.pdf`, { headers: { Cookie: cookie } });
const buf = Buffer.from(await pdf.arrayBuffer());
console.log('pdf status:', pdf.status);
console.log('pdf type:', pdf.headers.get('content-type'));
console.log('pdf disposition:', pdf.headers.get('content-disposition'));
console.log('pdf bytes:', buf.length, '| magic:', buf.subarray(0, 5).toString());

// PDF ohne Session muss abgewiesen werden (302 auf /login)
const anon = await fetch(`${base}/handbuch.pdf`, { redirect: 'manual' });
console.log('pdf ohne login:', anon.status, '->', anon.headers.get('location'));

// Index enthält den neuen Button + Icon
const idx = await fetch(`${base}/`, { headers: { Cookie: cookie } });
const html = await idx.text();
console.log('index status:', idx.status);
console.log('button vorhanden:', html.includes('/handbuch.pdf'));
console.log('svg-icon vorhanden:', html.includes('<svg viewBox="0 0 34 34"'));