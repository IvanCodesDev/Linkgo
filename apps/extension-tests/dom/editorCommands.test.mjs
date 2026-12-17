import assert from 'node:assert/strict'
import test from 'node:test'
import {createRequire} from 'node:module'
import {lineFormat,inlineFormat,headingLevel} from '../../studio/src/editorCommands.ts'

const {EditorState}=createRequire(new URL('../../studio/package.json',import.meta.url))('@codemirror/state')
const select=(doc,anchor=0,head=doc.length)=>EditorState.create({doc,selection:{anchor,head}})
const lines=(state,style)=>state.update(lineFormat(state,style)).state
const inline=(state,style,right=style,hint='文字')=>state.update(inlineFormat(state,style,right,hint)).state

test('toolbar switches list styles without double markers and ignores a trailing line boundary',()=>{
  const doc='- 甲\n* 乙\n+ 丙\n丁'
  const result=lines(select(doc,0,doc.indexOf('丁')),'1. ')
  assert.equal(result.doc.toString(),'1. 甲\n2. 乙\n3. 丙\n丁')
  assert.equal(lines(result,'1. ').doc.toString(),'甲\n乙\n丙\n丁')
  assert.equal(lines(result,'- [ ] ').doc.toString(),'- [ ] 甲\n- [ ] 乙\n- [ ] 丙\n丁')
})

test('list toggles preserve checked items in mixed selections, nested numbering and blank paragraphs',()=>{
  const mixed=lines(select('> - [x] 读完\n> 待办\n\n- 收尾'),'- [ ] ')
  assert.equal(mixed.doc.toString(),'> - [x] 读完\n> - [ ] 待办\n\n- [ ] 收尾')
  assert.equal(lines(mixed,'- [ ] ').doc.toString(),'> 读完\n> 待办\n\n收尾')
  const nested=lines(select('主项\n  子项\n  子项\n主项\n  子项'),'1. ')
  assert.equal(nested.doc.toString(),'1. 主项\n  1. 子项\n  2. 子项\n2. 主项\n  1. 子项')
})

test('quote and heading commands work inside containers and place a blank cursor after the marker',()=>{
  const doc=lines(select('> ## 章节\n> ###### 附注'),'### ')
  assert.equal(doc.doc.toString(),'> ### 章节\n> ### 附注')
  assert.equal(headingLevel('> ### 章节'),'3')
  assert.equal(headingLevel('####### 不是标题'),'0')
  assert.equal(lines(doc,'').doc.toString(),'> 章节\n> 附注')
  assert.equal(lines(doc,'> ').doc.toString(),'### 章节\n### 附注')
  const blank=lines(select('',0,0),'- [ ] ')
  assert.equal(blank.selection.main.head,6)
  assert.equal(lines(blank,'- [ ] ').selection.main.head,0)
})

test('inline toggles remove the same wrapper and retain the adjacent emphasis',()=>{
  for(const [left,right] of [['**','**'],['*','*'],['~~','~~'],['<u>','</u>'],['<sup>','</sup>']]){
    const added=inline(select('中文测试',1,3),left,right)
    assert.equal(added.doc.toString(),'中'+left+'文测'+right+'试')
    const removed=inline(added,left,right)
    assert.equal(removed.doc.toString(),'中文测试')
    assert.equal(removed.selection.main.from,1)
    assert.equal(removed.selection.main.to,3)
  }
  const both=inline(inline(select('内容'),'**'),'*')
  assert.equal(both.doc.toString(),'***内容***')
  assert.equal(inline(both,'*').doc.toString(),'**内容**')
})

test('code snippets choose delimiters longer than the example text',()=>{
  const tick=String.fromCharCode(96)
  const content=tick+'a'+tick
  assert.equal(inline(select(content),tick).doc.toString(),tick+tick+' '+content+' '+tick+tick)
  const wrapped=inline(select(content),tick)
  assert.equal(inline(wrapped,tick).doc.toString(),content)
  const block=inline(select('~~~js\nx()\n~~~'),'\n\n~~~\n','\n~~~\n\n')
  assert.equal(block.doc.toString(),'\n\n~~~~\n~~~js\nx()\n~~~\n~~~~\n\n')
})
