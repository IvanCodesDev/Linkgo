import assert from 'node:assert/strict'
import {JSDOM} from 'jsdom'
import {drivePage} from '../../extension/driveDocument.js'
import {postPage} from '../../extension/communityPost.js'

// Evaluate the exact serializable function that chrome.scripting receives.
// It must work in isolation without any imports or private site APIs.
export function page(t,url,html){
  const dom=new JSDOM(html,{url,runScripts:'outside-only',pretendToBeVisual:true})
  t.after(()=>dom.window.close())
  const w=dom.window,doc=w.document
  Object.defineProperty(w,'crypto',{value:crypto})
  Object.defineProperty(doc,'readyState',{value:'complete'})
  Object.defineProperty(w.HTMLElement.prototype,'innerText',{get(){return this.textContent}})
  w.Element.prototype.getClientRects=function(){return this.hidden?[]:[{}]}
  w.setTimeout=fn=>queueMicrotask(fn)
  w.TextEncoder=TextEncoder
  w.PointerEvent=w.MouseEvent
  w.DataTransfer=class {
    constructor(){
      this.files=[]
      this.items={add:f=>this.files.push(f)}
      this.types=new Map()
    }
    getData(type){return this.types.get(type)}
    setData(type,value){this.types.set(type,value)}
  }
  w.ClipboardEvent=class extends w.Event{
    constructor(type,options){super(type,options);this.clipboardData=options.clipboardData}
  }
  const run=fn=>w.eval('('+fn.toString()+')')
  const platform=url.startsWith('https://alidocs.dingtalk.com/')?'dingtalk':url.startsWith('https://docs.qq.com/')?'tencentdocs':
    url.startsWith('https://stackoverflow.com/')?'stackoverflow':'reddit'
  const handler=run(platform==='tencentdocs'||platform==='dingtalk'?drivePage:postPage)
  return {w,doc,run,call:(action,input={})=>handler(platform,action,input)}
}

export function browser(t,handler,networkTimers=false){
  const storage={},seen=[],tabs=new Map(),old=globalThis.chrome
  let sequence=0,active=0
  const tab=(url,id=++sequence)=>({url,id,windowId:1,status:'complete',active:active===id})
  tabs.set(0,tab('chrome-extension://local/studio',0))
  t.after(()=>{globalThis.chrome=old})
  const timer=globalThis.setTimeout
  t.mock.method(globalThis,'setTimeout',(cb,ms,...rest)=>{
    // Keep Studio's transport deadlines and jsdom timers real, but skip
    // platform delays. A timer turn lets the mock service finish IO.
    if(networkTimers)return timer(cb,[350,450,500,750,1000,1800,2500,3200,4500,16000].includes(ms)?0:ms,...rest)
    queueMicrotask(cb)
    return 1
  })
  globalThis.chrome={
    storage:{local:{
      get:async key=>({[key]:storage[key]}),
      set:async changes=>Object.assign(storage,structuredClone(changes)),
      remove:async key=>{delete storage[key]}
    }},
    tabs:{
      create:async({url})=>{const info=tab(url);tabs.set(info.id,info);return info},
      get:async id=>({...tabs.get(id),active:active===id}),
      query:async args=>args.active?[tabs.get(active)]:[...tabs.values()],
      update:async(id,changes)=>{
        const current=tabs.get(id)
        if(changes.active)active=id
        if(changes.url)current.url=changes.url
        return {...current,active:active===id}
      },
      remove:async id=>tabs.delete(id)
    },
    scripting:{executeScript:async opts=>{
      const {target:{tabId},args:[platform,action,input],func}=opts
      seen.push(action)
      const current=tabs.get(tabId)
      assert.ok(current)
      return [{result:await handler({current,platform,action,input,func,active:tabId===active})}]
    }}
  }
  return {storage,seen,tabs}
}
