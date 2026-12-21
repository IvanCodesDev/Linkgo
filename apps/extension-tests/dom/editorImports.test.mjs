import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import test from 'node:test'
import {createEditorImports,separatePastedBlocks} from '../../studio/src/editorImports.ts'

const {EditorState}=createRequire(new URL('../../studio/package.json',import.meta.url))('@codemirror/state')

test('pasted blocks respect line neighbours after indentation, selections and CRLF conversions',()=>{
  function paste(left,source,right){
    const {doc}=EditorState.create({doc:left+'替换'+right})
    return separatePastedBlocks(doc,{from:left.length,to:left.length+2},source)
  }
  for(const md of ['## 章节','1) 列表','~~~js\nfoo()\n~~~','$$x^2$$','a | b\n--- | ---\n1 | 2']){
    assert.equal(paste('前文    ',md,'    后文'),'\n\n'+md+'\n\n')
    assert.equal(paste('前文\n',md,'\n后文'),'\n'+md+'\n')
    assert.equal(paste('前文\n\n',md,'\n\n后文'),md)
  }
  assert.equal(paste('前','\r\n## 标题\r\n\r\n','后'),'\n\n## 标题\n\n')
  assert.equal(paste('    ','### 开始',''),'\n### 开始')
  assert.equal(paste('前','**重点**','后'),'**重点**')
})

function editor(doc=''){
  let state=EditorState.create({doc})
  const statuses=[],errors=[]
  const queue=createEditorImports(label=>statuses.push(label),message=>errors.push(message))
  function insert(range,source){
    const change=state.update({changes:{...range,insert:source}})
    queue.map(change.changes)
    state=change.state
  }
  return {queue,insert,statuses,errors,text:()=>state.doc.toString()}
}

test('ready Markdown inserts immediately when idle and keeps its place behind a slow image',async()=>{
  const {queue,insert,statuses,text}=editor('前后')
  const range={from:1,to:1}
  queue.insertReady(range,'甲',insert)
  assert.equal(text(),'前甲后')
  assert.deepEqual(statuses,[])
  const cursor={from:2,to:2}
  const load=Promise.withResolvers()
  const first=queue.enqueue(cursor,'图片',()=>load.promise,insert)
  assert.equal(queue.busy,true)
  const second=queue.insertReady(cursor,'丙',insert)
  const third=queue.insertReady(cursor,'  丁',insert)
  assert.equal(text(),'前甲后')
  load.resolve('乙')
  await Promise.all([first,second,third])
  assert.equal(text(),'前甲乙丙  丁后')
  assert.equal(queue.busy,false)
  assert.equal(statuses.at(-1),'')
})

test('rapid file and Notion pastes insert in order without a false idle state',async()=>{
  const {queue,insert,statuses,text}=editor('前后')
  const range={from:1,to:1}
  const first=Promise.withResolvers()
  const a=queue.enqueue(range,'图片',()=>first.promise,insert)
  const b=queue.enqueue(range,'Notion',async()=> '乙',insert)
  const c=queue.enqueue(range,'附件',async()=> '丙',insert)
  assert.match(statuses.at(-1),/另有 2 项/)
  first.resolve('甲')
  await Promise.all([a,b,c])
  assert.equal(text(),'前甲乙丙后')
  assert.equal(statuses.at(-1),'')
  assert.ok(statuses.slice(0,-1).every(Boolean))
})

test('unrelated edits move a pending paste and edits in the selection survive it',async()=>{
  for(const [pos,expected] of [[0,'新甲图丁'],[2,'甲乙新丙图丁']]){
    const {queue,insert,text}=editor('甲乙丙丁')
    const work=queue.enqueue({from:1,to:3},'图片',async()=> '图',insert)
    insert({from:pos,to:pos},'新')
    await work
    assert.equal(text(),expected)
  }
})

test('cancelling an import drops queued work and ignores late results and progress',async()=>{
  const {queue,insert,statuses,text,errors}=editor()
  const range={from:0,to:0}
  const first=Promise.withResolvers(),next=Promise.withResolvers()
  let signal,report
  const old=queue.enqueue(range,'原稿',(s,p)=>{signal=s;report=p;return first.promise},insert)
  let started=false
  const skipped=queue.enqueue(range,'等待',async()=>{started=true;return '旧'},insert)
  await Promise.resolve()
  queue.cancel()
  assert.equal(signal.aborted,true)
  assert.equal(statuses.at(-1),'')
  const current=queue.enqueue(range,'新稿',()=>next.promise,insert)
  report('过期')
  first.resolve('旧')
  await Promise.all([old,skipped])
  assert.equal(started,false)
  assert.equal(statuses.at(-1),'新稿')
  next.resolve('新')
  await current
  assert.equal(text(),'新')
  assert.deepEqual(errors,[])
})

test('an insertion failure does not swallow the next file',async()=>{
  const {queue,insert,text,errors}=editor()
  const range={from:0,to:0}
  await Promise.all([
    queue.enqueue(range,'图片',async()=>{throw new Error('图片读取失败')},insert),
    queue.enqueue(range,'视频',async()=> '视频',insert)
  ])
  assert.deepEqual(errors,['图片读取失败'])
  assert.equal(text(),'视频')
})
