import {articleSource,captureArticle} from './articleSource.js'
import {bundledOrigin,openImport,lastStudio,studioPage} from './sourceTransfer.js'
import {notionPage} from './notionBridge.js'

const title=document.querySelector('#title')
const summary=document.querySelector('#summary')
const button=document.querySelector('#open')
const shortcuts=document.querySelector('nav')
const bundled=bundledOrigin()
const openStudio=async()=>chrome.tabs.create({url:studioPage(await lastStudio())})

function show(label,detail,action,run){
  title.textContent=label
  summary.textContent=detail
  button.textContent=action
  button.disabled=false
  button.hidden=false
  if(bundled){
    shortcuts.hidden=false
    shortcuts.firstElementChild.hidden=run===openStudio
  }
  button.onclick=async()=>{
    button.disabled=true
    try{await run()}
    catch(error){summary.textContent=error.message||'操作失败，请重试'}
    finally{button.disabled=false}
  }
}

async function readCurrent(tab,source,documentId){
  const target={tabId:tab.id}
  if(documentId)target.documentIds=[documentId]
  const request=chrome.scripting.executeScript({target,func:captureArticle,args:[source.platform,tab.url]})
  let timer
  try{
    const frames=await Promise.race([request.catch(()=>null),new Promise(resolve=>{
      timer=setTimeout(()=>resolve(undefined),8000)
    })])
    if(frames===undefined)throw Error('读取超时，请等待文章加载后重试')
    const frame=frames?.[0]
    if(documentId&&frame?.documentId!==documentId)throw Error('页面已切换，请重新读取')
    if(!frame?.result||frame.result.error)throw Error(frame?.result?.error||'请等待正文加载后重试')
    return frame
  }finally{clearTimeout(timer)}
}

async function scan(){
  try{
    const [tab]=await chrome.tabs.query({active:true,currentWindow:true})
    if(bundled&&(!tab?.url||(!notionPage(tab.url)&&!articleSource(tab.url)))){
      show('创作工作台','在本机编辑文章、管理稿件或分发到已登录的平台。','打开文章编辑器',openStudio)
      return
    }
    if(!tab?.url)throw new Error('未读到当前页面地址，请在原文加载后重试')
    if(notionPage(tab?.url)){
      show('Notion 文章','点击文章右上角的 LinkGo，即可导入或选择平台分发。','打开文章编辑器',openStudio)
      return
    }
    const source=articleSource(tab?.url)
    if(!source){
      show('未识别到可导入的文章','请在 CSDN 或微信公众号的已发表文章页打开 LinkGo。','仅打开文章编辑器',openStudio)
      return
    }
    const frame=await readCurrent(tab,source)
    const {title:headline,count}=frame.result
    const name=source.platform==='csdn'?'CSDN':'微信公众号'
    show(headline,name+' · '+count+' 张图片','导入到文章编辑器',async()=>{
      const current=await chrome.tabs.get(tab.id)
      if(current.url!==tab.url||current.pendingUrl||current.discarded)throw new Error('页面已切换，请重新打开 LinkGo')
      // The original page may hydrate or become a restricted preview while
      // the popup is open. Read the same document again on explicit import.
      let latest
      try{
        latest=(await readCurrent(tab,source,frame.documentId)).result
        if(latest.title!==headline||latest.count!==count)throw Error('标题或图片数量已变化，请重新读取并核对')
      }catch(error){
        show('暂时无法导入',error.message,'重新读取',scan)
        return
      }
      await openImport({...latest,source},await lastStudio())
    })
  }catch(error){
    show('暂时无法导入',error.message||'请等待原文加载后重试','重新读取',scan)
  }
}
void scan()
