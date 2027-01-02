// Exercise the extracted archive on ephemeral loopback ports. No live accounts.
import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'
import {once} from 'node:events'
import {resolve,sep} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'

const root=pathToFileURL(resolve(process.argv[2])+sep)
const runtime=new URL('scripts/serve-release.mjs',root)
const {loadAssets,localServer}=await import(existsSync(runtime)?runtime:new URL('scripts/serve-beta.mjs',root))
const manifest=JSON.parse(readFileSync(new URL('assets.json',root),'utf8'))
const plugin=new URL('apps/obsidian/linkgo/',root)
const legacy=process.argv.includes('--legacy')
if(!legacy){
  assert.equal(JSON.parse(readFileSync(new URL('manifest.json',plugin),'utf8')).id,'linkgo')
  const css=readFileSync(new URL('styles.css',plugin),'utf8')
  assert.ok(readFileSync(new URL('main.js',plugin),'utf8').includes('linkgo-entry'))
  assert.match(css,/\.linkgo-entry::before/)
  const icons=[...css.matchAll(/\.lg-icon\[data-platform="([a-z0-9]+)"\] \{ background-image:url\(data:image\//g)]
  // The desktop plugin can send to every target except its own vault.
  const platforms=JSON.parse(readFileSync(new URL('apps/extension/notionPlatforms.json',root),'utf8'))
  const online=platforms.map(([id])=>id).filter(id=>id!=='obsidian')
  assert.deepEqual(icons.map(match=>match[1]).sort(),online.sort())
}
const extension=JSON.parse(readFileSync(new URL('apps/extension/manifest.json',root),'utf8'))
assert.equal(manifest.version,extension.version)
const display=manifest.version_name??manifest.version
assert.equal(display,extension.version_name??extension.version)
assert.ok(readFileSync(new URL('使用说明.txt',root),'utf8').includes('LinkGo '+display))
let checked=0
for(const app of ['studio','website']){
  const base=new URL('apps/'+app+'/dist/',root)
  const assets=loadAssets(base,manifest[app])
  assert.throws(()=>loadAssets(base,{'index.html':'bad'}),/校验失败/)
  assert.throws(()=>loadAssets(base,{'missing-test.js':'bad'}),/完整解压/)
  assert.throws(()=>loadAssets(base,{'../index.html':'bad'}),/路径无效/)
  const server=localServer(assets,app==='studio',{})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const origin='http://127.0.0.1:'+server.address().port
  const get=(path,options)=>fetch(origin+path,options)
  try{
    for(const [name,digest] of Object.entries(manifest[app])){
      const response=await get('/'+name.replace(/index\.html$/,''))
      assert.equal(response.status,200,name)
      if(/\.jpe?g$/.test(name))assert.equal(response.headers.get('content-type'),'image/jpeg',name)
      assert.equal(createHash('sha256').update(new Uint8Array(await response.arrayBuffer())).digest('hex'),digest,name)
      checked++
    }
    const html=await (await get('/?from=release')).text()
    for(const [,url] of html.matchAll(/(?:src|href)="(\/[^"#?]*)"/g)){
      assert.equal((await get(url,{method:'HEAD'})).status,200,url)
    }
    for(const name of ['/.env','/scripts/serve-release.mjs','/scripts/serve-beta.mjs','/assets.json','/complex-check.html','/%2e%2e%2fpackage.json'])
      assert.equal((await get(name)).status,404,name)
    assert.equal((await get('/',{method:'POST'})).status,405)
    if(app==='studio'&&!legacy){
      const {request}=await import('node:http')
      const ping=await new Promise((resolve,reject)=>{
        const req=request(origin+'/_linkgo/obsidian',{method:'POST',headers:{'X-LinkGo-Obsidian':'ping'}},async res=>{
          let body=''
          for await(const chunk of res)body+=chunk
          resolve([res.statusCode,body])
        })
        req.on('error',reject)
        req.end()
      })
      assert.deepEqual(ping,[200,'LinkGo Obsidian 1'])
    }
    if(app==='studio'){
      for(const route of ['article-image','notion-image']){
        const request={method:'POST',headers:{'content-type':'application/json'},body:'{}'}
        assert.equal((await get('/_linkgo/'+route,request)).status,403)
        request.headers.origin=origin
        assert.equal((await get('/_linkgo/'+route,request)).status,400)
      }
      assert.equal((await get('/_linkgo/feishu/session')).status,403)
    }else{
      assert.equal((await get('/install',{redirect:'manual'})).status,308)
      if(!legacy){
        const guide=await (await get('/install/')).text()
        const digest=manifest.website['downloads/linkgo-extension.zip']
        const key=manifest.version+'-'+digest.slice(0,12)
        for(const suffix of ['zip','sha256']){
          const path='downloads/linkgo-extension.'+suffix+'?v='+key
          assert.ok(guide.includes('href="../'+path+'"'),path)
          const response=await get('/'+path)
          assert.equal(response.status,200,path)
          if(suffix==='zip'){
            assert.equal(response.headers.get('content-type'),'application/zip')
            assert.equal(createHash('sha256').update(new Uint8Array(await response.arrayBuffer())).digest('hex'),digest)
          }else{
            assert.match(response.headers.get('content-type'),/^text\/plain/)
            assert.equal((await response.text()).trim(),digest+'  linkgo-extension.zip')
          }
        }
      }
      assert.equal((await get('/_linkgo/feishu/session')).status,404)
    }
  }finally{
    server.close()
    server.closeAllConnections()
  }
}
console.log('Release smoke OK |',display,'|',checked,'HTTP resources')
