import {ArticleBody} from './ArticleBody'
import {useDeferredValue,useEffect,useLayoutEffect,useRef,useState} from 'react'
import {EditorState} from '@codemirror/state'
import {EditorView, highlightSpecialChars, keymap, placeholder} from '@codemirror/view'
import {markdown,markdownKeymap} from '@codemirror/lang-markdown'
import {undo,redo,indentMore,indentLess,isolateHistory,history,defaultKeymap,historyKeymap} from '@codemirror/commands'
import {syntaxHighlighting, defaultHighlightStyle} from '@codemirror/language'
import {Bold,Italic,List,ListOrdered,Quote,Undo2,Redo2,Link as LinkIcon,Type,Underline,Strikethrough,Highlighter,Superscript,Subscript,SquareCheck,Code,FileCode,Table2,Minus,Image as Picture,Video,Music2,Paperclip,FolderOpen,Columns2,Eye,SquarePen,IndentIncrease,IndentDecrease,ImagePlus,Braces} from 'lucide-react'
import {Choice} from './Choice'
import {openMarkdown,createEditorRenderer,pastedMarkdown} from './markdown'
import type {Draft} from './data'

import {notionPaste} from './notionPaste'
import {ToolGroup} from './ToolGroup'
import {Resources,type Resource} from './Resources'
import {storeFile,kindOf,fileMarkup,articleResources,type FileKind} from './articleFiles'

type Mode='编辑'|'分栏'|'预览'
const tick=String.fromCharCode(96)
function wrap(view:EditorView,left:string,right:string,hint:string){
  const {from,to}=view.state.selection.main
  const text=view.state.sliceDoc(from,to)||hint
  view.dispatch({changes:{from,to,insert:left+text+right},selection:{anchor:from+left.length,head:from+left.length+text.length},scrollIntoView:true})
  view.focus()
}
function prefixLines(view:EditorView,prefix:string){
  const {doc,selection}=view.state
  const {from,to}=selection.main
  const first=doc.lineAt(from)
  const last=doc.lineAt(to>from&&doc.lineAt(to).from===to?to-1:to)
  const changes=[]
  for(let i=first.number;i<=last.number;i++){
    const line=doc.line(i)
    const heading=prefix===''||prefix.startsWith('#')
    const old=heading?line.text.match(/^#{1,6}\s+/)?.[0]||'':''
    changes.push({from:line.from,to:line.from+old.length,insert:prefix==='1. '?String(i-first.number+1)+'. ':prefix})
  }
  view.dispatch({changes,scrollIntoView:true})
  view.focus()
}
export function MarkdownEditor({draft,update,notify}:{draft:Draft,update:(change:Partial<Draft>)=>void,notify:(text:string)=>void}){
  const [initial]=useState(()=>openMarkdown(draft))
  const [mode,setMode]=useState<Mode>('编辑')
  const preview=useDeferredValue(mode==='分栏'?draft.body:null)
  const [heading,setHeading]=useState('0')
  const host=useRef<HTMLDivElement>(null)
  const cm=useRef<EditorView|null>(null)
  const picker=useRef<HTMLInputElement>(null)
  const callbacks=useRef({update,notify})
  useLayoutEffect(()=>{callbacks.current={update,notify}})
  const [managing,setManaging]=useState(false)
  const replacement=useRef<Resource|null>(null)
  const uploading=useRef(false)
  const insertion=useRef<{from:number,to:number}|null>(null)
  const [uploadStatus,setUploadStatus]=useState('')
  function pick(kind:FileKind,item:Resource|null=null){
    if(!picker.current||uploading.current)return
    replacement.current=item
    picker.current.multiple=!item
    picker.current.accept=kind==='file'?'':kind+'/*'
    picker.current.click()
  }
  function changeResource(item:Resource,insert:string){
    const view=cm.current
    if(!view||view.state.sliceDoc(item.from,item.to)!==item.markup){
      callbacks.current.notify('文件位置已改变，请重新选择。')
      return
    }
    view.dispatch({annotations:isolateHistory.of('full'),changes:{from:item.from,to:item.to,insert}})
  }
  async function addFiles(files:File[],view:EditorView,item:Resource|null=null){
    if(!files.length||uploading.current)return
    uploading.current=true
    const selection=view.state.selection.main
    insertion.current={from:selection.from,to:selection.to}
    try{
      const snippets=[]
      for(const file of files){
        setUploadStatus('正在保存 '+file.name)
        const url=await storeFile(file)
        snippets.push(fileMarkup(file.name,url,kindOf(file)))
      }
      if(cm.current!==view)return
      if(item)changeResource(item,snippets[0])
      else {
        const {from,to}=insertion.current
        const insert=snippets.join('\n\n')
        const cursor=view.state.selection.main
        view.dispatch({annotations:isolateHistory.of('full'),changes:{from,to,insert},selection:cursor.from===from&&cursor.to===to?{anchor:from+insert.length}:undefined,scrollIntoView:true})
        view.focus()
      }
    }catch(err){callbacks.current.notify(err instanceof Error?'文件保存失败：'+err.message:'文件保存失败')}
    finally{uploading.current=false;insertion.current=null;if(cm.current===view)setUploadStatus('')}
  }
  useLayoutEffect(()=>{
    const renderMarkdown=createEditorRenderer()
    const pastes=new Set<{from:number,to:number}>()
    let pasteQueue=Promise.resolve()
    const view=new EditorView({parent:host.current!,state:EditorState.create({doc:initial.source,extensions:[
      keymap.of([{key:'Mod-b',run:v=>{wrap(v,'**','**','粗体');return true}},{key:'Mod-i',run:v=>{wrap(v,'*','*','斜体');return true}},...markdownKeymap]),
      // Let the editable DOM paint the native caret, including at column zero on empty lines.
      history(),highlightSpecialChars(),syntaxHighlighting(defaultHighlightStyle,{fallback:true}),
      keymap.of([...defaultKeymap,...historyKeymap]),markdown(),EditorView.lineWrapping,placeholder('开始写作…'),
      EditorView.contentAttributes.of({'aria-label':'文章正文','aria-multiline':'true',spellcheck:'false'}),
      EditorView.domEventHandlers({paste(event,v){
        const importPaste=event.clipboardData && notionPaste(event.clipboardData)
        if(importPaste){
          event.preventDefault()
          const {from,to}=v.state.selection.main
          const range={from,to}
          pastes.add(range)
          pasteQueue=pasteQueue.then(async()=>{
            if(cm.current!==v)return
            setUploadStatus('正在导入 Notion 内容…')
            try{
              const {source,failed,linked}=await importPaste()
              if(cm.current!==v)return
              const cursor=v.state.selection.main
              if(source)v.dispatch({annotations:isolateHistory.of('full'),changes:{...range,insert:source},
                selection:cursor.from===range.from&&cursor.to===range.to?{anchor:range.from+source.length}:undefined})
              if(failed)callbacks.current.notify(failed+' 张 Notion 图片未存入草稿，请检查图片访问权限或网络后重试。')
              else if(linked)callbacks.current.notify(linked+' 张图片已通过 Notion 原文链接显示，查看这些图片需要联网。')
            }catch{if(cm.current===v)callbacks.current.notify('导入 Notion 内容失败，请重新粘贴。')}
            finally{pastes.delete(range);if(cm.current===v)setUploadStatus('')}
          })
          return true
        }
        const html=event.clipboardData?.getData('text/html')
        if(html){
          const source=pastedMarkdown(html,event.clipboardData?.getData('text/uri-list'),event.clipboardData?.getData('text/plain'))
          if(source){
            event.preventDefault()
            v.dispatch(v.state.replaceSelection(source))
            return true
          }
        }
        const files=Array.from(event.clipboardData?.files||[])
        if(!files.length)return false
        event.preventDefault();void addFiles(files,v);return true
      },drop(event,v){
        const files=Array.from(event.dataTransfer?.files||[])
        if(!files.length)return false
        event.preventDefault()
        const pos=v.posAtCoords({x:event.clientX,y:event.clientY})
        if(pos!==null)v.dispatch({selection:{anchor:pos}})
        void addFiles(files,v);return true
      }}),
      EditorView.updateListener.of(change=>{
        if(change.docChanged){
          for(const range of pastes){
            range.from=change.changes.mapPos(range.from,1)
            range.to=Math.max(range.from,change.changes.mapPos(range.to,-1))
          }
          if(insertion.current){
            const from=change.changes.mapPos(insertion.current.from,1)
            insertion.current={from,to:Math.max(from,change.changes.mapPos(insertion.current.to,-1))}
          }
          const source=change.state.doc.toString()
          callbacks.current.update({markdown:source,body:renderMarkdown(source,initial.images)})
        }
        if(change.docChanged||change.selectionSet){
          const line=change.state.doc.lineAt(change.state.selection.main.head)
          setHeading(String(line.text.match(/^(#{1,6})\s/)?.[1].length||0))
        }
      })
    ]})})
    cm.current=view
    return ()=>{cm.current=null;view.destroy()}
  },[initial])
  useEffect(()=>{if(mode!=='预览')cm.current?.requestMeasure()},[mode])
  function insert(kind:string){
    const view=cm.current
    if(!view)return
    switch(kind){
      case 'image':case 'video':case 'audio':case 'file':pick(kind);break
      case 'manage':setManaging(true);break
      case 'mark':case 'sup':case 'sub':wrap(view,'<'+kind+'>','</'+kind+'>','文字');break
      case 'inline': wrap(view,tick,tick,'代码');break
      case 'code': wrap(view,'\n\n~~~\n','\n~~~\n\n','代码');break
      case 'task': prefixLines(view,'- [ ] ');break
      case 'strike': wrap(view,'~~','~~','文字');break
      case 'underline': wrap(view,'<u>','</u>','文字');break
      case 'url-image': wrap(view,'![图片描述](',')','https://');break
      case 'rule': view.dispatch(view.state.replaceSelection('\n\n---\n\n'));view.focus();break
      case 'table': view.dispatch(view.state.replaceSelection('\n\n| 项目 | 说明 |\n| --- | --- |\n| 内容 | 内容 |\n\n'));view.focus();break
    }
  }
  function run(fn:(v:EditorView)=>void){if(cm.current){fn(cm.current);cm.current.focus()}}
  const modes=[['编辑',SquarePen],['分栏',Columns2],['预览',Eye]] as const
  return <div className="md-editor">
    {mode!=='预览'&&<div className="toolbar md-tools" role="toolbar" aria-label="Markdown 排版">
      <Choice label="段落样式" value={heading} options={['正文','一级标题','二级标题','三级标题','四级标题','五级标题','六级标题'].map((name,i)=>[String(i),name])} onChange={key=>run(v=>prefixLines(v,key==='0'?'':'#'.repeat(Number(key))+' '))}/>
      <button aria-label="加粗" onClick={()=>run(v=>wrap(v,'**','**','粗体'))}><Bold/></button>
      <button aria-label="斜体" onClick={()=>run(v=>wrap(v,'*','*','斜体'))}><Italic/></button>
      <ToolGroup name="文字格式" icon={Type} actions={[
        {name:'下划线',icon:Underline,run:()=>insert('underline')},{name:'删除线',icon:Strikethrough,run:()=>insert('strike')},
        {name:'高亮',icon:Highlighter,run:()=>insert('mark')},{name:'上标',icon:Superscript,run:()=>insert('sup')},{name:'下标',icon:Subscript,run:()=>insert('sub')}
      ]}/>
      <button className="tool-section" aria-label="引用" onClick={()=>run(v=>prefixLines(v,'> '))}><Quote/></button>
      <ToolGroup name="列表与段落" icon={List} actions={[
        {name:'无序列表',icon:List,run:()=>run(v=>prefixLines(v,'- '))},{name:'有序列表',icon:ListOrdered,run:()=>run(v=>prefixLines(v,'1. '))},
        {name:'任务列表',icon:SquareCheck,run:()=>insert('task')},{name:'引用',icon:Quote,run:()=>run(v=>prefixLines(v,'> '))},
        {name:'增加缩进',icon:IndentIncrease,run:()=>run(indentMore)},{name:'减少缩进',icon:IndentDecrease,run:()=>run(indentLess)}
      ]}/>
      <button className="tool-section" aria-label="插入链接" onClick={()=>run(v=>wrap(v,'[','](https://)','链接文字'))}><LinkIcon/></button>
      <button aria-label="插入表格" onClick={()=>insert('table')}><Table2/></button>
      <ToolGroup name="结构与代码" icon={Braces} actions={[
        {name:'行内代码',icon:Code,run:()=>insert('inline')},{name:'代码块',icon:FileCode,run:()=>insert('code')},{name:'表格',icon:Table2,run:()=>insert('table')},
        {name:'分隔线',icon:Minus,run:()=>insert('rule')},{name:'链接',icon:LinkIcon,run:()=>run(v=>wrap(v,'[','](https://)','链接文字'))}
      ]}/>
      <button className="tool-section" aria-label="上传图片" onClick={()=>pick('image')}><Picture/></button>
      <button aria-label="上传视频" onClick={()=>pick('video')}><Video/></button>
      <ToolGroup name="媒体与附件" icon={Paperclip} actions={[
        {name:'上传音频',icon:Music2,run:()=>pick('audio')},{name:'上传附件',icon:Paperclip,run:()=>pick('file')},
        {name:'网络图片',icon:ImagePlus,run:()=>insert('url-image')},{name:'管理文件',icon:FolderOpen,run:()=>setManaging(true)}
      ]}/>
    </div>}
    <input ref={picker} type="file" hidden onChange={e=>{const files=Array.from(e.target.files||[]);e.target.value='';if(cm.current)void addFiles(files,cm.current,replacement.current);replacement.current=null}}/>
    <div className={'md-panes'+(mode==='分栏'?' paired':'')}>
      <div ref={host} className="md-source" hidden={mode==='预览'}/>
      {mode!=='编辑'&&<ArticleBody body={mode==='分栏'?preview??draft.body:draft.body} className="md-preview" label="文章预览"/>}
    </div>
    <div className="md-foot"><div className="history-controls">
      {mode!=='预览'&&<><button aria-label="撤销" onClick={()=>run(undo)}><Undo2/></button><button aria-label="重做" onClick={()=>run(redo)}><Redo2/></button></>}
    </div><span className="upload-status" role="status">{uploadStatus}</span><div className="mode-icons" role="group" aria-label="编辑视图">{modes.map(([name,Icon])=><button key={name} aria-label={name} aria-pressed={mode===name} onClick={()=>setMode(name)}><Icon/></button>)}</div></div>
    {managing&&<Resources items={articleResources(cm.current?.state.doc.toString()||'')} close={()=>setManaging(false)}
      remove={item=>changeResource(item,'')} replace={item=>pick(item.kind,item)} rename={(item,name)=>changeResource(item,fileMarkup(name,item.url,item.kind))}/>}
  </div>
}

