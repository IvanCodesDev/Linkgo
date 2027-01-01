import assert from 'node:assert/strict'
import {browserWriter} from './browserHarness.mjs'

const origin='https://creator.xiaohongshu.com'
const title='城市慢行笔记'
const html='<p>出发</p><p><img src="p0"><img src="p1"></p><p>结束段落</p>'
async function setup(t,options){
  const log={uploads:[],sessions:0}
  const client=await browserWriter(t,{origin,options,fixture:'longArticleFixture.js',
    pages:url=>url.pathname==='/publish/publish'?'<body><script src="/writer.js"></script>':undefined,
    api(req){
      if(req.url.pathname==='/api/galaxy/user/info'){
        log.sessions++
        if(options.guest)return {json:{code:0,data:{userId:'guest'}}}
        if(options.errorProfile)return {json:{code:503,msg:'请重新登录',data:{userId:'author'}}}
        if(options.blocked)return {json:{code:403,msg:'请先登录'}}
        if(options.partialAccount)return {headers:{'Content-Range':'bytes 0-20/50'},json:{code:0,data:{userId:'author'}}}
        if(log.uploads.length&&options.latePartial)
          return {headers:{'Content-Range':'bytes 0-20/50'},json:{code:0,data:{userId:'author'}}}
        if(log.uploads.length&&options.lateLimit)
          return {headers:{'Retry-After':'10'},json:{data:{userId:'author'}}}
        if(log.uploads.length&&options.lateError)return {json:{error:true,data:{userId:'author'}}}
        const switched=options.switched&&log.uploads.length
        const userId=options.invalid?['author']:switched?'another':'author'
        return {status:options.partial?206:200,json:{code:0,data:{userId}}}
      }
      assert.equal(req.method,'POST')
      const i=Number(req.url.pathname.match(/^\/test-upload\/(\d+)$/)[1])
      log.uploads.push(i)
      return {json:{url:origin+'/image-'+(options.alias?0:i)+'.png?sign=old'}}
    }})
  const images=client.pictures.slice(0,2).map(({source},i)=>({marker:'p'+i,source}))
  const article={taskId:'local-article',platform:'xiaohongshu',title,html,images}
  const deliver=(props,timeout)=>client.deliver({...article,...props},timeout)
  const saves=()=>client.events.filter(e=>e.save)
  return {client,deliver,log,saves}
}

export {setup,title,origin}
