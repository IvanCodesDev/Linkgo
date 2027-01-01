// Run the actual Studio serializer and durable worker with simulated
// first-party pages. No profile, network, credentials or real drafts.
import {after} from 'node:test'
import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {IDBFactory} from 'fake-indexeddb'
import {hooks} from './studioHooks.mjs'
import {page,browser} from './draftHarness.mjs'
import {techDraft} from '../../extension/techDraft.js'
import {readTechAccount} from '../../extension/techAccount.js'
import {techRequest} from '../../extension/techRequest.js'
import {modelscopeContent} from '../../extension/modelscopeContent.js'
import {startDelivery,deliveryStatus} from '../../extension/deliveryJobs.js'
import {articleReceipt} from '../../extension/deliveryIntegrity.mjs'
import {techSites} from '../../extension/techSites.mjs'

const dom=new JSDOM('',{url:'http://127.0.0.1:5176/',pretendToBeVisual:true})
after(()=>{hooks.deregister();dom.window.close()})
for(const key of ['window','document','location','Node','NodeFilter','HTMLElement','Element','CustomEvent','DOMParser','HTMLImageElement','HTMLAnchorElement'])
  globalThis[key]=dom.window[key]
globalThis.indexedDB=new IDBFactory()
globalThis.FileReader=class{
  async readAsDataURL(blob){
    this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
    this.onload()
  }
}
const {renderMarkdown}=await import('../../studio/src/markdown.ts')
const title='用图表复核一次群体采样'
const intro='研究简介与第一段完全不同'
const pic='/_linkgo/files/image/212'
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const gif='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
const markdown=[
  '## 目标','第一段 **中文**、英文、🌱，行内变量 $x$ 和 [站点](https://example.org/notes)。',
  '![首张]('+pic+')','1. 观察空格\n   - 子项\n2. 不漏字','> 注意核对首图和表格',
  '| 记录 | 数值 | 备注 |\n| --- | ---: | --- |\n| 甲 | 0 | |\n| 乙 | 8 | ![重复]('+pic+') |',
  '~~~python\nif x < 5:\n    print("END &")\n~~~','$$\n\\frac{1}{2}\n$$','最后一段保留 0，END。'
].join('\n\n')
const platforms=['cnblogs','modelscope','aistudio']
const ids={cnblogs:'12045',modelscope:'703412',aistudio:'8899'}
const addresses={cnblogs:'https://i.cnblogs.com/posts/edit;postId=12045',
  modelscope:'https://www.modelscope.cn/posts/edit/703412',aistudio:'https://aistudio.baidu.com/blog/edit/8899'}
const urls={cnblogs:'https://img2024.cnblogs.com/blog/23/1.png',
  modelscope:'https://resources.modelscope.cn/race/image/22.png',aistudio:'https://ai-studio-static-online.cdn.bcebos.com/21.png'}
const model=Data=>({Code:200,Success:true,Data})
const ai=result=>({errorCode:0,result})
const owner=(platform,id)=>platform==='cnblogs'?{postType:1,blogId:id,isMarkdown:true,postBody:''}:
  platform==='modelscope'?model({Id:id}):ai({id})
const saveRoute={cnblogs:'/api/posts',modelscope:'/api/v1/articles',aistudio:'/llm/blogs/draft/save'}
const readRoute={cnblogs:'/api/posts/',modelscope:'/api/v1/articles/console/',aistudio:'/llm/blogs/draft/'}

function simulate(t,target){
  const targets=Array.isArray(target)?target:[target]
  const byPlatform=Object.fromEntries(targets.map(name=>
    [name,{owner:101,permission:true,saves:0,reads:0,uploads:0,requests:[],identity:0}]))
  const tabs=new Map()
  const network=globalThis.fetch
  t.mock.method(globalThis,'fetch',(resource,...args)=>{
    const remote=Object.values(byPlatform).find(item=>item.remote?.path===resource)?.remote
    if(remote)return network(remote.reads++?gif:png,...args)
    assert.match(String(resource),/^data:image\//)
    return network(resource,...args)
  })
  const runtime=browser(t,async({current,func,action,input,platform:arg,active})=>{
    assert.equal(active,false)
    const platform=targets.find(name=>current.url===techSites[name].origin+techSites[name].home)
    assert.ok(platform,current.url)
    const site=techSites[platform],id=ids[platform],url=urls[platform],state=byPlatform[platform]
    if(!tabs.has(current.id)){
      const view=page(t,current.url,'<main>Editor</main>')
      tabs.set(current.id,view)
      const {w}=view
      w.AbortSignal=AbortSignal
      if(state.decode)w.createImageBitmap=state.decode
      w.document.cookie='csrf_token=local-only'
      w.document.cookie='xsrf=local-xsrf'
      w.document.cookie='XSRF-TOKEN=blog-xsrf'
      w.fetch=async(address,options)=>{
        const {origin,pathname}=new URL(address)
        const {method='GET',headers,body}=options
        const ok=(data,status=200)=>state.wire?
          new Response(state.wire(data,{pathname,method}),{status,headers:{'Content-Type':'application/json'}}):
          Response.json(data,pathname===saveRoute[platform]&&state.saveResponse||{status})
        const uploaded=()=>state.images?.[state.uploads-1]??url
        const req={origin,pathname,method,credentials:options.credentials,headers}
        state.requests.push(req)
        state.onRequest?.(req)
        const intercepted=state.intercept?.(req)
        if(intercepted)return intercepted
        if(pathname===site.account&&method==='GET'){
          state.identity++
          if(state.guest)return ok({},401)
          if(state.accountStatus)return ok({},state.accountStatus)
          return ok(owner(platform,state.switch&&state.identity>1?202:state.owner))
        }
        if(pathname==='/llm/blogs/user/permission'&&method==='GET')return ok(ai({userCreateBlog:state.permission}),state.permissionStatus)
        if(pathname==='/api/v1/rm/uploadUrl'&&method==='POST'){
          state.imageRequest=JSON.parse(body)
          const slot=state.repeatGrant?1:state.uploads+1
          return ok(model({UploadUrl:state.badUpload||'https://unit.oss-cn-hangzhou.aliyuncs.com/upload/'+slot+'?signature=never-persist-'+state.uploads}))
        }
        if(/^\/upload\/\d+$/.test(pathname)&&method==='PUT'){
          state.uploads++
          if(state.failImage===state.uploads)return ok({},503)
          return ok({})
        }
        if(pathname==='/api/v1/rm/downloadUrl'&&method==='POST'){
          state.imageRead=JSON.parse(body)
          return ok(model({DownloadUrl:uploaded()+'?signature=remove-me'}))
        }
        if(['/llm/storage/upload/image','/v2/images/cors-upload'].includes(pathname)&&method==='POST'){
          state.uploads++
          if(state.failImage===state.uploads)return ok({},503)
          state.file=body.get(platform==='cnblogs'?'image':'file')
          return ok(platform==='cnblogs'?{success:true,url:uploaded()}:ai(uploaded()))
        }
        if(pathname===saveRoute[platform]&&method==='POST'){
          state.saves++
          state.form=platform==='modelscope'?Object.fromEntries(body.entries()):JSON.parse(body)
          if(state.reject)return ok({},state.reject)
          if(state.timeout)throw Error('network timeout')
          if(state.missingId)return ok({})
          return ok(platform==='modelscope'?model({Id:+id}):platform==='cnblogs'?{id:+id}:ai({blogId:+id}))
        }
        if(pathname===readRoute[platform]+id&&method==='GET'){
          state.reads++
          const f=state.form
          if(state.stale||state.delay>=state.reads)return ok({},503)
          if(state.readLogin)return ok({},401)
          let content=state.wrongBody?'丢字':f.ContentDraft??f.content??f.postBody
          if(state.onRead)content=state.onRead(content,state.reads)
          const returned=state.otherId?'1234567':id
          const summary=state.generated||state.summaryDelay>=state.reads?'正文开头':f.description??f.Description
          const cover=state.changedCover?'https://example.org/another.png':f.coverUrl??f.ImageUrl
          if(platform==='cnblogs')return ok({id:+returned,title:f.title,postBody:content,isMarkdown:true,
            isDraft:true,isPublished:!!state.published,description:summary})
          if(platform==='modelscope')return ok(model({Articles:[{Id:+returned,Title:f.Title,ContentDraft:content,ImageUrl:cover,Desc:summary}]}))
          return ok(ai({blogId:+returned,title:f.title,content,coverUrl:cover}))
        }
        state.unexpected=req
        throw Error('unexpected request')
      }
    }
    assert.ok(func===techRequest||func===modelscopeContent||func===readTechAccount)
    if(func===techRequest&&action==='image')state.onImage?.(input.data)
    const result=await tabs.get(current.id).run(func)(arg,action,input)
    return structuredClone(result)
  },true)
  const sent=[]
  const adapter=async(msg,report,checkpoint)=>articleReceipt(msg,await techDraft(msg,report,checkpoint))
  window.chrome={runtime:{sendMessage(_,message,reply){
    if(message.type==='capabilities')return reply({platforms:targets,articleExcerpt:true,deliveryJobs:true,quietDelivery:true})
    if(message.type==='deliveryStart'){
      sent.push(message)
      return startDelivery(structuredClone(message),location.origin,adapter,{waitForResult:true})
        .then(()=>reply(),err=>reply({error:err.message}))
    }
    assert.equal(message.type,'deliveryStatus')
    return deliveryStatus(message,location.origin).then(value=>{
      // Older Studio pages may only have recorded the error, while the
      // background worker still owns the durable draft ID and digest.
      if(byPlatform[message.platform].dropId&&value.result?.hasDraftId){
        const {hasDraftId,...result}=value.result
        return reply({...value,result})
      }
      reply(value)
    })
  }}}
  return {state:byPlatform[targets[0]],byPlatform,sent,...runtime}
}

function doc(platform){
  const id=crypto.randomUUID()
  const article={id,title,excerpt:intro,body:renderMarkdown(markdown,new Map()),markdown,targets:[platform],cover:pic}
  return {id,created:Date.now(),article}
}
function tags(tree,tag,all=[]){
  if(!Array.isArray(tree))return all
  if(tree[0]===tag)all.push(tree)
  for(const child of tree.slice(2))tags(child,tag,all)
  return all
}

export {simulate,doc,tags,platforms,ids,addresses,urls,owner,readRoute,saveRoute,pic,png,gif,title,intro}
