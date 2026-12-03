/* Checua PWA: caché solo del shell y recursos públicos del MISMO dominio.
   NO intercepta Supabase ni guarda respuestas de datos personales. */
const CACHE="checua-shell-v3-svg";
const PUBLIC=["/","/index.html","/manifest.webmanifest","/checua-app-icon-180-v3.png","/checua-app-icon-192-v3.png","/checua-app-icon-512-v3.png","/checua-app-icon-maskable-v3.png","/control-operativo-fix.css"];
self.addEventListener("install",event=>{
  event.waitUntil((async()=>{
    const cache=await caches.open(CACHE);
    const html=await fetch("/index.html",{cache:"no-store"});
    if(!html.ok)throw new Error("No se pudo descargar la aplicación para usarla sin conexión.");
    await cache.put("/index.html",html.clone());
    const body=await html.text();
    const assets=[...body.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(m=>m[1]);
    // JS/CSS de Vite son obligatorios para que realmente abra sin señal.
    await Promise.all(assets.map(async url=>{
      const response=await fetch(url);
      if(!response.ok)throw new Error("Recurso sin guardar: "+url);
      await cache.put(url,response);
    }));
    // Logos y otros recursos decorativos son opcionales.
    await Promise.allSettled(PUBLIC.filter(x=>x!=="/index.html")
      .map(async url=>{const response=await fetch(url);if(response.ok)await cache.put(url,response);}));
    await self.skipWaiting();
  })());
});
self.addEventListener("activate",event=>{
  event.waitUntil((async()=>{
    for(const name of await caches.keys())if(name.startsWith("checua-shell-")&&name!==CACHE)await caches.delete(name);
    await self.clients.claim();
  })());
});
self.addEventListener("fetch",event=>{
 const request=event.request;
 if(request.method!=="GET")return;
 const u=new URL(request.url);
 if(u.origin!==self.location.origin)return;
 // Nunca cachear llamadas dinámicas ni respuestas de API.
 if(u.pathname.startsWith("/api/")||u.pathname.startsWith("/auth/"))return;
 if(request.mode==="navigate"){
   event.respondWith((async()=>{
     try{
       const response=await Promise.race([
         fetch(request),
         new Promise((_,reject)=>setTimeout(()=>reject(new Error("Sin respuesta de red")),4500))
       ]);
       return response;
     }catch{
       const c=await caches.open(CACHE);
       return (await c.match("/index.html"))||Response.error();
     }
   })());return;
 }
 if(/\.(?:js|css|png|svg|webp|woff2?|ico)$/.test(u.pathname)){
   event.respondWith((async()=>{
     const cache=await caches.open(CACHE);
     const cached=await cache.match(request);
     if(cached)return cached;
     const response=await fetch(request);
     if(response.ok)cache.put(request,response.clone()).catch(()=>{});
     return response;
   })());
 }
});