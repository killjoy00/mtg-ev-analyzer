// Preview-only wrapper. This module is copied into disposable deployment ZIPs;
// production builds are unchanged. Never dispatch an application request if
// the actual runtime connection is not the independently verified child DB.
export const PREVIEW_DATABASE_HEADER='x-pack1-preview-database-bound';

export function connectionMatches(connection,host) {
  if(typeof connection!=='string'||!connection||typeof host!=='string'||!/^ep-[a-z0-9-]+(?:\.[a-z0-9-]+)+\.neon\.tech$/.test(host))return false;
  try {
    const url=new URL(connection);
    return ['postgres:','postgresql:'].includes(url.protocol)&&url.hostname===host&&
      !url.port&&url.username==='pack1_owner'&&Boolean(url.password)&&url.pathname==='/pack1'&&
      !url.hash&&url.searchParams.getAll('sslmode').length===1&&url.searchParams.get('sslmode')==='require'&&
      [...url.searchParams.keys()].every(key=>['sslmode','channel_binding'].includes(key))&&
      url.searchParams.getAll('channel_binding').length<=1&&
      (!url.searchParams.has('channel_binding')||url.searchParams.get('channel_binding')==='require');
  } catch {return false;}
}

export function boundPreviewOrigin({host,load,env=process.env}) {
  let loaded;
  return {async fetch(request) {
    if(!connectionMatches(env.DATABASE_URL,host))
      return Response.json({error:'Preview database unavailable.'},{status:503,headers:{'cache-control':'no-store'}});
    // The original bundle (including its ingress guard) is imported only after
    // the effective runtime connection has passed the pin. Module cache is local
    // to this fresh deployment; no SQL, network lookup or credential is logged.
    const app=await (loaded??=Promise.resolve().then(load));
    const response=await app.default.fetch(request);
    if(request.method==='GET'&&new URL(request.url).pathname==='/health'&&response.ok) {
      const headers=new Headers(response.headers);
      headers.set(PREVIEW_DATABASE_HEADER,'1');
      return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
    }
    return response;
  }};
}
