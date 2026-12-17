import {ArticleBody} from './ArticleBody'
import {useDeferredValue,useEffect,useLayoutEffect,useRef,useState} from 'react'
import {EditorState} from '@codemirror/state'
import {EditorView, highlightSpecialChars, keymap, placeholder} from '@codemirror/view'
import {markdown,markdownKeymap} from '@codemirror/lang-markdown'
import {undo,redo,indentMore,indentLess,isolateHistory,history,defaultKeymap,historyKeymap} from '@codemirror/commands'
import {syntaxHighlighting, defaultHighlightStyle} from '@codemirror/language'
import {Bold,Italic,List,ListOrdered,Quote,Undo2,Redo2,Link as LinkIcon,Type,Underline,Strikethrough,Highlighter,Superscript,Subscript,SquareCheck,Code,FileCode,Table2,Minus,Image as Picture,Video,Music2,Paperclip,FolderOpen,Download,Columns2,Eye,SquarePen,IndentIncrease,IndentDecrease,ImagePlus,Braces} from 'lucide-react'
import {Choice} from './Choice'
import {openMarkdown,createEditorRenderer,pastedMarkdown} from './markdown'
import type {Draft} from './data'

import {createEditorImports} from './editorImports'
import {notionPaste} from './notionPaste'
import {ToolGroup} from './ToolGroup'
import {lineFormat,inlineFormat,headingLevel} from './editorCommands'
import {Resources} from './Resources'
import {renameResource,replaceResource,type Resource} from './editorResources'
import {storeFile,kindOf,fileMarkup,type FileKind} from './articleFiles'

type Mode='编辑'|'分栏'|'预览'
const tick=String.fromCharCode(96)
function wrap(view:EditorView,left:string,right:string,hint:string){
  view.dispatch({...inlineFormat(view.state,left,right,hint),annotations:isolateHistory.of('full')})
  view.focus()
}
function prefixLines(view:EditorView,prefix:string){
  view.dispatch({...lineFormat(view.state,prefix),annotations:isolateHistory.of('full')})
  view.focus()
}
export function MarkdownEditor({draft,update,notify,onBusy,coverBusy}:{draft:Draft,coverBusy:boolean,onBusy:(busy:boolean)=>void,update:(change:Partial<Draft>)=>void,notify:(text:string)=>void}){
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
  const [uploadStatus,setUploadStatus]=useState('')
  const exporting=useRef<AbortController|null>(null)
  const [exportStatus,setExportStatus]=useState('')
  useLayoutEffect(()=>()=>exporting.current?.abort(),[])
  async function download(){
    const view=cm.current
    if(!view||exporting.current)return
    if(uploadStatus||coverBusy){notify(coverBusy?'请等封面保存完成后再导出。':'请等正文导入完成后再导出。');return}
    const request=exporting.current=new AbortController()
    const snapshot={source:view.state.doc.toString(),title:draft.title,cover:draft.cover,images:initial.images}
    setExportStatus('正在准备导出…')
    try{
      const {exportMarkdown,downloadMarkdown}=await import('./markdownExport')
      const file=await exportMarkdown(snapshot,request.signal,setExportStatus)
      if(!request.signal.aborted)downloadMarkdown(file)
    }catch(error){
      if(!request.signal.aborted)notify(error instanceof Error?error.message:'导出失败，请稍后重试。')
    }finally{
      if(exporting.current===request){
        exporting.current=null
        setExportStatus('')
      }
    }
  }
  const [imports]=useState(()=>createEditorImports(label=>{
    setUploadStatus(label)
    onBusy(!!label)
  },message=>callbacks.current.notify(message)))
  function pick(kind:FileKind,item:Resource|null=null){
    if(!picker.current)return
    replacement.current=item
    picker.current.multiple=!item
    picker.current.accept=kind==='file'?'':kind+'/*'
    picker.current.click()
  }
  const locationRequest=useRef<Resource|null>(null)
  useLayoutEffect(()=>{
    const item=locationRequest.current
    if(managing||!item)return
    locationRequest.current=null
    const view=cm.current
    if(!view||view.state.sliceDoc(item.from,item.to)!==item.markup){
      callbacks.current.notify('文件位置已改变，请重新选择。')
      return
    }
    view.dispatch({selection:{anchor:item.from,head:item.to},effects:EditorView.scrollIntoView(item.from,{y:'center'})})
    view.focus()
  },[managing])
  function changeResource(item:Resource,insert:string){
    const view=cm.current
    if(!view||view.state.sliceDoc(item.from,item.to)!==item.markup){
      callbacks.current.notify('文件位置已改变，请重新选择。')
      return
    }
    view.dispatch({annotations:isolateHistory.of('full'),changes:{from:item.from,to:item.to,insert}})
  }
  function insertAt(view:EditorView,range:{from:number,to:number},insert:string){
    const {from,to}=range
    const cursor=view.state.selection.main
    view.dispatch({annotations:isolateHistory.of('full'),changes:{from,to,insert},
      selection:cursor.from===from&&cursor.to===to?{anchor:from+insert.length}:undefined,scrollIntoView:view.hasFocus})
  }
  function addFiles(files:File[],view:EditorView,item:Resource|null=null){
    if(!files.length)return
    if(item&&(files.length!==1||kindOf(files[0])!==item.kind)){
      notify('请选一个与原文件类型相同的文件。')
      return
    }
    void imports.enqueue(item??view.state.selection.main,'正在保存文件…',async(signal,progress)=>{
      const snippets:string[]=[],failed:string[]=[]
      for(const [index,file] of files.entries()){
        signal.throwIfAborted()
        progress('正在保存 '+(files.length>1?(index+1)+'/'+files.length+' · ':'')+file.name)
        try{
          const url=await storeFile(file,signal)
          snippets.push(item?replaceResource(item,url):fileMarkup(file.name,url,kindOf(file)))
        }catch(error){
          if(files.length===1)throw error
          failed.push(file.name)
        }
      }
      if(failed.length&&!signal.aborted)callbacks.current.notify(failed.length+' 个文件保存失败：'+failed.slice(0,2).join('、')+(failed.length>2?'等':''))
      return snippets.join('\n\n')
    },(range,source)=>{
      if(item)changeResource({...item,...range},source)
      else insertAt(view,range,source)
    })
  }
  useLayoutEffect(()=>{
    const renderMarkdown=createEditorRenderer()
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
          void imports.enqueue(v.state.selection.main,'正在导入 Notion 内容…',async(signal,progress)=>{
            const {source,failed,linked}=await importPaste(signal,(done,total)=>progress('正在导入 Notion 图片 '+done+'/'+total))
              .catch(error=>{
                if(error instanceof DOMException&&error.name==='QuotaExceededError')throw error
                throw new Error('导入 Notion 内容失败，请重新粘贴。')
              })
            signal.throwIfAborted()
            if(failed)callbacks.current.notify(failed+' 张 Notion 图片未存入草稿，请检查图片访问权限或网络后重试。')
            else if(linked)callbacks.current.notify(linked+' 张图片已通过 Notion 原文链接显示，查看这些图片需要联网。')
            return source
          },(range,source)=>insertAt(v,range,source))
          return true
        }
        const files=Array.from(event.clipboardData?.files||[])
        const html=event.clipboardData?.getData('text/html')
        if(html){
          // Desktop screenshot tools may supply both a real file and a
          // temporary image URL that cannot survive a refresh.
          if(files.length&&files.every(file=>file.type.startsWith('image/'))){
            const fragment=document.createElement('template')
            fragment.innerHTML=html
            const images=Array.from(fragment.content.querySelectorAll('img'))
            if(!fragment.content.textContent?.trim()&&images.length===files.length&&
              images.every(img=>/^(file:|blob:|cid:|data:image\/|$)/i.test(img.getAttribute('src')||''))){
              event.preventDefault()
              addFiles(files,v)
              return true
            }
          }
          const source=pastedMarkdown(html,event.clipboardData?.getData('text/uri-list'),event.clipboardData?.getData('text/plain'))
          if(source){
            event.preventDefault()
            v.dispatch(v.state.replaceSelection(source))
            return true
          }
        }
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
          imports.map(change.changes)
          const source=change.state.doc.toString()
          callbacks.current.update({markdown:source,body:renderMarkdown(source,initial.images)})
        }
        if(change.docChanged||change.selectionSet){
          const line=change.state.doc.lineAt(change.state.selection.main.head)
          setHeading(headingLevel(line.text))
        }
      })
    ]})})
    cm.current=view
    setHeading(headingLevel(view.state.doc.line(1).text))
    return ()=>{imports.cancel();cm.current=null;view.destroy()}
  },[initial,imports])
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
        {name:'网络图片',icon:ImagePlus,run:()=>insert('url-image')},{name:'管理文件',icon:FolderOpen,run:()=>setManaging(true)},
        {name:'导出 Markdown',icon:Download,run:()=>void download()}
      ]}/>
    </div>}
    <input ref={picker} type="file" hidden onChange={e=>{const files=Array.from(e.target.files||[]);e.target.value='';if(cm.current)void addFiles(files,cm.current,replacement.current);replacement.current=null}}/>
    <div className={'md-panes'+(mode==='分栏'?' paired':'')}>
      <div ref={host} className="md-source" hidden={mode==='预览'}/>
      {mode!=='编辑'&&<ArticleBody body={mode==='分栏'?preview??draft.body:draft.body} className="md-preview" label="文章预览"/>}
    </div>
    <div className="md-foot"><div className="history-controls">
      {mode!=='预览'&&<><button aria-label="撤销" onClick={()=>run(undo)}><Undo2/></button><button aria-label="重做" onClick={()=>run(redo)}><Redo2/></button></>}
    </div>
    {uploadStatus&&<div className="import-progress"><span className="upload-status" role="status">{uploadStatus}</span>
      <button onClick={imports.cancel} aria-label="取消未完成的导入">取消</button></div>}
    {!uploadStatus&&exportStatus&&<div className="import-progress"><span className="upload-status" role="status">{exportStatus}</span>
      <button onClick={()=>exporting.current?.abort()} aria-label="取消导出">取消</button></div>}
    <div className="mode-icons" role="group" aria-label="编辑视图">{modes.map(([name,Icon])=><button key={name} aria-label={name} aria-pressed={mode===name} onClick={()=>setMode(name)}><Icon/></button>)}</div></div>
    {managing&&<Resources source={cm.current?.state.doc.toString()||''} close={()=>setManaging(false)}
      locate={item=>{locationRequest.current=item;setManaging(false)}}
      remove={item=>changeResource(item,'')} replace={item=>pick(item.kind,item)} rename={(item,name)=>changeResource(item,renameResource(item,name))}/>}
  </div>
}

