'use strict';
const fs=require('node:fs'),http=require('node:http'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {chromium}=require('playwright-core');const root=path.resolve(__dirname,'..'),site=path.join(root,'site');
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
const buildInfo=directory=>JSON.parse(fs.readFileSync(path.join(directory,'build-info.json')));
const readCatalog=directory=>JSON.parse(fs.readFileSync(path.join(directory,'api/packs',buildInfo(directory).app.catalogFile||'catalog')));

async function openUpdates(page){
 const modal=page.locator('#modal-root>[data-surface-state=active] .updates-modal');
 if(!await modal.isVisible()){
  await page.locator('[data-hub-page=profile]').click();
  await page.locator('#hub-profile-page [data-command=show-updates]').click();
 }
 await modal.waitFor();
 // Arrival of a worker is independent of whether the hub offered a toast.
 // If discovery is still pending, use the actual manual refresh control.
 const check=modal.locator('[data-command=check-updates]');
 if(await check.isVisible())await check.click();
}

async function activateUpdateThroughUi(page){
 await page.locator('[data-command=update-all]:visible,[data-command=download-app]:visible,[data-command=update-app]:visible').first().waitFor();
 if(await page.locator('[data-command=update-all]').count()){
  await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.locator('[data-command=update-all]').click()]);return;
 }
 if(await page.evaluate(()=>PlayroomPWA.updateInfo?.download?.phase!=='ready')){
  await page.locator('[data-command=download-app]').click();
  await page.waitForFunction(()=>['ready','paused'].includes(PlayroomPWA.updateInfo?.download?.phase),null,{timeout:90000});
  assert.equal(await page.evaluate(()=>PlayroomPWA.updateInfo.download.phase),'ready','Legacy download must finish before activation');
 }
 await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.locator('[data-command=update-app]').click()]);
}

async function prepareReplacement(page,previous,next,requestedId){
 const retired=previous.find(item=>item.id===requestedId);
 const successors=next.filter(item=>item.replaces?.includes(requestedId));
 assert(retired,'The source catalog must contain the game being replaced');
 assert.equal(successors.length,1,'The new catalog must identify exactly one successor');
 assert(!next.some(item=>item.id===requestedId),'The replaced game must leave the active catalog');
 const saved=await page.evaluate(({id,version})=>{
  localStorage.setItem('playroom.pack-display.v1',JSON.stringify({order:[id],hidden:[],favorites:[id]}));
  const match=new TabletopSession(TabletopCore,id,{packVersion:version,seed:17,players:[{name:'A'},{name:'B'}]});
  const actor=match.current.turn;
  match.act(actor,TabletopCore.availableCommands(match.current,actor)[0]);
  if(match.current.move<1)throw Error('The archive fixture requires a committed move');
  return PlayroomAppBridge.saveLibrary.activateAsync(match,'shell-replaced-pack-save').then(()=>JSON.stringify(match.export()));
 },retired);
 return {retired,successor:successors[0],saved};
}

async function verifyReplacement(page,request,url,{retired,successor,saved},retiresLegacy=false){
 const catalog=await page.evaluate(()=>PlayroomRemotePacks.refresh());
 assert.deepEqual(catalog.packs.find(item=>item.id===successor.id),successor);
 await page.evaluate(async ({id,version})=>{
  // The announcement may cover the hub. The install-all UI is exercised
  // separately; this scenario checks the replacement and its saved state.
  const installed=()=>PlayroomPacks.list().some(item=>item.id===id&&item.version===version&&item.active);
  if(!installed())await PlayroomRemotePacks.install(id,{activate:true});
  if(!installed())throw Error('The successor is not active at its catalog version');
  PlayroomAppBridge.showHub();
 },successor);
 await page.locator(`.favorites-section [data-game="${successor.id}"]`).waitFor();
 assert.equal(await page.locator(`.game-grid [data-game="${retired.id}"]`).count(),0);
 if(retiresLegacy){
  const legacy=await page.evaluate(()=>PlayroomAppBridge.saveLibrary.list().find(row=>row.id==='shell-replaced-pack-save'));
  assert.equal(legacy?.missingPack,true,'The incompatible game remains unavailable without executing its legacy code');
 }else{
  const restored=await page.evaluate(()=>JSON.stringify(PlayroomAppBridge.saveLibrary.open('shell-replaced-pack-save').export()));
  assert.equal(restored,saved,'The old match must still open with its exact original game and version');
 }
 const oldFile=await request.get(new URL('./api/packs/'+retired.url.slice('/api/packs/'.length),url).href);
 assert.equal(oldFile.status(),200);
 assert.equal(digest(await oldFile.body()),retired.sha256);
}

(async()=>{
 const password=process.env.PAGES_SMOKE_PASSWORD;assert(password);let revision='',slowDocuments=false,documentRequests=0;let servedSite=site;
 const server=http.createServer((req,res)=>{
  const pathname=new URL(req.url,'http://localhost').pathname;
  if(!pathname.startsWith('/playroom-preview/')){res.writeHead(404);return res.end();}
  const relative=pathname.slice('/playroom-preview/'.length)||'index.html',file=path.resolve(servedSite,relative);
  if(!file.startsWith(servedSite+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);return res.end();}
  if(relative==='index.html'){documentRequests++;if(slowDocuments)return;}
  res.setHeader('Content-Type',relative.endsWith('.js')?'text/javascript':relative.endsWith('.html')?'text/html; charset=utf-8':relative.endsWith('.webmanifest')?'application/manifest+json':'application/octet-stream');
  res.end(relative==='sw.js'?fs.readFileSync(file,'utf8')+revision:fs.readFileSync(file));
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
 const report={checks:[],errors:[]};
 let retainedSave;
 try{
  browser=await chromium.launch({headless:true,...(process.env.CHROME_BIN?{executablePath:process.env.CHROME_BIN}:{}),args:['--no-sandbox']});
  const ctx=await browser.newContext();await ctx.addInitScript(()=>{if(!localStorage.getItem('playroom.player-profile.v1'))localStorage.setItem('playroom.player-profile.v1',JSON.stringify({version:1,id:'pages-test',name:'Тест',createdAt:1,updatedAt:1}));});
  const decryptCounts=new WeakMap();
  await ctx.exposeBinding('__recordDecrypt',({page})=>decryptCounts.set(page,(decryptCounts.get(page)||0)+1));
  await ctx.addInitScript(()=>{const decrypt=crypto.subtle.decrypt.bind(crypto.subtle);crypto.subtle.decrypt=async(...args)=>{await window.__recordDecrypt();return decrypt(...args);};});
  let page=await ctx.newPage();page.on('pageerror',e=>report.errors.push(e.message));
  const url=process.env.SITE_URL||`http://127.0.0.1:${server.address().port}/playroom-preview/`;
  const reopenAfterWaitingWorker=async()=>{
   const workers=ctx.serviceWorkers();assert(workers.length,'service worker is present');
   const activated=Promise.any(workers.map(worker=>worker.evaluate(()=>new Promise(resolve=>{const waiting=self.registration.waiting;if(!waiting||waiting.state==='activated')return resolve();waiting.addEventListener('statechange',()=>{if(waiting.state==='activated')resolve();});}))));
   await page.close();await activated;page=await ctx.newPage();page.on('pageerror',e=>report.errors.push(e.message));await page.goto(url);
  };
  const response=await ctx.request.get(url);assert.equal(response.status(),200);assert.equal(digest(await response.body()),digest(fs.readFileSync(site+'/index.html')));
  report.checks.push('Published encrypted bytes match build');
  await page.goto(url);await page.locator('#staticrypt-password').waitFor({state:'visible'});
  assert.equal(await page.locator('.game-tile').count(),0);
  await page.locator('#staticrypt-password').fill('wrong-'+crypto.randomUUID());await page.locator('input[type=submit]').click();await page.getByText('Неверный пароль',{exact:true}).waitFor();
  report.checks.push('Wrong password rejected; app absent before login');
  await page.locator('#staticrypt-password').fill(password);await page.locator('input[type=submit]').click();
  await page.waitForFunction(()=>!!globalThis.PlayroomAppBridge);
  if(await page.locator('.packs-empty-hub').count()){
   assert.equal(await page.evaluate(()=>PlayroomInstalledPacks.length),0);
   await page.locator('.packs-empty-hub [data-command=packs]').click();
   await page.locator('[data-pack-install-all]').click();
   await page.locator('[data-pack-install-all]').filter({hasText:'Все игры установлены'}).waitFor({timeout:90000});
   await page.locator('.pack-manager-modal .modal-head [data-command=close-modal]').click();
   report.checks.push('Empty shell installs all games through the native catalog UI');
  }
  await page.locator('.game-tile').first().waitFor();
  assert.equal((decryptCounts.get(page)||0),1);
  const expected=readCatalog(site).packs;
  const ids=await page.locator('.game-tile').evaluateAll(nodes=>nodes.map(n=>n.dataset.game).sort());assert.deepEqual(ids,expected.map(p=>p.id).sort());
  report.checks.push('Inventory matches catalog');
  await page.evaluate(async()=>{await navigator.serviceWorker.ready;});
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  const catalog=await page.evaluate(async()=>await PlayroomRemotePacks.refresh());assert.deepEqual(catalog.packs,expected);
  for(const item of expected){const r=await ctx.request.get(new URL('./api/packs/'+item.url.slice('/api/packs/'.length),url).href);assert.equal(r.status(),200);assert.equal(digest(await r.body()),item.sha256);}
  await page.evaluate(async()=>{const c=PlayroomRemotePacks.current.packs[0];await PlayroomPacks.remove(c.id,c.version);await PlayroomRemotePacks.install(c.id,{activate:true});});
  report.checks.push('Catalog refresh, all file hashes, actual pack removal and reinstall');
  decryptCounts.set(page,0);
  await page.reload();await page.locator('.game-tile').first().waitFor();assert.equal(await page.locator('#staticrypt-password').count(),0);assert.equal((decryptCounts.get(page)||0),0);
  report.checks.push('Reload launches verified plaintext without decryption');
  const forged=await page.evaluate(()=>new Promise(resolve=>{const channel=new MessageChannel();channel.port1.onmessage=e=>{channel.port1.close();resolve(e.data.ok);};navigator.serviceWorker.controller.postMessage({kind:'playroom-store-local-shell',html:'<script>invalid</script>'},[channel.port2]);}));assert.equal(forged,false);
  report.checks.push('Worker rejects HTML that does not match build hash');
  const state=await ctx.storageState({indexedDB:true});assert(state.origins.some(o=>o.localStorage.some(i=>i.name.endsWith(':key')&&i.value!==password)));
  const resumed=await browser.newContext({storageState:state}),again=await resumed.newPage();await again.goto(url);await again.locator('.game-tile').first().waitFor();await resumed.close();
  report.checks.push('Remembered key survives reload and new browser context');
  if(!process.env.SITE_URL){
   const requestsBefore=documentRequests;slowDocuments=true;
   await page.reload({waitUntil:'domcontentloaded',timeout:5000});await page.locator('.game-tile').first().waitFor({timeout:5000});
   assert.equal(documentRequests,requestsBefore);assert.equal((decryptCounts.get(page)||0),0);slowDocuments=false;
   report.checks.push('Slow document network does not delay local launch or request HTML');
   revision='\n// smoke update revision\n';
   await page.evaluate(async()=>{await (await navigator.serviceWorker.ready).update();});
   await page.waitForFunction(async()=>!!(await navigator.serviceWorker.getRegistration()).waiting);
   await reopenAfterWaitingWorker();
   await page.locator('.game-tile').first().waitFor();
   assert.equal((decryptCounts.get(page)||0),0);
   report.checks.push('Same-build worker activation preserves plaintext and remembered key');
   if(process.env.SMOKE_NEXT_SITE){
    const retiresLegacy=process.env.SMOKE_RETIRES_LEGACY==='1';
    const requestedId=process.env.SMOKE_REPLACED_PACK;
    const nextSite=path.resolve(process.env.SMOKE_NEXT_SITE);
    const nextBuild=buildInfo(nextSite),resetEpoch=nextBuild.app.resetDeviceEpoch;
    const nextCatalog=readCatalog(nextSite).packs;
    const replacement=requestedId?await prepareReplacement(page,expected,nextCatalog,requestedId):null;
    if(resetEpoch)await page.evaluate(async()=>{
     localStorage.setItem('playroom.cloud-auth.v1:https://preserved-auth.fixture.invalid','auth-marker');
     localStorage.setItem('playroom.pack-display.v1',JSON.stringify({hidden:['tictactoe'],favorites:['uno']}));
     await PlayroomData.put('playroom.chat-cache.v1:fixture:friend',JSON.stringify({rows:[],cursor:'12'}));
     await new Promise((resolve,reject)=>{
      const tx=PlayroomData.db.transaction('legacy','readwrite');tx.objectStore('legacy').put('old backup','playroom.paused.v1.backup-fixture');
      tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
     });
     for(const name of ['playroom.network-host.v1','playroom.network-client-history.v1'])await new Promise((resolve,reject)=>{
      const request=indexedDB.open(name);request.onupgradeneeded=()=>request.result.createObjectStore('fixture').put('network save','retired');
      request.onsuccess=()=>{request.result.close();resolve();};request.onerror=()=>reject(request.error);
     });
    });
    servedSite=nextSite;revision='';
    await page.evaluate(async()=>{await(await navigator.serviceWorker.ready).update();});
    await page.waitForFunction(async()=>!!(await navigator.serviceWorker.getRegistration()).waiting);
    const sameVersion=JSON.parse(fs.readFileSync(site+'/build-info.json')).app.version===nextBuild.app.version;
    const save=await page.evaluate(async retiresLegacy=>{const session=new TabletopSession(TabletopCore,'tictactoe',{seed:17,players:[{name:'A'},{name:'B'}]});if(retiresLegacy){const actor=session.current.turn;session.act(actor,TabletopCore.availableCommands(session.current,actor)[0]);}await PlayroomAppBridge.saveLibrary.activateAsync(session,'shell-upgrade-save');return JSON.stringify(session.export());},retiresLegacy);
    if(sameVersion){
     await reopenAfterWaitingWorker();
     report.checks.push('Same-version packaging update activates after all app windows close');
    }else{await openUpdates(page);await activateUpdateThroughUi(page);}
    if(resetEpoch)await page.waitForFunction(epoch=>{const state=JSON.parse(localStorage.getItem('playroom.device-release-reset.v1')||'null');return state?.epoch===epoch&&state.phase==='done';},resetEpoch,{timeout:90000});
    await page.locator('.game-tile').first().waitFor();
    assert.equal(await page.evaluate(()=>PlayroomAppVersion),nextBuild.app.version);
    if(resetEpoch){
     const device=await page.evaluate(async()=>({
      packs:PlayroomPacks.list().map(({id,version})=>[id,version]),quarantine:PlayroomPacks.quarantined.length,
      saves:PlayroomAppBridge.saveLibrary.list(),usage:await PlayroomStorageUsage.measure(),
      identity:localStorage.getItem('playroom.cloud-auth.v1:https://preserved-auth.fixture.invalid'),
      chat:JSON.parse(PlayroomData.getItem('playroom.chat-cache.v1:fixture:friend'))?.cursor,
      preferences:localStorage.getItem('playroom.pack-display.v1')
     }));
     assert.deepEqual(device.packs.sort(),nextCatalog.map(({id,version})=>[id,version]).sort());
     assert.deepEqual(device.saves,[]);assert.equal(device.quarantine,0);assert.equal(device.usage.saves,0);assert.equal(device.usage.backups,0);
     assert.equal(device.identity,'auth-marker');assert.equal(device.chat,'12');assert.equal(device.preferences,null);
     report.deviceBytes={app:device.usage.app,packs:device.usage.packs,saves:device.usage.saves,backups:device.usage.backups};
     report.checks.push('Release reset preserves identity and chats, then installs only the verified full current catalog');
     retainedSave=await page.evaluate(async()=>{
      const session=new TabletopSession(TabletopCore,'tictactoe',{seed:29,players:[{name:'A'},{name:'B'}]});
      await PlayroomAppBridge.saveLibrary.activateAsync(session,'shell-upgrade-save');
      return JSON.stringify(session.export());
     });
    }else if(retiresLegacy){
     const target=nextCatalog.find(pack=>pack.id==='tictactoe');
     await page.waitForFunction(version=>PlayroomAppBridge.saveLibrary.list().some(row=>row.id==='shell-upgrade-save'&&row.packVersion===version&&!row.missingPack),target.version);
     const snapshot=await page.evaluate(()=>PlayroomAppBridge.saveLibrary.open('shell-upgrade-save').export());
     const before=JSON.parse(save);
     assert.deepEqual(snapshot.states.map(({data,move,turn})=>({data,move,turn})),before.states.map(({data,move,turn})=>({data,move,turn})));
     retainedSave=JSON.stringify(snapshot);
     report.checks.push('Compatible legacy journal restores the same move on the isolated pack');
    }else{
     assert.equal(await page.evaluate(()=>JSON.stringify(PlayroomAppBridge.saveLibrary.open('shell-upgrade-save').export())),save);
     retainedSave=save;
     report.checks.push('Update retains the exact saved game and installed packs');
    }
    const expectedHash=nextBuild.localShell.sha256;
    await page.waitForFunction(async hash=>{for(const key of await caches.keys()){const r=await(await caches.open(key)).match('./index.html');if(r?.headers.get('X-Playroom-Local-Shell')===hash)return true;}return false;},expectedHash);
    assert.equal((decryptCounts.get(page)||0),1);
    decryptCounts.set(page,0);
    await page.reload();await page.locator('.game-tile').first().waitFor();assert.equal((decryptCounts.get(page)||0),0);
    report.checks.push('Changed build decrypts once, replaces old shell, then launches without decryption');
    if(replacement&&!resetEpoch){
     await verifyReplacement(page,ctx.request,url,replacement,retiresLegacy);
     report.checks.push(retiresLegacy?'Replacement inherits favorites, keeps old pack bytes and blocks incompatible saves':'Replacement inherits favorites and the old match and pack bytes remain available');
    }
   }
  }
  await ctx.setOffline(true);await page.reload();await page.locator('.game-tile').first().waitFor();
  assert.equal((decryptCounts.get(page)||0),0);
  report.checks.push('Offline navigation loads local plaintext without decryption or prompting');
  if(retainedSave!==undefined){
   const reopened=await page.evaluate(()=>JSON.stringify(PlayroomAppBridge.saveLibrary.open('shell-upgrade-save').export()));
   assert.equal(reopened,retainedSave);
   report.checks.push('The saved match also reopens after an offline restart');
  }
  const cacheAudit=await page.evaluate(async()=>{const entries=[];for(const key of await caches.keys())for(const req of await(await caches.open(key)).keys()){const r=await(await caches.open(key)).match(req);if((r.headers.get('content-type')||'').includes('text/html'))entries.push({key,url:req.url,hash:r.headers.get('X-Playroom-Local-Shell'),bytes:(await r.arrayBuffer()).byteLength});}return entries;});
  const localShell=JSON.parse(fs.readFileSync(servedSite+'/build-info.json')).localShell;
  assert.equal(cacheAudit.length,1);assert.equal(cacheAudit[0].hash,localShell.sha256);assert.equal(cacheAudit[0].bytes,localShell.bytes);
  report.localShellBytes=localShell.bytes;report.encryptedHtmlBytes=fs.statSync(servedSite+'/index.html').size;
  report.checks.push('Exactly one HTML cache entry: verified plaintext replaces ciphertext');
  assert.deepEqual(report.errors,[]);report.status='passed';
 }finally{if(browser)await browser.close();server.close();fs.writeFileSync(root+'/'+(process.env.SITE_URL?'production':'local')+'-report.json',JSON.stringify(report,null,2));}
 console.log(JSON.stringify(report));
})().catch(e=>{console.error(e);process.exitCode=1});
