import test from 'node:test'
import assert from 'node:assert/strict'
import {columnDraft} from '../extension/columnDraft.js'
import {toutiaoDraft} from '../extension/toutiaoDraft.js'
import {creatorDraft} from '../extension/creatorDraft.js'
import {baijiahaoDraft} from '../extension/baijiahaoDraft.js'

const adapters={weibo:columnDraft,bilibili:columnDraft,toutiao:toutiaoDraft,baijiahao:baijiahaoDraft,douyin:creatorDraft,x:creatorDraft}
const markers=['a','b'].map(digit=>'linkgoasset'+digit.repeat(32))
const images=markers.map((marker,i)=>({marker,source:'https://example.org/file-'+i+'.jpg'}))
const [a,b]=markers
const photo=key=>'<img src="'+key+'">'
const html='<p>正文</p>'+photo(a)
for(const [platform,submit] of Object.entries(adapters)){
  const variants=[
    ['detached',html,images],
    ['missing',html,[]],
    ['duplicate',html,[images[0],{...images[1],marker:a}]],
    ['ambiguous','<img src="'+a+'" src="'+b+'">',images],
    ['attribute',html+'<p title=\' src="'+b+'"\'>测试</p>',images],
    ['comment',html+'<!-- '+photo(b)+' -->',images],
    ['late missing',html+photo(b),images.slice(0,1)],
    ['text',html+'<p>'+b+'</p>',images]
  ]
  if(platform!=='baijiahao')variants.push(['missing cover',html,images.slice(0,1),{cover:b}])
  if(platform==='bilibili')variants.push(['detached cover',html,images,{cover:b}],['wrong first',html+photo(b),images,{cover:b}])
  if(platform==='douyin'||platform==='x'){
    variants.push(['wrong first',html+photo(b),images,{cover:b,coverFirst:true}],
      ['bad later id',html+photo('file'),[images[0],{...images[1],marker:'file'}]])
  }
  for(const [mode,content,files,options] of variants){
    test(platform+' validates pictures before touching the writer or originals / '+mode,async t=>{
      const touched=[]
      globalThis.chrome={
        storage:{local:{get:async()=>({})}},
        tabs:{create:async()=>{touched.push('tab');throw Error('unexpected tab')},query:async()=>[]}
      }
      t.after(()=>delete globalThis.chrome)
      t.mock.method(globalThis,'fetch',async()=>{touched.push('file');throw Error('unexpected fetch')})
      const article={title:'检查图片顺序',platform,taskId:'precheck',html:content,images:files,integrityVersion:1,...options}
      let error
      try{await submit(article,()=>{},async()=>{})}catch(e){error=e}
      assert.deepEqual(touched,[],error?.message)
      assert.match(error?.message||'',/配图|图片|原图|封面/)
    })
  }
}
