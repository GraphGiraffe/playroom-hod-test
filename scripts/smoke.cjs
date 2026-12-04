'use strict';
const fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const crypto=require('node:crypto'),assert=require('node:assert/strict'),engines=require('playwright-core');
const root=path.resolve(__dirname,'..'),site=path.join(root,'site');
const meta=JSON.parse(fs.readFileSync(path.join(site,'build-info.json')));
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.webmanifest':'application/manifest+json'};

async function ready(page){
 await page.waitForFunction(()=>navigator.serviceWorker.controller&&globalThis.PlayroomAppBridge);
}

(async()=>{
 const previous=process.env.OLD_SITE;
 const mount='/playroom-hod-test/';
 let directory=previous||site,offline=false,browser;
 const server=http.createServer((req,res)=>{
  if(offline){req.socket.destroy();return;}
  const pathname=new URL(req.url,'http://localhost').pathname;
  if(!pathname.startsWith(mount)){res.setHeader('Content-Type','text/html');res.end('<!doctype html>');return;}
  const name=pathname.slice(mount.length)||'index.html',file=path.resolve(directory,name);
  if(!file.startsWith(directory+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);return res.end();}
  res.setHeader('Content-Type',mime[path.extname(file)]||'application/octet-stream');res.end(fs.readFileSync(file));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const engine=process.env.SMOKE_ENGINE||'chromium';
  browser=await engines[engine].launch(engine==='chromium'&&process.env.CHROME_BIN?{executablePath:process.env.CHROME_BIN}:{});
  const android=process.env.SMOKE_ANDROID_WRAPPER==='1';
  const apkVersion=meta.app.androidApk?.path.match(/HOD-Android-(.+)\.apk$/)?.[1]||'0.1.0';
  const twa=process.env.SMOKE_TWA==='1';
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce',
   ...(android?{userAgent:'Mozilla/5.0 (Linux; Android 15) PlayRoomHODAndroid/'+apkVersion}:{})});
  if(android)await context.addInitScript(()=>Object.defineProperty(window,'PushManager',{value:undefined}));
  if(twa)await context.addInitScript(()=>Object.defineProperty(document,'referrer',{value:'android-app://io.github.graphgiraffe.playroom.hod'}));
  await context.addInitScript(()=>{if(!localStorage.getItem('playroom.player-profile.v1'))localStorage.setItem('playroom.player-profile.v1',JSON.stringify({version:1,id:'pages-smoke',name:'Тест',createdAt:1,updatedAt:1}));});
  let page=await context.newPage();
  const url='http://127.0.0.1:'+server.address().port+mount;
  await page.goto(url);
  if(previous&&process.env.OLD_PASSWORD){
   await page.locator('#staticrypt-password').fill(process.env.OLD_PASSWORD);
   await page.locator('input[type=submit]').click();
  }
  await ready(page);
  await page.locator('.packs-empty-hub [data-command=packs]').click();
  await page.locator('[data-pack-install-all]').click();
  const launchMeta=previous?JSON.parse(fs.readFileSync(path.join(previous,'build-info.json'))):meta;
  await page.waitForFunction(count=>PlayroomPacks.list().filter(pack=>pack.active).length===count,
    launchMeta.packs.packs.length,{timeout:90000});
  const legacyManager=page.locator('.pack-manager-modal:visible');
  if(await legacyManager.count())await legacyManager.locator('.modal-head [data-command=close-modal]').click();
  const save=await page.evaluate(async()=>{
   const game=new TabletopSession(TabletopCore,'tictactoe',{seed:17,players:[{name:'A'},{name:'B'}]});
   await PlayroomAppBridge.saveLibrary.activateAsync(game,'device-smoke-save');
   return JSON.stringify(game.export());
  });
  if(previous){
   directory=site;
   await page.evaluate(async()=>{await (await navigator.serviceWorker.ready).update();});
   await page.waitForFunction(async()=>!!(await navigator.serviceWorker.getRegistration()).waiting);
   const observer=await context.newPage();await observer.goto(new URL('/outside',url).href);
   await observer.evaluate(async url=>{
    const worker=(await navigator.serviceWorker.getRegistration(url)).waiting;
    window.activated=new Promise(resolve=>{
     if(worker.state==='activated')resolve();
     else worker.addEventListener('statechange',()=>{if(worker.state==='activated')resolve();});
    });
   },url);
   await page.close();
   await observer.evaluate(()=>window.activated);
   await observer.close();
   page=await context.newPage();await page.goto(url);await ready(page);
   assert.equal(await page.evaluate(async()=>{const library=PlayroomAppBridge.saveLibrary;await library.load('device-smoke-save');return JSON.stringify(library.open('device-smoke-save').export());}),save);
  }
  if(previous){
   // A coordinated catalog change may still be installing after worker activation.
   // Wait for the installed revisions before interacting with a panel that a reload closes.
   const oldIds=new Set(launchMeta.packs.packs.map(pack=>pack.id));
   const updates=meta.packs.packs.filter(pack=>oldIds.has(pack.id));
   await page.waitForFunction(packs=>packs.every(({id,version})=>
    globalThis.PlayroomPacks?.list().some(pack=>pack.active&&pack.id===id&&pack.version===version)
   )&&!localStorage.getItem('playroom.update-all.v1')&&!globalThis.PlayroomUnifiedUpdateBusy,
    updates,{timeout:90000});
   const missing=await page.evaluate(packs=>packs.filter(pack=>!PlayroomPacks.list().some(item=>item.active&&item.id===pack.id)).map(pack=>pack.id),meta.packs.packs);
   if(missing.length){
    assert(missing.every(id=>!oldIds.has(id)));
    await page.locator('[data-hub-page=profile]').click();
    await page.locator('#hub-profile-page [data-command=packs]').click();
    const panel=page.locator('.pack-manager-modal:visible');
    await panel.locator('[data-pack-tab=available]').click();
    await panel.locator('[data-pack-install-all]').click();
    await page.waitForFunction(packs=>packs.every(({id,version})=>PlayroomPacks.list().some(p=>p.active&&p.id===id&&p.version===version)),meta.packs.packs,{timeout:90000});
    if(await panel.count())await panel.locator('.modal-head [data-command=close-modal]').click();
    await page.locator('[data-hub-page=games]').click();
   }
  }
  assert.equal(await page.locator('#staticrypt-password').count(),0);
  if(android){
   const device=await page.evaluate(()=>({state:PlayroomPWA.installState(),push:PlayroomPushUI.markup()}));
   assert.equal(device.state.mode,'installed');
   assert.equal(device.state.standalone,true);
   assert.match(device.push,/Недоступно/);
   assert.doesNotMatch(device.push,/Открыть в браузере|open-in-browser=1/);
   assert.doesNotMatch(device.push,/data-install-open|data-push-toggle/);
   assert.equal(await page.locator('[data-install-open]:visible').count(),0);
  }
  if(twa){
   const device=await page.evaluate(()=>({state:PlayroomPWA.installState(),push:PlayroomPushUI.markup()}));
   assert.equal(device.state.mode,'installed');
   assert.match(device.push,/data-push-toggle/);
   assert.doesNotMatch(device.push,/open-in-browser=1/);
  }
  assert.equal(await page.evaluate(()=>PlayroomAppVersion),meta.app.version);
  const ids=meta.packs.packs.map(p=>p.id).sort();
  assert.deepEqual(await page.locator('.game-tile').evaluateAll(nodes=>nodes.map(n=>n.dataset.game).sort()),ids);
  const published=await context.request.get(url);
  assert.equal(digest(await published.body()),meta.localShell.sha256);
  const licensing=await context.request.get(new URL('api/packs/LICENSING.md',url).href);
  assert(licensing.ok()&&(await licensing.text()).includes('Mage Brawl'));
  await page.evaluate(async()=>{
   localStorage.setItem('playroom.account-profile.v1:smoke','account');
   localStorage.setItem('playroom.pack-display.v1','{"hidden":["ludo"]}');
   localStorage.setItem('sibling-marker','retain');
   await PlayroomData.put('playroom.chat-cache.v1:smoke','chat');
   await (await caches.open('sibling-cache')).put('/outside',new Response('keep'));
  });
  await page.locator('[data-hub-page=profile]').click();
  await page.locator('#hub-profile-page [data-cloud-data-open]').click();
  const reset=page.locator('[data-device-reset]');
  await reset.click();await page.locator('[data-confirm-cancel]').click();
  assert.equal(await page.evaluate(()=>PlayroomAppBridge.saveLibrary.list().length),1);
  const other=await context.newPage();await other.goto(url);
  await reset.click();await page.locator('[data-confirm-accept]').click();
  await page.getByText(/Закройте другие окна ХОД/).first().waitFor();
  assert.equal(await page.evaluate(()=>PlayroomAppBridge.saveLibrary.list().length),1);
  await other.close();
  // WebKit can retain a just-closed window in the worker's client list.
  let singleWindow=await page.evaluate(()=>PlayroomPWA.isOnlyAppWindow());
  for(let attempt=0;!singleWindow&&attempt<10;attempt++){
   await new Promise(resolve=>setTimeout(resolve,500));
   singleWindow=await page.evaluate(()=>PlayroomPWA.isOnlyAppWindow());
  }
  assert(singleWindow,'The closed window left the worker client list');
  await page.evaluate(()=>{window.resetMessages=[];new MutationObserver(()=>{const message=document.querySelector('#toast.show')?.textContent;if(message&&!resetMessages.includes(message))resetMessages.push(message);}).observe(document.body,{subtree:true,childList:true});});
  await reset.click();await page.locator('[data-confirm-accept]').click();
  try{
   await page.waitForFunction(()=>globalThis.PlayroomAppBridge?.saveLibrary.list().length===0&&!localStorage.getItem('playroom.update-all.v1')&&PlayroomPacks.list().length>0,null,{timeout:20000});
  }catch(error){throw Error('Reset status: '+JSON.stringify(await page.evaluate(()=>({messages:window.resetMessages,request:localStorage.getItem('playroom.device-manual-reset.v1'),job:localStorage.getItem('playroom.update-all.v1')}))),{cause:error});}
  assert.deepEqual(await page.evaluate(async()=>({
   ids:PlayroomPacks.list().map(p=>p.id).sort(),
   account:localStorage.getItem('playroom.account-profile.v1:smoke'),chat:PlayroomData.getItem('playroom.chat-cache.v1:smoke'),
   preferences:localStorage.getItem('playroom.pack-display.v1'),sibling:localStorage.getItem('sibling-marker'),hasSiblingCache:await caches.has('sibling-cache')
  })),{ids,account:'account',chat:'chat',preferences:null,sibling:'retain',hasSiblingCache:true});
  const appBytes=await page.evaluate(async()=>(await PlayroomStorageUsage.measure()).app);
  if(process.env.SMOKE_CHECK_COMPACT)assert(appBytes<2300000,`Offline app cache uses ${appBytes} bytes`);
  offline=true;await page.reload();await ready(page);
  assert.deepEqual(await page.locator('.game-tile').evaluateAll(nodes=>nodes.map(n=>n.dataset.game).sort()),ids);
  console.log(JSON.stringify({version:meta.app.version,engine,migrated:!!previous,packs:ids.length,publicShell:true,reset:true,offline:true,appBytes}));
 }finally{await browser?.close();server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
