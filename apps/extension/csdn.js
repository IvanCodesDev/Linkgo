import {withDraftTab} from './draftTabs.js'
export async function csdnDraft({title,markdown,images},report){
  return withDraftTab('https://editor.csdn.net/md/', async tab=>{
    report(45,'打开草稿编辑器')
    for(let i=0;i<120;i++){
      await new Promise(r=>setTimeout(r,250))
      const current=await chrome.tabs.get(tab.id)
      if(current.status==='complete'){
        if(!current.url?.startsWith('https://editor.csdn.net/'))throw new Error('请登录 CSDN')
        break
      }
    }
    for(const {source,marker} of images)markdown=markdown.replaceAll(marker,()=>source)
    report(80,'写入正文并核对换行')
    const [{result}]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func:fill,args:[title,markdown]})
    if(!result?.url)throw new Error(result?.error||'CSDN 未返回草稿地址，请核对草稿箱')
    return result
  })
}

async function fill(title,markdown){
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
  for(let i=0;i<100;i++){
    const input=document.querySelector('input.article-bar__title,input[placeholder*="文章标题"]')
    const editor=document.querySelector('.editor__inner[contenteditable=true],.cledit[contenteditable=true],.CodeMirror')
    if(!input||!editor){await wait(200);continue}
    if(input.value.trim() || (editor.CodeMirror?.getValue()??editor.innerText).trim())return {error:'当前编辑器已有内容，请先保存原稿'}
    if(input.maxLength>0&&title.length>input.maxLength)return {error:'标题超过 CSDN 长度限制'}
    input.value=title;input.dispatchEvent(new Event('input',{bubbles:true}))
    const source=markdown.replace(/\r\n?/g,'\n')
    if(editor.CodeMirror)editor.CodeMirror.setValue(source)
    else{
      editor.focus()
      const clipboardData=new DataTransfer()
      clipboardData.setData('text/plain',source)
      const paste=new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true})
      if(editor.dispatchEvent(paste) && !editor.textContent.trim()){
        // A single text node keeps literal newlines in editors that read textContent.
        const span=document.createElement('span')
        span.style.whiteSpace='pre-wrap'
        span.textContent=source
        if(!document.execCommand('insertHTML',false,span.outerHTML))return {error:'CSDN 编辑器未接收正文'}
      }
    }
    await wait(500)
    const written=editor.CodeMirror?.getValue()??editor.textContent
    const normalized=written.replace(/\r\n?/g,'\n')
    if(normalized!==source && normalized!==source+'\n')return {error:'CSDN 编辑器中的正文或换行与原稿不一致，请核对已打开的草稿'}
    const save=Array.from(document.querySelectorAll('button')).find(b=>/^(保存草稿|存草稿)$/.test(b.innerText.trim()))
    if(!save)return {error:'未找到保存草稿按钮，请核对已打开的 CSDN 编辑器'}
    save.click()
    for(let i=0;i<80;i++){
      const id=new URL(location.href).searchParams.get('articleId')
      if(id && /^\d+$/.test(id))return {url:'https://editor.csdn.net/md?articleId='+id}
      await wait(250)
    }
    return {error:'未收到草稿编号，请先核对 CSDN 草稿箱'}
  }
  return {error:'CSDN 编辑器未就绪，请检查创作权限'}
}

