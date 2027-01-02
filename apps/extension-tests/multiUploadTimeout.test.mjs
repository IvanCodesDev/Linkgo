import test from 'node:test'
import assert from 'node:assert/strict'
import {aliyunDraft} from '../extension/aliyunDraft.js'
import {baijiahaoDraft} from '../extension/baijiahaoDraft.js'
import {columnDraft} from '../extension/columnDraft.js'
import {communityDraft} from '../extension/communityDraft.js'
import {csdnDraft} from '../extension/csdn.js'
import {withUploadTab} from '../extension/draftTabs.js'
import {googleForumDraft} from '../extension/googleForum.js'
import {huaweiDeveloperDraft} from '../extension/huaweiDeveloperDraft.js'
import {huaweiDraft} from '../extension/huaweiDraft.js'
import {mediaDraft} from '../extension/mediaDraft.js'
import {oschinaDraft} from '../extension/oschinaDraft.js'
import {primebotDraft} from '../extension/primebotDraft.js'
import {techDraft} from '../extension/techDraft.js'
import {toutiaoDraft} from '../extension/toutiaoDraft.js'
import {imageDigest} from '../extension/uploadCache.js'
import {wechatDraft} from '../extension/wechat.js'
import {yuqueDraft} from '../extension/yuque.js'

const adapters={
  csdn:csdnDraft,wechat:wechatDraft,aliyun:aliyunDraft,huawei:huaweiDraft,huaweidev:huaweiDeveloperDraft,
  primebot:primebotDraft,oschina:oschinaDraft,'51cto':(article,report)=>communityDraft(article,report),
  cnblogs:techDraft,modelscope:techDraft,aistudio:techDraft,bilibili:columnDraft,sohu:mediaDraft,
  googledev:googleForumDraft,baijiahao:baijiahaoDraft,toutiao:toutiaoDraft,yuque:yuqueDraft
}
const pictures=[1,2,3,4,5,6,7]
const images=pictures.map(i=>({marker:'linkgoasset'+String(i).repeat(32),source:'data:image/png;base64,'+btoa(String(i))}))
const html='<p>正文</p>'+images.map(item=>'<p><img src="'+item.marker+'"></p>').join('')
const markdown='正文\n\n'+images.map(item=>'![示例]('+item.marker+')').join('\n\n')
const hosts={'51cto':'51cto.com',cnblogs:'cnblogs.com',modelscope:'modelscope.cn',aistudio:'bcebos.com',csdn:'csdnimg.cn'}

// Exercise the real adapters and worker clocks. A late fifth reply must not
// affect the new tab. Stop at the save boundary with an explicit refusal so
// a mistaken replay of either the body or document creation is observable.
async function exercise(t,platform,mode){
  const pages=[],removed=[],uploads=[],writes=[],calls=[],created=[],storage={}
  const late=Promise.withResolvers()
  const delay=globalThis.setTimeout
  const start=Date.now()
  if(mode==='expired')t.mock.method(Date,'now',()=>start+(pages.length>1?70000:0))
  t.mock.method(globalThis,'setTimeout',(fn,ms)=>ms>=2000?delay(fn,4):queueMicrotask(fn))
  t.mock.method(AbortSignal,'timeout',()=>{
    const controller=new AbortController()
    setImmediate(()=>controller.abort())
    return controller.signal
  })
  globalThis.FileReader=class{
    async readAsDataURL(blob){
      this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onload()
    }
  }
  globalThis.chrome={
    storage:{local:{
      async get(){return structuredClone(storage)},
      async set(value){Object.assign(storage,structuredClone(value))},
      async remove(key){delete storage[key]}
    }},
    tabs:{
      async create({url,active}){
        const id=pages.length+1
        if(url==='https://mp.weixin.qq.com/')url+='cgi-bin/home?token='+(87+id)
        const tab={id,url,active,status:'complete'}
        pages.push(tab)
        return {...tab}
      },
      async get(id){return {...pages[id-1]}},
      async update(id,options){Object.assign(pages[id-1],options)},
      async query(){return []},
      async remove(id){
        removed.push(id)
        if(mode==='close')throw Error('无法关闭标签页')
        late.resolve([{documentId:'page-1',result:{url:'https://cdn.example/obsolete.png'}}])
      }
    },
    scripting:{async executeScript({func,args=[],target:{tabId}}){
      const name=func.name
      const action=name==='readTechAccount'?'author':name==='techRequest'||name==='columnPage'?args[1]:
        name==='uploadImage'?args[0]===null?'identity':'image':name==='uploadCto'?'image':
        name==='saveArticle'?'save':name==='readCtoBlock'?'block':name==='inspectEditor'?'editor':
        name==='modelscopeContent'?'convert':name==='prepareToutiaoHtml'?'layout':args[0]||'home'
      calls.push([tabId,action])
      const reply=result=>[{documentId:'page-'+tabId,result}]
      const account=mode==='unknown'?undefined:mode==='switch'&&tabId>1?'456':'123'
      switch(action){
        case 'home':return reply(pages[tabId-1].url)
        case 'identity':return reply(account)
        case 'block':return reply(null)
        case 'editor':return reply(true)
        case 'author':return reply({account:platform==='cnblogs'?{blogApp:account}:platform==='modelscope'?
          {Code:200,Success:true,Data:{User:{UserName:account}}}:{errorCode:0,result:{userName:account}}})
        case 'permission':return reply({allowed:true})
        case 'account':case 'session':case 'ready':
          return reply({account,ready:true,id:account,uid:account,localAuthor:'studio',canWrite:true,canOpen:true})
        case 'folders':return reply({uid:account,folders:[{id:'15'}],routes:{}})
        case 'create':created.push(tabId);return reply({id:'1257'})
        case 'empty':return reply({empty:mode!=='edited'&&args[1].id==='1257'&&args[1].book==='15'})
        case 'layout':return reply(mode==='reordered'?html.replace(images[0].marker,'swap')
          .replace(images[1].marker,images[0].marker).replace('swap',images[1].marker):html)
        case 'slots':return reply({slots:(mode==='reordered'?images.toReversed():images).map(item=>item.marker)})
        case 'upload':case 'image':{
          const n=1+images.findIndex(item=>JSON.stringify(args).includes(item.source))
          uploads.push([tabId,n,removed.includes(1)])
          if(n===5){
            if(mode==='refused')return reply({error:'上传被拒绝',status:403})
            if(tabId===1)return late.promise
            if(mode==='twice')return new Promise(()=>{})
          }
          const signature=mode==='expired'&&n===1?'?expires='+(start+120000)+'&token=never-log-this':''
          const url='https://img.'+(hosts[platform]||'example.com')+'/pic'+n+'.png'+signature
          if(platform==='wechat')return reply({cdnUrl:url,status:200,code:0,fileId:String(n)})
          if(platform==='googledev')return reply({src:'upload://pic'+n+'.png'})
          if(platform==='oschina')return reply({src:url})
          if(platform==='huaweidev')return reply({url,hash:'sha256:'+String(n).repeat(64)})
          if(platform==='aliyun'||platform==='huawei')return reply({image:url})
          if(platform==='toutiao')return reply({url,uri:'uri-'+n})
          return reply({url,width:10,height:10})
        }
        case 'prepare':return reply({html:JSON.stringify(args[1].pictures),body:'正文',references:{photos:[],links:[]}})
        case 'convert':return reply(JSON.stringify(['root',{},['p',{},'正文'],...args[1].map(file=>['img',{src:file.url}])]))
        case 'plan':case 'check':return reply({})
        case 'save':
          writes.push([tabId,JSON.stringify(args)])
          return reply({error:platform==='baijiahao'?'百家号拒绝保存':'模拟拒绝保存',status:403})
        default:throw Error('未预期操作 '+name)
      }
    }}
  }
  t.after(()=>{delete globalThis.chrome;delete globalThis.FileReader})
  const article={platform,taskId:'multi-'+platform,title:'跨平台图文核对',markdown,html,images}
  if(platform==='yuque')article.destination={id:'15',account:await imageDigest('yuque:123')}
  let timer,error
  try{
    await Promise.race([adapters[platform](article,()=>{},async()=>{}),new Promise((_,reject)=>{
      timer=delay(()=>reject(Error('任务仍在等待页面回执')),1400)
    })])
  }catch(err){error=err}
  finally{clearTimeout(timer)}
  const note=platform+' '+error?.message+' '+JSON.stringify(calls.slice(-6))
  assert.notEqual(error?.message,'任务仍在等待页面回执',note)
  if(mode==='reordered'){
    assert.match(error?.message||'',/图片数量或顺序/,note)
    assert.deepEqual(uploads,[])
    assert.deepEqual(writes,[])
    assert.deepEqual(removed,[1])
    return
  }
  const count=['refused','unknown','close'].includes(mode)?1:2
  const expected=['resume','expired'].includes(mode)?[1,2,3,4,5,5,6,7]:mode==='twice'?[1,2,3,4,5,5]:[1,2,3,4,5]
  assert.deepEqual(uploads,expected.map((n,i)=>[i<5?1:2,n,i>=5]),note)
  assert.equal(pages.length,count,note)
  assert.deepEqual(removed,count===1?[1]:[1,2],note)
  assert.deepEqual(created,platform==='yuque'?[1]:[],note)
  assert.equal(writes.length,mode==='resume'?1:0,note)
  if(mode==='resume'){
    const [id,body]=writes[0]
    assert.equal(id,2)
    assert.doesNotMatch(body,/obsolete/)
    const order=[...body.matchAll(/pic(\d)\.png/g)].map(m=>Number(m[1]))
    // Some writers carry two representations (HTML and Markdown).
    assert.ok(order.length>=pictures.length)
    for(let i=0;i<order.length;i+=7)assert.deepEqual(order.slice(i,i+7),pictures,body.slice(0,190))
  }else if(mode==='expired'){
    assert.match(error.message,/第 1\/7 张图片.*失效/)
    assert.doesNotMatch(error.message,/never-log-this|https:/)
  }
}

for(const platform of Object.keys(adapters)){
  for(const mode of ['resume','switch','twice','refused'])
    test(platform+' / seven pictures, interrupted fifth upload / '+mode,t=>exercise(t,platform,mode))
}
test('CSDN without a confirmed owner does not reopen the writer',t=>exercise(t,'csdn','unknown'))
test('a failed close prevents a competing upload',t=>exercise(t,'wechat','close'))
test('Yuque stops if the original document has been edited',t=>exercise(t,'yuque','edited'))
for(const platform of ['toutiao','baijiahao'])
  test(platform+' / a changed picture order during layout stops before any upload',t=>exercise(t,platform,'reordered'))
for(const platform of ['csdn','wechat','sohu','primebot','oschina','baijiahao','yuque','toutiao','bilibili'])
  test(platform+' / a first URL expiring during recovery stops before saving',t=>exercise(t,platform,'expired'))

test('two independent stalls can recover in one batch, a third stops before opening another writer',async t=>{
  const events=[]
  let opened=0
  globalThis.chrome={tabs:{
    async create({active}){assert.equal(active,false);return {id:++opened}},
    async remove(id){events.push('close'+id)}
  }}
  t.after(()=>{delete globalThis.chrome})
  await assert.rejects(withUploadTab('https://writer.example/',async(tab,transfers)=>{
    const transfer=transfers('author',15,()=>{},async next=>{
      events.push('check'+next.id)
      tab=next
      return 'author'
    })
    for(let i=1;i<=15;i++)await transfer(i-1,async()=>{
      events.push(i)
      if(i===tab.id*5)throw Object.assign(Error('图片超时'),{pageTimeout:true})
    })
  }),/图片超时/)
  assert.equal(opened,3)
  assert.deepEqual(events,[1,2,3,4,5,'close1','check2',5,6,7,8,9,10,'close2','check3',10,11,12,13,14,15,'close3'])
})
