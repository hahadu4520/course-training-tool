/**
 * Cloudflare Pages Function: Same-origin reverse proxy to Supabase
 * Routes: /supabase/* -> ${VITE_SUPABASE_URL}/*
 * Fixes `TypeError: Load failed` on iOS/WeChat in mainland China where direct
 * connections to *.supabase.co are often dropped or reset.
 */
export async function onRequest(context) {
  const { request, env, params } = context;
  const targetBase = (env.VITE_SUPABASE_URL || env.SUPABASE_URL || '').trim().replace(/\/+$/, '');

  if (!targetBase) {
    return new Response(JSON.stringify({ message: 'VITE_SUPABASE_URL is not configured on Cloudflare Pages' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const incomingUrl = new URL(request.url);
  const pathParts = Array.isArray(params.path) ? params.path : params.path ? [params.path] : [];
  const subPath = pathParts.join('/');
  const targetUrl = `${targetBase}/${subPath}${incomingUrl.search}`;

  const headers = new Headers(request.headers);
  headers.delete('host');
  headers.delete('cf-connecting-ip');
  headers.delete('cf-ipcountry');
  headers.delete('cf-ray');
  headers.delete('cf-visitor');
  headers.delete('x-forwarded-proto');
  headers.delete('x-forwarded-for');

  try {
    const upstreamRes = await fetch(targetUrl, {
      method: request.method,
      headers,
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
      redirect: 'follow',
    });

    const respHeaders = new Headers(upstreamRes.headers);
    respHeaders.delete('content-encoding');
    respHeaders.delete('content-length');

    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: respHeaders,
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ message: `代理连接数据库失败：${err?.message || 'network error'}` }),
      {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }
}
