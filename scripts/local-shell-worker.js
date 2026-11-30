/* Private device cache only. Public Pages still serves encrypted HTML. */
const MODULE_KEY_PATH='./__playroom-local-module-key__';
const LOCAL_SHELL_HASH='__LOCAL_SHELL_HASH__';
function isUnlockedShell(response){return response?.headers.get('X-Playroom-Local-Shell')===LOCAL_SHELL_HASH;}
self.addEventListener('message',event=>{
  if(event.data?.kind!=='playroom-store-local-shell')return;
  event.waitUntil((async()=>{
    const reply=ok=>event.ports?.[0]?.postMessage({ok});
    try{
      const client=event.source?.id?await self.clients.get(event.source.id):null;
      const scope=new URL('./',self.location.href),url=client?new URL(client.url):null;
      if(!url||url.origin!==scope.origin||!url.pathname.startsWith(scope.pathname))return reply(false);
      const html=event.data.html;
      if(typeof html!=='string'||html.length>20*1024*1024)return reply(false);
      const bytes=new TextEncoder().encode(html),hash=await crypto.subtle.digest('SHA-256',bytes);
      if([...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,'0')).join('')!==LOCAL_SHELL_HASH)return reply(false);
      const cache=await caches.open(CACHE);
      if(typeof PROTECTED_MODULE_KEY_HASH!=='undefined'){
        const key=event.data.moduleKey;
        if(typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key))return reply(false);
        const raw=Uint8Array.from(key.match(/../g),byte=>parseInt(byte,16));
        const digest=await crypto.subtle.digest('SHA-256',raw);
        if([...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,'0')).join('')!==PROTECTED_MODULE_KEY_HASH)return reply(false);
        await cache.put(MODULE_KEY_PATH,new Response(raw));
      }
      // Same key: a successful atomic put replaces ciphertext, never keeps both.
      await cache.put('./index.html',new Response(bytes,{headers:{'Content-Type':'text/html; charset=utf-8','X-Playroom-Local-Shell':LOCAL_SHELL_HASH}}));
      reply(true);
    }catch(_){reply(false);}
  })());
});


// Staging and integrity checks operate on ciphertext. Only controlled requests
// for this build's exact script, style and WASM URLs are decrypted.
let moduleKeyFlight;
function respondToProtectedAsset(event,url){
  if(event.request.mode==='navigate')return false;
  const scope=new URL('./',self.location.href);
  if(!url.pathname.startsWith(scope.pathname))return false;
  const path='./'+url.pathname.slice(scope.pathname.length);
  if(!Object.hasOwn(PROTECTED_MODULES,path))return false;
  event.respondWith((async()=>{
    try{
      const cache=await caches.open(CACHE),target=PROTECTED_MODULES[path];
      if(!moduleKeyFlight){
        moduleKeyFlight=(async()=>{
          const stored=await cache.match(MODULE_KEY_PATH);
          if(!stored)throw Error('PROTECTED_MODULE_LOCKED');
          return crypto.subtle.importKey('raw',await stored.arrayBuffer(),'AES-GCM',false,['decrypt']);
        })().catch(error=>{moduleKeyFlight=null;throw error;});
      }
      const key=await moduleKeyFlight;
      let response=await cache.match(target);
      if(!response){
        response=await fetch(target,{cache:'no-store'});
        if(!await validAsset(target,response))return Response.error();
        await cache.put(target,response.clone());
      }
      const bytes=new Uint8Array(await response.arrayBuffer());
      const decrypted=new Uint8Array(await crypto.subtle.decrypt({
        name:'AES-GCM',iv:bytes.subarray(0,12),additionalData:new TextEncoder().encode(target)
      },key,bytes.subarray(12)));
      const mime=path.endsWith('.css')?'text/css; charset=utf-8':path.endsWith('.wasm')?'application/wasm':'text/javascript; charset=utf-8';
      let body=decrypted.subarray(1);
      if(decrypted[0]===1)body=new Blob([body]).stream().pipeThrough(new DecompressionStream('gzip'));
      return new Response(body,{headers:{'Content-Type':mime,'X-Content-Type-Options':'nosniff'}});
    }catch(_){return Response.error();}
  })());
  return true;
}
