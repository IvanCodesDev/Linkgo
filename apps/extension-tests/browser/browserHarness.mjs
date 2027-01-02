// Exercise the actual download in a disposable Chromium profile. No user
// browser, accounts or remote hosts. Even requests outside Playwright's
// interception (e.g. speculative DNS) must not reach the writer sites.
import assert from 'node:assert/strict'
import {randomUUID,createHash,X509Certificate} from 'node:crypto'
import {createServer} from 'node:https'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import selfsigned from 'selfsigned'
import {createRequire} from 'node:module'
import {existsSync,readdirSync} from 'node:fs'
import {mkdtemp,readFile,mkdir,writeFile,rm,rename} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname,resolve,sep} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright-core'

const studio=createRequire(new URL('../../studio/package.json',import.meta.url))
const {build}=await import(pathToFileURL(studio.resolve('vite')).href)
const {unzipSync}=studio('fflate')
const client='http://127.0.0.1:5176/'
// The npm release gate must always use the checked website download.
// A direct fixture run can pin a separate immutable candidate by digest
// while a long-running test is still exercising the previous archive.
const candidate=!process.env.npm_lifecycle_event&&process.env.LINKGO_BROWSER_ARCHIVE
const release=candidate||new URL('../../website/downloads/linkgo-extension.zip',import.meta.url)
// Opt-in only. The normal npm suite always starts with the release.
const previous=!process.env.npm_lifecycle_event&&process.env.LINKGO_UPGRADE_FROM
const bundles=new Map()
function testChromium(){
  if(process.env.LINKGO_CHROMIUM)return process.env.LINKGO_CHROMIUM
  const preferred=chromium.executablePath()
  if(existsSync(preferred))return preferred
  // Reuse an installed full Playwright Chromium in offline workspaces.
  // Never attach to a personal Chrome profile or use a shell-only build.
  const cache=preferred.match(/^(.*[\\/])chromium-\d+([\\/].+)$/)
  if(cache&&existsSync(cache[1])){
    const builds=readdirSync(cache[1]).filter(n=>/^chromium-\d+$/.test(n))
    for(const build of builds.sort((a,b)=>b.localeCompare(a,'en',{numeric:true}))){
      const exe=cache[1]+build+cache[2]
      if(existsSync(exe))return exe
    }
  }
  throw Error('Install the test browser with npm run install:chromium --prefix apps/extension-tests/browser or set LINKGO_CHROMIUM')
}
export async function bundle(name){
  if(!bundles.has(name)){
    const entry=fileURLToPath(new URL(name,import.meta.url))
    const compiled=await build({configFile:false,logLevel:'error',publicDir:false,
      build:{write:false,minify:false,lib:{entry,formats:['iife'],name:'testWriter'}}})
    bundles.set(name,compiled[0].output[0].code)
  }
  return bundles.get(name)
}

async function unpack(dir,older=false){
  const data=await readFile(older?previous:release)
  if(older||candidate)assert.equal(createHash('sha256').update(data).digest('hex'),older?process.env.LINKGO_UPGRADE_SHA256:process.env.LINKGO_BROWSER_SHA256,
    'Unexpected test archive, set LINKGO_BROWSER_SHA256 to the expected lowercase SHA-256')
  const entries=unzipSync(data)
  for(const [name,data] of Object.entries(entries)){
    if(name.endsWith('/'))continue
    const target=resolve(dir,name)
    assert.ok(target.startsWith(dir+sep))
    await mkdir(dirname(target),{recursive:true})
    await writeFile(target,data)
  }
  if(previous)return {hash:createHash('sha256').update(data).digest('hex'),entries}
}

export async function browserWriter(t,primary){
  const {origin,options={},otherSites=[]}=primary
  const routes=new Map()
  const register=(host,config)=>{
    assert.match(host,/^[a-z0-9.-]+$/)
    assert.ok(!routes.has(host),'Duplicate test host '+host)
    routes.set(host,config)
  }
  for(const site of [primary,...otherSites]){
    const {origin,fixture,options={},api,pages,imageHosts=[],apiHosts=[]}=site
    const script=fixture?await bundle(fixture):null
    register(new URL(origin).hostname,{origin,api,pages,options,script})
    for(const host of imageHosts)register(host,{imageOrigin:origin,imagePath:site.imagePath})
    for(const host of apiHosts)register(host,{api,apiOnly:true})
  }
  const root=await mkdtemp(resolve(tmpdir(),'linkgo-browser-'))
  const dir=resolve(root,'extension')
  let browser,child,server
  async function closeBrowser(){
    try{
      if(browser?.isConnected()){
        const session=await browser.newBrowserCDPSession()
        await session.send('Browser.close').catch(()=>{})
        await browser.close()
      }
    }finally{
      if(child?.pid&&child.exitCode===null){
        const closed=once(child,'close')
        await Promise.race([closed,delay(2000,null,{ref:false})])
        if(child.exitCode===null){child.kill();await closed}
      }
    }
  }
  t.after(async()=>{
    try{await closeBrowser()}
    finally{
      server?.close()
      server?.closeAllConnections()
      await rm(root,{force:true,recursive:true,maxRetries:4})
    }
  })
  let before=await unpack(dir,!!previous)
  if(previous)t.after(()=>assert.equal(!!before,false,'The upgrade fixture must call restart()'))
  // Extension-created background tabs can navigate before a DevTools
  // target attaches. Route them to loopback even for that first request.
  const hostname=new URL(origin).hostname
  const hosts=[...routes.keys()]
  const {private:key,cert}=await selfsigned.generate([{name:'commonName',value:hostname}])
  const spki=new X509Certificate(cert).publicKey.export({type:'spki',format:'der'})
  const pin=createHash('sha256').update(spki).digest('base64')
  const errors=[],events=[],visits=[],images=new Map()
  server=createServer({key,cert},(req,res)=>{
    const host=req.headers.host
    if(!hosts.includes(host))return res.writeHead(403).end()
    const url=new URL(req.url,'https://'+host)
    const reply=(type,body,status=200,headers={})=>res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store',...headers}).end(body)
    if(url.hostname!==host||url.protocol!=='https:')return res.writeHead(403).end()
    const {imageOrigin,imagePath,script,options,api,pages,apiOnly}=routes.get(host)
    if(imageOrigin){
      const path=imagePath?imagePath(url.pathname):url.pathname
      if(req.method!=='GET'||!images.has(path))return res.writeHead(404).end()
      return reply('image/png',images.get(path),200,{'Access-Control-Allow-Origin':imageOrigin})
    }
    if(script&&url.pathname==='/writer.js')return reply('application/javascript',script)
    if(!apiOnly&&images.has(url.pathname))return reply('image/png',images.get(url.pathname))
    if(api&&req.headers['sec-fetch-dest']==='empty'){
      const chunks=[]
      req.on('data',chunk=>chunks.push(chunk))
      req.on('end',async()=>{
        try{
          const request={url,method:req.method,headers:req.headers,body:Buffer.concat(chunks)}
          const r=await api(request)
          if(!r)return res.writeHead(404).end()
          // No headers or body until the local caller aborts. The test
          // cleanup also closes lingering sockets after an assertion fails.
          if(r.stall)return
          if(r.disconnect)return res.destroy()
          if(r.partial){
            res.writeHead(200,{'Content-Type':'application/json','Content-Length':'256'})
            res.write('{"success":',()=>res.destroy())
            return
          }
          reply(r.type||'application/json',r.text??JSON.stringify(r.json??{}),r.status,r.headers)
        }catch(error){
          errors.push(error.stack||error.message)
          res.writeHead(500).end()
        }
      })
      return
    }
    if(apiOnly)return res.writeHead(404).end()
    const html=pages(url)
    if(!html)return res.writeHead(404).end()
    if(req.headers['sec-fetch-dest']==='document')visits.push(url.pathname+url.search)
    reply('text/html; charset=utf-8','<!doctype html><meta charset="utf-8"><script>window.options='+JSON.stringify(options)+'</script>'+html)
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  async function launch(){
    // Playwright's normal launch forces every tab to look focused. Attach
    // only to this test process, without overriding document.visibilityState.
    child=spawn(testChromium(),[
      '--headless','--no-first-run','--no-default-browser-check','--user-data-dir='+resolve(root,'profile'),
      '--remote-debugging-port=0','--remote-debugging-address=127.0.0.1',
      '--disable-extensions-except='+dir,'--load-extension='+dir,
      '--disable-background-networking','--no-proxy-server','--ignore-certificate-errors-spki-list='+pin,
      '--host-resolver-rules='+hosts.map(host=>'MAP '+host+' 127.0.0.1:'+server.address().port).join(',')+',MAP * ~NOTFOUND',
      ...(options.throttle?[]:['--disable-background-timer-throttling']),'about:blank'
    ],{windowsHide:true,stdio:['ignore','ignore','pipe']})
    const endpoint=await new Promise((resolve,reject)=>{
      child.once('error',reject)
      child.once('exit',()=>reject(Error('Test Chromium exited before startup')))
      const timer=setTimeout(()=>reject(Error('Test Chromium did not start')),15000)
      timer.unref()
      let stderr=''
      child.stderr.on('data',data=>{
        stderr=(stderr+data).slice(-4096)
        const address=stderr.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+)\s/)
        if(address){clearTimeout(timer);resolve(address[1])}
      })
    })
    // A restored target can disappear during CDP discovery even after the
    // socket connects. Reattach only to this live process, before open().
    // Never restart a writer, repeat a test body or replay a delivery here.
    const connect=()=>chromium.connectOverCDP(endpoint,{noDefaults:true,isLocal:true})
    try{browser=await connect()}
    catch(error){
      if(error.name!=='TimeoutError'||child.exitCode!==null||child.killed)throw error
      console.warn('Reattaching to the same test Chromium after a CDP timeout')
      browser=await connect()
    }
    if(process.env.LINKGO_TRACE)console.log('Chromium',browser.version())
    const [context]=browser.contexts()
    context.on('weberror',e=>errors.push(e.error().message))
    context.on('console',message=>{
      if(message.text().startsWith('writer:'))events.push(JSON.parse(message.text().slice(7)))
    })
    if(process.env.LINKGO_TRACE)context.on('requestfailed',req=>{
      if(req.url().startsWith(origin+'/'))console.log(req.url(),req.failure()?.errorText)
    })
    return context
  }
  let context=await launch(),page
  const manifest=JSON.parse(await readFile(resolve(dir,'manifest.json'),'utf8'))
  const predicate=worker=>worker.url().endsWith('/'+manifest.background.service_worker)
  const worker=context.serviceWorkers().find(predicate)??await context.waitForEvent('serviceworker',{predicate,timeout:10000})
  const id=new URL(worker.url()).host
  const send=message=>page.evaluate(({id,message})=>chrome.runtime.sendMessage(id,message),{id,message})
  async function open(url){
    // A restarted Chromium may still be restoring an inactive startup tab.
    // Open the saved task as a user would, in a fresh foreground page.
    page=url?await context.newPage():context.pages()[0]??await context.newPage()
    // Keep interception out of all writer tabs, including their API requests.
    // A bundled workbench has no external test client at all.
    if(!options.bundled)await page.route(client,route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Local studio</title>'}))
    await page.goto(url??(options.bundled?'chrome-extension://'+id+'/index.html':client))
    // Wait for listener registration with a read-only probe. Never repeat
    // a deliveryStart if the worker disconnects.
    for(let i=0;;i++){
      try{
        const status=await send({type:'deliveryStatus',platform:'infoq',taskId:'readiness-probe'})
        if(status?.unknown)break
      }catch(error){if(i===39)throw error}
      if(i===39)throw Error('LinkGo did not accept the status probe')
      await delay(150)
    }
  }
  await open()
  async function restart(){
    // Reopen an existing task using the same disposable profile. Keep the
    // local writers running so we can detect accidental resubmissions.
    const url=page.url()
    assert.ok(options.bundled?url.startsWith('chrome-extension://'+id+'/index.html#task/'):url===client)
    await closeBrowser()
    let changed
    if(before){
      // Only swap this test's own freshly unpacked directory. No old
      // chunks can accidentally satisfy a request from the new editor.
      assert.equal(dirname(dir),root)
      await rename(dir,resolve(root,'previous-extension'))
      const after=await unpack(dir)
      assert.notEqual(after.hash,before.hash,'Reopening the same package is not an upgrade')
      const next=JSON.parse(new TextDecoder().decode(after.entries['manifest.json']))
      assert.ok(next.key&&next.key===manifest.key,'The extension identity must be preserved')
      const name=Object.keys(after.entries).find(file=>/^[\w-]+\.m?js$/.test(file)&&
        before.entries[file]&&!Buffer.from(before.entries[file]).equals(after.entries[file]))
      assert.ok(name,'Expected an updated adapter in the new archive')
      changed={name,hash:createHash('sha256').update(after.entries[name]).digest('hex')}
      t.diagnostic('Package upgrade '+before.hash+' -> '+after.hash+' / '+name)
      before=undefined
    }
    context=await launch()
    await open(url)
    if(changed){
      const next=context.serviceWorkers().find(w=>new URL(w.url()).host===id)
      assert.ok(next,'Expected the original extension ID after replacing the download')
      const actual=await next.evaluate(async name=>{
        const response=await fetch(chrome.runtime.getURL(name),{cache:'no-store'})
        const bytes=await crypto.subtle.digest('SHA-256',await response.arrayBuffer())
        return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
      },changed.name)
      assert.equal(actual,changed.hash,'Restarted Chromium must load the new adapter')
    }
    await page.bringToFront()
    await page.waitForFunction(()=>document.visibilityState==='visible',null,{polling:100,timeout:5000})
    return page
  }
  // Give every image a unique pixel width so the fixture can detect
  // swapped files independently of what the extension reports.
  const pictures=await page.evaluate(()=>Array.from({length:16},(_,index)=>{
    const canvas=document.createElement('canvas')
    canvas.width=128+index
    canvas.height=120
    const c=canvas.getContext('2d')
    c.fillStyle='rgb('+index*15+',120,160)'
    c.fillRect(0,0,canvas.width,canvas.height)
    return {marker:'picture-'+index,source:canvas.toDataURL()}
  }))
  pictures.forEach(({source},i)=>images.set('/image-'+i+'.png',Buffer.from(source.split(',')[1],'base64')))
  async function deliver(article,timeout=90000){
    const {platform,taskId=randomUUID()}=article
    const channel=platform==='wechat'?'wechat':'delivery'
    const start=await send({type:channel+'Start',taskId,...article})
    assert.equal(start?.accepted,true,JSON.stringify(start))
    const end=Date.now()+timeout
    let status,last
    do{
      await delay(250)
      status=await send({type:channel+'Status',platform,taskId})
      assert.deepEqual(errors,[])
      assert.ok(!status?.error,JSON.stringify(status))
      if(process.env.LINKGO_TRACE&&last!==status?.progress?.label){
        last=status?.progress?.label
        console.log(platform,last,events.at(-1)?.upload)
      }
      if(status?.result)return status.result
    }while(Date.now()<end)
    assert.fail(JSON.stringify({status,visits,events:events.slice(-3)}))
  }
  return {send,deliver,pictures,events,visits,restart,get context(){return context},get page(){return page},assertHealthy:()=>assert.deepEqual(errors,[])}
}
