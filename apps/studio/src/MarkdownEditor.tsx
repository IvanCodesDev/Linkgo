import {ArticleBody} from './ArticleBody'
import {noteSyntax} from './articleAnchors'
import {pairScroll} from './pairedScroll'
import {EditorOutline,FindBar,type FindRequest} from './EditorNavigation'
import {navigationIndex,searchHighlights} from './editorSearch'
import {ArrowDownUp,Sigma,Search,ListTree} from 'lucide-react'
import {BlockDialog} from './BlockDialog'
import {openBlock,blockChange,type Block} from './editorBlocks'
import {ExcerptField} from './ExcerptField'
import {useDeferredValue,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {EditorState} from '@codemirror/state'
import {EditorView, highlightSpecialChars, keymap, placeholder} from '@codemirror/view'
import {markdown,markdownKeymap} from '@codemirror/lang-markdown'
import {undo,redo,indentMore,indentLess,isolateHistory,history,defaultKeymap,historyKeymap} from '@codemirror/commands'
import {syntaxHighlighting, defaultHighlightStyle,ensureSyntaxTree} from '@codemirror/language'
import {Bold,Italic,List,ListOrdered,Quote,Undo2,Redo2,Link as LinkIcon,Type,Underline,Strikethrough,Highlighter,Superscript,Subscript,SquareCheck,Code,FileCode,Table2,Minus,Image as Picture,Video,Music2,Paperclip,FolderOpen,Download,Columns2,Eye,SquarePen,IndentIncrease,IndentDecrease,ImagePlus,Braces} from 'lucide-react'
import {Choice} from './Choice'
import {openMarkdown,createEditorRenderer,markdownParser} from './markdown'
import {hiddenCandidates} from './visibleContent'
import {clipboardSelection} from './clipboardSelection'
import type {Draft} from './data'

import {createEditorImports,hasPasteDefinitions} from './editorImports'
import {insideCode,prepareEditorPaste} from './pasteReferences'
import {notionPaste} from './notionPaste'
import {readableNotionDraft} from './notionParagraphs'
import {clipboardPictureTag,platformPaste} from './platformClipboard'
import {ToolGroup} from './ToolGroup'
import {lineFormat,inlineFormat,headingLevel} from './editorCommands'
import {Resources,type PictureRepair} from './Resources'
import {usePasteAccess} from './ImageHostAccess'
import {renameResource,replaceResource,saveLinkedPictures,saveMatchedOriginals,type PictureMatch,type Resource} from './editorResources'
import {incomingFile,pictureInput,storeFile,kindOf,fileMarkup,type FileKind} from './articleFiles'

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
export function MarkdownEditor({draft,update,notify,onBusy,coverBusy,repair,saveFailed}:{draft:Draft,saveFailed?:boolean,repair?:PictureRepair,coverBusy:boolean,onBusy:(busy:boolean)=>void,update:(change:Partial<Draft>)=>void,notify:(text:string)=>void}){
  const [initial]=useState(()=>{
    const opened=readableNotionDraft(draft)
    return {...openMarkdown(opened),original:draft.markdown,preview:opened!==draft?opened.body:undefined}
  })
  const [mode,setMode]=useState<Mode>('编辑')
  const body=initial.preview&&initial.original===draft.markdown?initial.preview:draft.body
  const preview=useDeferredValue(mode==='分栏'?body:null)
  const [heading,setHeading]=useState('0')
  const host=useRef<HTMLDivElement>(null)
  const cm=useRef<EditorView|null>(null)
  const [panels,setPanels]=useState<{find?:FindRequest,outline?:boolean}>({})
  const view=cm.current
  const doc=(panels.find||panels.outline)?view?.state.doc:undefined
  const index=useMemo(()=>doc?navigationIndex(doc):null,[doc])
  function find(replace=false){
    const state=cm.current?.state
    if(!state)return false
    const {from,to}=state.selection.main
    const text=to-from<=500?state.sliceDoc(from,to):''
    const seed=text.includes('\n')?'':text
    setPanels(p=>({...p,find:{replace,seed}}))
    return true
  }
  function closeFind(){
    setPanels(p=>({...p,find:undefined}))
    cm.current?.focus()
  }
  const picker=useRef<HTMLInputElement>(null)
  const callbacks=useRef({update,notify})
  useLayoutEffect(()=>{callbacks.current={update,notify}})
  const [filesOpen,setManaging]=useState(false)
  const [fileMessage,setFileMessage]=useState('')
  const managing=filesOpen||!!repair
  function closeFiles(){
    setManaging(false)
    setFileMessage('')
    repair?.close()
  }
  const [tool,setTool]=useState<{block:Block,source:string}>()
  function editBlock(kind:Block['kind']){
    const view=cm.current
    if(!view)return
    const source=view.state.doc.toString()
    try{setTool({source,block:openBlock(kind,source,view.state.selection.main)})}
    catch(error){callbacks.current.notify((error as Error).message)}
  }
  function closeBlock(){
    setTool(undefined)
    window.requestAnimationFrame(()=>cm.current?.focus())
  }
  function saveBlock(block:Block){
    const view=cm.current
    if(!view||!tool)return
    if(view.state.doc.toString()!==tool.source){
      callbacks.current.notify('正文在编辑期间发生变化，请重新选择插入位置。')
      closeBlock()
      return
    }
    view.dispatch({...blockChange(tool.source,block),annotations:isolateHistory.of('full')})
    closeBlock()
  }
  const replacement=useRef<{item:Resource,group?:Resource[]}|null>(null)
  const [uploadStatus,setUploadStatus]=useState('')
  const access=usePasteAccess()
  const exporting=useRef<AbortController|null>(null)
  const [exportStatus,setExportStatus]=useState('')
  useLayoutEffect(()=>()=>exporting.current?.abort(),[])
  async function download(includeExcerpt=false,offline=false){
    const view=cm.current
    if(!view||exporting.current)return
    if(uploadStatus||coverBusy){notify(coverBusy?'请等封面保存完成后再导出。':'请等正文导入完成后再导出。');return}
    const request=exporting.current=new AbortController()
    const snapshot={source:view.state.doc.toString(),title:draft.title,excerpt:includeExcerpt?draft.excerpt:undefined,cover:draft.cover,images:initial.images}
    setExportStatus('正在准备导出…')
    try{
      const {exportMarkdown,downloadMarkdown}=await import('./markdownExport')
      const file=await exportMarkdown({...snapshot,offline},request.signal,setExportStatus)
      if(!request.signal.aborted){
        downloadMarkdown(file)
        if(file.warning)notify(file.warning)
      }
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
  function pick(kind:FileKind,item?:Resource,group?:Resource[]){
    if(!picker.current)return
    setFileMessage('')
    replacement.current=item?{item,group}:null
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
  function localize(items:Resource[],checked:ReadonlyMap<string,Blob>){
    const view=cm.current
    if(!view)return
    const snapshot=view.state.doc
    closeFiles()
    void imports.enqueue(view.state.selection.main,'正在转存外链图片…',
      (signal,progress)=>saveLinkedPictures(items,signal,(done,total)=>progress('正在转存外链图片 '+done+'/'+total),
        async(src,inner)=>{
          const blob=checked.get(src)??await (await import('./distributionImages')).remotePicture(src,inner)
          return new File([blob],'文章配图',{type:blob.type})
        }),
      (_range,{changes,failed})=>{
        if(cm.current!==view||view.state.doc!==snapshot){
          callbacks.current.notify('正文已修改，原链接已保留，请重新转存。')
          return
        }
        if(changes.length)view.dispatch({annotations:isolateHistory.of('full'),changes})
        callbacks.current.notify(failed?failed+' 张图片仍使用外链，可在「管理文件」中替换。':'已将 '+changes.length+' 张图片存到本机。')
      })
  }
  function batch(matches:PictureMatch[]){
    const view=cm.current
    if(!view||imports.busy)return
    const snapshot=view.state.doc
    setFileMessage('')
    void imports.enqueue(view.state.selection.main,'正在补图…',async(signal,progress)=>{
      try{return await saveMatchedOriginals(matches,signal,(n,total)=>progress('正在补图 '+n+'/'+total))}
      catch(error){
        if(!signal.aborted)setFileMessage(error instanceof Error?error.message:'未能保存原图，请重试。')
      }
    },(_range,result)=>{
      if(!result)return
      if(cm.current!==view||view.state.doc!==snapshot||
          matches.some(m=>m.items.some(i=>snapshot.sliceString(i.from,i.to)!==i.markup))){
        setFileMessage('正文已修改，请重新选择要替换的图片。')
        return
      }
      const {changes,failed}=result
      if(changes.length)view.dispatch({annotations:isolateHistory.of('full'),changes})
      setFileMessage('已补齐 '+changes.length+' 处图片，可一次撤销。'+(failed?failed+' 处未能保存，请检查图片格式和本机空间。':''))
    })
  }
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
    const text=view.state.toText(insert)
    view.dispatch({annotations:isolateHistory.of('full'),changes:{from,to,insert:text},
      selection:cursor.from===from&&cursor.to===to?{anchor:from+text.length}:undefined,scrollIntoView:view.hasFocus})
  }
  function insertPaste(view:EditorView,range:{from:number,to:number},source:string){
    insertAt(view,range,prepareEditorPaste(view.state.doc,range,source))
  }
  function addFiles(files:File[],view:EditorView,item?:Resource,group?:Resource[]){
    if(!files.length)return
    if(item&&(files.length!==1||kindOf(files[0])!==item.kind&&!(item.kind==='image'&&pictureInput(files[0])))){
      setFileMessage('请选一个与原文件类型相同的文件。')
      return
    }
    const snapshot=view.state.doc
    void imports.enqueue(item??view.state.selection.main,'正在保存文件…',async(signal,progress)=>{
      const snippets:string[]=[],failed:string[]=[]
      for(const [index,file] of files.entries()){
        signal.throwIfAborted()
        progress('正在保存 '+(files.length>1?(index+1)+'/'+files.length+' · ':'')+file.name)
        try{
          const original=item?.kind==='file'?file:await incomingFile(file)
          const url=await storeFile(original,signal)
          if(group)return url
          snippets.push(item?replaceResource(item,url):fileMarkup(original.name,url,kindOf(original)))
        }catch(error){
          if(item&&!signal.aborted){
            setFileMessage(error instanceof Error?error.message:'文件保存失败，请重试。')
            return ''
          }
          if(files.length===1)throw error
          failed.push(file.name)
        }
      }
      if(failed.length&&!signal.aborted)callbacks.current.notify(failed.length+' 个文件保存失败：'+failed.slice(0,2).join('、')+(failed.length>2?'等':''))
      return snippets.join('\n\n')
    },(range,source)=>{
      if(group){
        if(cm.current!==view||view.state.doc!==snapshot||group.some(entry=>snapshot.sliceString(entry.from,entry.to)!==entry.markup)){
          setFileMessage('正文已修改，请重新选择要替换的图片。')
          return
        }
        const changes=group.map(entry=>({from:entry.from,to:entry.to,insert:replaceResource(entry,source)}))
        view.dispatch({annotations:isolateHistory.of('full'),changes})
      }else if(item)changeResource({...item,...range},source)
      else insertAt(view,range,source)
    })
  }
  useLayoutEffect(()=>{
    const renderMarkdown=createEditorRenderer()
    const view=new EditorView({parent:host.current!,state:EditorState.create({doc:initial.source,extensions:[
      searchHighlights,
      keymap.of([{key:'Mod-f',run:()=>find()},{key:'Ctrl-h',run:()=>find(true)},{key:'Meta-Alt-f',run:()=>find(true)},
        {key:'Mod-b',run:v=>{wrap(v,'**','**','粗体');return true}},{key:'Mod-i',run:v=>{wrap(v,'*','*','斜体');return true}},
        {key:'Mod-m',run:()=>{editBlock('formula');return true}},...markdownKeymap]),
      // Let the editable DOM paint the native caret, including at column zero on empty lines.
      history(),highlightSpecialChars(),syntaxHighlighting(defaultHighlightStyle,{fallback:true}),
      keymap.of([...defaultKeymap,...historyKeymap]),markdown({extensions:[noteSyntax]}),EditorView.lineWrapping,placeholder('开始写作…'),
      EditorView.contentAttributes.of({'aria-label':'文章正文','aria-multiline':'true',spellcheck:'false'}),
      EditorView.domEventHandlers({paste(event,v){
        const markdown=event.clipboardData?.getData('text/markdown')
        const plain=markdown||event.clipboardData?.getData('text/plain')||''
        const selection=v.state.selection.main
        if(plain&&v.state.doc.length&&insideCode(ensureSyntaxTree(v.state,selection.to)??markdownParser.parse(v.state.doc.toString()),selection)){
          if(!markdown)return false
          event.preventDefault()
          insertAt(v,selection,markdown)
          return true
        }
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
            if(failed)callbacks.current.notify(failed+' 张 Notion 图片未存入草稿，可在「管理文件」中补图或替换。')
            else if(linked)callbacks.current.notify(linked+' 张图片已通过 Notion 原文链接显示，查看这些图片需要联网。')
            return source
          },(range,source)=>insertPaste(v,range,source))
          return true
        }
        const files=Array.from(event.clipboardData?.files||[])
        const html=event.clipboardData?.getData('text/html')
        if(html||plain.includes('![')||plain.includes('[[')||markdown||plain.includes('|')&&/[\r\n]/.test(plain)||hasPasteDefinitions(plain)||clipboardPictureTag.test(plain)||files.length&&plain.includes('\ufffc')){
          const fragment=clipboardSelection(html||'')
          // Desktop screenshot tools may supply both a real file and a
          // temporary image URL that cannot survive a refresh.
          if(files.length===1&&pictureInput(files[0])&&!fragment.content.querySelector(hiddenCandidates)){
            const images=Array.from(fragment.content.querySelectorAll('img'))
            if(!plain.includes('![')&&!fragment.content.textContent?.trim()&&!fragment.content.querySelector('[data-formula],[data-latex],[data-tex],.ztext-math,.ql-formula')&&images.length===files.length&&
              images.every(img=>/^(file:|blob:|cid:|data:image\/|$)/i.test(img.getAttribute('src')||''))){
              event.preventDefault()
              addFiles(files,v)
              return true
            }
          }
          const uri=event.clipboardData?.getData('text/uri-list')
          let paste:ReturnType<typeof platformPaste>
          try{paste=platformPaste(fragment,plain,files,uri)}
          catch(error){
            event.preventDefault()
            callbacks.current.notify(error instanceof Error?error.message:'粘贴内容转换失败，请检查原文格式。')
            return true
          }
          if(typeof paste==='function'){
            event.preventDefault()
            const dingTalk=html&&/data-(?:clipboard-cangjie|cangjie-content|cangjie-leaf-block)\b/i.test(html)
            const tencentDocs=html&&/tdoc-data-src/i.test(html)
            void imports.enqueue(v.state.selection.main,'正在保存粘贴的图片…',async(signal,progress)=>{
              const {source,missing,linked,unloadedYuque,deniedCount,deniedProvider}=await paste(signal,
                (done,total)=>progress('正在保存粘贴的图片 '+done+'/'+total),undefined,undefined,access.ask)
              signal.throwIfAborted()
              if(deniedCount){
                const documentName=dingTalk?'钉钉文档':tencentDocs?'腾讯文档':''
                const count=missing&&documentName?documentName+'有 '+missing+' 处图片未导入。':''
                const provider=deniedProvider==='图床'?'图床':deniedProvider+' '
                callbacks.current.notify(count+provider+'拒绝读取 '+deniedCount+' 处图片，请更新链接后重新复制，或在「管理文件」中补选原图。')
              }
              else if(unloadedYuque&&unloadedYuque===missing)callbacks.current.notify('语雀有 '+unloadedYuque+' 张图未加载。请在原文滚动查看图片后重新复制，或在「管理文件」中补图。')
              else if(missing&&dingTalk)callbacks.current.notify('钉钉文档有 '+missing+' 处图片未导入。请在原文加载后重新复制，或在「管理文件」中补图。')
              else if(missing&&tencentDocs)callbacks.current.notify('腾讯文档有 '+missing+' 处图片未导入。请等原文加载完成后重新复制，或在「管理文件」中补图。')
              else if(missing)callbacks.current.notify(missing+' 处图片未导入，可在「管理文件」中按行号补选原图。')
              else if(linked)callbacks.current.notify(linked+' 张图片已保留原链接，可在「管理文件」中重试转存。')
              return source
            },(range,source)=>insertPaste(v,range,source))
            return true
          }
          const source=paste||markdown
          if(source){
            event.preventDefault()
            void imports.insertReady(selection,source,(range,text)=>insertPaste(v,range,text))
            return true
          }
        }
        // Native plain text normally skips the Markdown importer. Preserve
        // that literal text but wait for a preceding asynchronous paste.
        if(!files.length&&plain&&imports.busy&&v.state.selection.ranges.length===1){
          event.preventDefault()
          void imports.insertReady(selection,plain,(range,text)=>insertAt(v,range,text))
          return true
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
          setPanels(p=>p.find||p.outline?{...p}:p)
        }
      })
    ]})})
    cm.current=view
    setHeading(headingLevel(view.state.doc.line(1).text))
    return ()=>{imports.cancel();cm.current=null;view.destroy()}
  },[initial,imports])
  // Imports may mount in a background tab with an unmeasurable viewport.
  // Re-measure the existing view when it becomes visible, keeping its undo state.
  useEffect(()=>{
    if(mode==='预览')return
    const measure=()=>{if(!document.hidden)cm.current?.requestMeasure()}
    measure()
    document.addEventListener('visibilitychange',measure)
    window.addEventListener('pageshow',measure)
    return ()=>{
      document.removeEventListener('visibilitychange',measure)
      window.removeEventListener('pageshow',measure)
    }
  },[mode])
  const [linked,setLinked]=useState(true)
  useEffect(()=>{
    const target=host.current?.parentElement?.querySelector<HTMLElement>('.md-preview')
    if(mode==='分栏'&&linked&&target&&cm.current)return pairScroll(cm.current.scrollDOM,target)
  },[mode,linked])
  function insert(kind:string){
    const view=cm.current
    if(!view)return
    switch(kind){
      case 'image':case 'video':case 'audio':case 'file':pick(kind);break
      case 'manage':setManaging(true);break
      case 'mark':case 'sup':case 'sub':wrap(view,'<'+kind+'>','</'+kind+'>','文字');break
      case 'inline': wrap(view,tick,tick,'代码');break
      case 'code': editBlock('code');break
      case 'task': prefixLines(view,'- [ ] ');break
      case 'strike': wrap(view,'~~','~~','文字');break
      case 'underline': wrap(view,'<u>','</u>','文字');break
      case 'url-image': wrap(view,'![图片描述](',')','https://');break
      case 'rule': view.dispatch(view.state.replaceSelection('\n\n---\n\n'));view.focus();break
      case 'table': editBlock('table');break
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
      <button aria-label="插入表格" aria-haspopup="dialog" onClick={()=>insert('table')}><Table2/></button>
      <button aria-label="数学公式" aria-keyshortcuts="Control+M Meta+M" aria-haspopup="dialog" onClick={()=>editBlock('formula')}><Sigma/></button>
      <ToolGroup name="结构与代码" icon={Braces} actions={[
        {name:'行内代码',icon:Code,run:()=>insert('inline')},{name:'代码块',icon:FileCode,run:()=>insert('code')},{name:'表格',icon:Table2,run:()=>insert('table')},
        {name:'分隔线',icon:Minus,run:()=>insert('rule')},{name:'链接',icon:LinkIcon,run:()=>run(v=>wrap(v,'[','](https://)','链接文字'))}
      ]}/>
      <button className="tool-section" aria-label="上传图片" onClick={()=>pick('image')}><Picture/></button>
      <button aria-label="上传视频" onClick={()=>pick('video')}><Video/></button>
      <ToolGroup name="媒体与附件" icon={Paperclip} actions={[
        {name:'上传音频',icon:Music2,run:()=>pick('audio')},{name:'上传附件',icon:Paperclip,run:()=>pick('file')},
        {name:'网络图片',icon:ImagePlus,run:()=>insert('url-image')},{name:'管理文件',icon:FolderOpen,run:()=>setManaging(true)},
        {name:'导出 Markdown',icon:Download,run:()=>void download()},
        {name:'导出离线图文包',icon:Download,run:()=>void download(true,true)},
        ...(draft.excerpt?.trim()?[{name:'连同简介导出',icon:Download,run:()=>void download(true)}]:[])
      ]}/>
    </div>}
    <input ref={picker} type="file" hidden onChange={e=>{const files=Array.from(e.target.files||[]);e.target.value='';if(cm.current)void addFiles(files,cm.current,replacement.current?.item,replacement.current?.group);replacement.current=null}}/>
    {panels.find&&view&&index&&<FindBar view={view} index={index} request={panels.find} close={closeFind}/>}
    <div className={'md-workspace'+(mode==='分栏'?' md-split':'')}>
    <div className={'md-panes'+(mode==='分栏'?' paired':'')}>
      <div ref={host} className="md-source" hidden={mode==='预览'}/>
      {mode!=='编辑'&&<ArticleBody body={mode==='分栏'?preview??body:body} className="md-preview" label="文章预览"/>}
    </div>
    {panels.outline&&view&&index&&<EditorOutline view={view} sections={index.sections} preview={mode==='预览'}
      close={()=>setPanels(p=>({...p,outline:false}))}/>}
    </div>
    <ExcerptField article={draft} update={update} editorBody={body}/>
    <div className="md-foot"><div className="history-controls">
      {mode!=='预览'&&<><button aria-label="撤销" onClick={()=>run(undo)}><Undo2/></button><button aria-label="重做" onClick={()=>run(redo)}><Redo2/></button></>}
      {mode!=='预览'&&<button aria-label="查找与替换" aria-keyshortcuts="Control+F Meta+F Control+H Meta+Alt+F" aria-pressed={!!panels.find} onClick={()=>panels.find?closeFind():find()}><Search/></button>}
      <button aria-label="文章大纲" aria-pressed={!!panels.outline} onClick={()=>setPanels(p=>({...p,outline:!p.outline}))}><ListTree/></button>
    </div>
    {saveFailed&&!uploadStatus&&!exportStatus&&<button className="text-action" disabled={coverBusy} onClick={()=>void download(true)}>导出当前稿件</button>}
    {uploadStatus&&<div className="import-progress"><span className="upload-status" role="status">{uploadStatus}</span>
      <button onClick={imports.cancel} aria-label="取消未完成的导入">取消</button></div>}
    {!uploadStatus&&exportStatus&&<div className="import-progress"><span className="upload-status" role="status">{exportStatus}</span>
      <button onClick={()=>exporting.current?.abort()} aria-label="取消导出">取消</button></div>}
    <div className="mode-icons" role="group" aria-label="编辑视图">
      {mode==='分栏'&&<button aria-label="同步滚动" aria-pressed={linked} onClick={()=>setLinked(!linked)}><ArrowDownUp/></button>}
      {modes.map(([name,Icon])=><button key={name} aria-label={name} aria-pressed={mode===name} onClick={()=>{if(name==='预览')setPanels(p=>({...p,find:undefined}));setMode(name)}}><Icon/></button>)}</div></div>
    {tool&&<BlockDialog initial={tool.block} close={closeBlock} save={saveBlock}/>}
    {access.prompt}
    {managing&&<Resources images={initial.images} source={cm.current?.state.doc.toString()??initial.source} close={closeFiles} localize={localize}
      repair={repair} progress={uploadStatus} message={fileMessage} batch={batch}
      locate={item=>{if(mode==='预览')setMode('编辑');locationRequest.current=item;closeFiles()}}
      remove={item=>changeResource(item,'')} replace={(item,group)=>pick(item.kind,item,group)} rename={(item,name)=>changeResource(item,renameResource(item,name))}/>}
  </div>
}

