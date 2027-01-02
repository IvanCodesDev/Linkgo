import assert from 'node:assert/strict'
import test from 'node:test'
import {baijiahaoPage} from '../extension/baijiahaoDraft.js'
import {toutiaoEditor} from '../extension/toutiaoDraft.js'
import {columnPage} from '../extension/columnDraft.js'

const writers={
  toutiao:'https://mp.toutiao.com/profile_v4/graphic/publish',
  baijiahao:'https://baijiahao.baidu.com/builder/rc/edit?type=news',
  weibo:'https://card.weibo.com/article/v5/editor',
  bilibili:'https://member.bilibili.com/platform/upload/text/edit'
}
const id='7859653254852454432'
const photo='data:image/png;base64,YQ=='
const address='https://i0.hdslb.com/bfs/article/demo.png'
const issues=[
  ['valid',()=>{}],
  ['empty errors',(root,item)=>{Object.assign(root,{errors:[],ok:true,success:'1'});Object.assign(item,{success:1,errors:{},error_code:0})}],
  ['false string',root=>{root.success='false'}],
  ['numeric zero',root=>{root.success=0}],
  ['string zero',root=>{root.success='0'}],
  ['not ok',root=>{root.ok=false}],
  ['nested false',(_,item)=>{item.success=false}],
  ['nested error',(_,item)=>{item.error={code:500}}],
  ['nested error code',(_,item)=>{item.error_code=502}],
  ['nested error map',(_,item)=>{item.errors={image:'无效'}}],
  ['error map',root=>{root.errors={message:'暂时不可用'}}],
  ['redirect',()=>{}]
]
for(const [platform,url] of Object.entries(writers)){
  const bjh=platform==='baijiahao',tt=platform==='toutiao',wb=platform==='weibo'
  const action=(op,payload)=>bjh?baijiahaoPage(op,payload):tt?toutiaoEditor(op,payload):columnPage(platform,op,payload)
  for(const op of wb?['create','save']:[tt||bjh?'session':'account','upload','save']){
    for(const [issue,mutate] of issues){
      test(platform+' validates '+op+' even with a plausible ID or URL / '+issue,async t=>{
        globalThis.location=new URL(url)
        globalThis.window={__BJH__INIT__AUTH__:'local'}
        globalThis.document={cookie:'bili_jct=local',scripts:[{textContent:'config:JSON.parse(\'{"uid":"42"}\')'}],
          createElement:()=>({innerHTML:'',content:{querySelectorAll:()=>[]}})}
        t.after(()=>{delete globalThis.location;delete globalThis.window;delete globalThis.document})
        const write=op==='save'||op==='create',upload=op==='upload'
        const data=write?(bjh?{article_id:id}:tt?{pgc_id:id}:wb?{id}:{aid:id}):
          upload?(bjh?{https_url:address}:tt?{state:'SUCCESS',web_url:address,web_uri:'demo.png',width:128,height:128}:{url:address}):
          bjh?{user:{userid:'42'}}:tt?{user:{id:'42'}}:{mid:'42',isLogin:true}
        const body=bjh?{errno:0,errmsg:'success',[write||upload?'ret':'data']:data}:{code:wb?100000:0,data}
        mutate(body,data)
        const requests=[]
        t.mock.method(globalThis,'fetch',async(_,options)=>{
          requests.push(options)
          const response=Response.json(body)
          if(issue==='redirect')Object.defineProperty(response,'redirected',{value:true})
          return response
        })
        const payload=write?{title:'示例',html:'<p>正文</p>',assets:[],images:[],uid:'42',id}:upload?{image:photo,data:photo}:{}
        const result=await action(op,payload)
        assert.equal(requests.length,1)
        if(issue==='valid'||issue==='empty errors'){
          if(upload)assert.equal(result.url,address)
          else if(!write)assert.equal(result.account??result.uid,'42')
          else if(wb&&op==='save')assert.equal(result.saved,true)
          else assert.equal(result.id,id)
        }else{
          assert.ok(result.error,JSON.stringify(result))
          assert.ok(!result.id&&!result.uid&&!result.account&&!result.saved&&!result.declined&&!result.url)
          if(write&&(bjh||tt))assert.match(result.error,/未确认保存/)
        }
        if(write||upload)assert.equal(requests[0].redirect,'error')
      })
    }
  }
}
