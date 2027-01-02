// Runtime for the prebuilt local release. Only serve files listed by the packager.
import {createServer} from 'node:http'
import {once} from 'node:events'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {extname} from 'node:path'
import sourceImages from '../apps/studio/scripts/sourceImages.mjs'
import {createBroker} from '../apps/studio/scripts/feishuAuth.mjs'
import {endpoint,obsidianInbox} from '../apps/studio/scripts/obsidian.mjs'

const mime={
  '.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8',
  '.js':'text/javascript; charset=utf-8','.json':'application/json',
  '.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml','.webp':'image/webp','.ico':'image/x-icon','.zip':'application/zip',
  '.mp4':'video/mp4','.woff2':'font/woff2','.txt':'text/plain; charset=utf-8','.sha256':'text/plain; charset=utf-8',
}

export function loadAssets(root,files){
  const assets=new Map()
  for(const [name,hash] of Object.entries(files)){
    if(!/^[\w./-]+$/.test(name)||name.startsWith('/')||name.includes('..')||!mime[extname(name)])
      throw Error('安装包资源路径无效')
    let bytes
    try{bytes=readFileSync(new URL(name,root))}
    catch{throw Error('缺少或无法读取 '+name+'，请完整解压安装包')}
    if(createHash('sha256').update(bytes).digest('hex')!==hash)throw Error('文件校验失败，请重新解压 '+name)
    assets.set('/'+name,bytes)
  }
  if(!assets.has('/index.html'))throw Error('安装包缺少首页')
  return assets
}

export function localServer(assets,studio,env=process.env){
  const routes=new Map()
  if(studio)routes.set(endpoint,obsidianInbox())
  if(studio)sourceImages.configureServer({middlewares:{use:(path,fn)=>routes.set(path,fn)}})
  const broker=studio&&createBroker({env})
  return createServer(async(req,res)=>{
    const fail=code=>{res.statusCode=code;res.end()}
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Cache-Control','no-cache')
    const host=req.headers.host,port=req.socket.localPort
    if(host!=='127.0.0.1:'+port&&host!=='localhost:'+port)return fail(403)
    const path=req.url.split('?')[0]
    try{
      if(routes.has(path))return await routes.get(path)(req,res)
      if(broker&&path.startsWith('/_linkgo/feishu/'))return await broker(req,res,()=>fail(404))
      if(!['GET','HEAD'].includes(req.method))return fail(405)
      if(assets.has(path+'/index.html')){
        res.writeHead(308,{Location:path+'/'})
        return res.end()
      }
      const file=path.endsWith('/')?path+'index.html':path
      const bytes=assets.get(file)
      if(!bytes)return fail(404)
      res.setHeader('Content-Type',mime[extname(file)])
      res.setHeader('Content-Length',bytes.length)
      res.end(req.method==='HEAD'?undefined:bytes)
    }catch{fail(500)}
  })
}

export async function startRelease(root=new URL('../',import.meta.url)){
  let manifest
  try{manifest=JSON.parse(readFileSync(new URL('assets.json',root),'utf8'))}
  catch{throw Error('缺少有效的 assets.json，请完整解压安装包')}
  const servers=[]
  try{
    for(const [app,port] of [['website',5173],['studio',5176]]){
      const assets=loadAssets(new URL('apps/'+app+'/dist/',root),manifest[app])
      const server=localServer(assets,app==='studio')
      server.listen(port,'127.0.0.1')
      await once(server,'listening')
      servers.push(server)
    }
    console.log('LinkGo '+(manifest.version_name??manifest.version)+'\n文章编辑器 http://127.0.0.1:5176/\n安装指南 http://127.0.0.1:5173/install/\n按 Ctrl+C 退出')
  }catch(error){
    for(const server of servers)server.close()
    throw error
  }
}

if(import.meta.main)startRelease().catch(error=>{
  console.error(error.code==='EADDRINUSE'?'本地端口 '+error.port+' 已被占用，请先关闭正在运行的服务':error.message)
  process.exitCode=1
})
