export async function onRequest(context) {
 const {request} = context;
 if (new URL(request.url).pathname.startsWith('/api/')) {
  if (request.method === 'POST' && (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') || '') || (request.headers.get('Origin') && request.headers.get('Origin') !== new URL(request.url).origin))) return new Response('Invalid request', {status:403});
  if (request.method === 'POST' && (await request.clone().arrayBuffer()).byteLength > 32768) return new Response('Request too large', {status:413});
  try { const r = await context.next(); const h = new Headers(r.headers); h.set('Cache-Control','no-store'); h.set('X-Content-Type-Options','nosniff'); return new Response(r.body,{status:r.status,headers:h}); } catch { return new Response('Request failed',{status:500,headers:{'Cache-Control':'no-store'}}); }
 }
 return context.next();
}
