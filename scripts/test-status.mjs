// Login- + Status-Test gegen das qwen-dashboard via Port-Forward.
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
const st = await fetch(`${base}/api/status`, { headers: { Cookie: cookie } });
console.log('api status:', st.status);
const j = await st.json();
const convs = j.sys?.conversations ?? [];
console.log('vllm.ok:', j.vllm?.ok, '| sys.ok:', j.sys?.ok, '| conversations:', convs.length);
for (const c of convs.slice(-3)) {
  console.log('—', c.endpoint, c.status, '| IN:', (c.input || '').slice(0, 60).replace(/\n/g, ' '), '| OUT:', (c.output || '').slice(0, 60).replace(/\n/g, ' '));
}