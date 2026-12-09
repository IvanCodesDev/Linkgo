import {cleanBody, type Draft} from './data'
import {pastedMarkdown} from './markdown'
import {saveTask, saveJuejinResult, type LocalTask} from './tasks'

type Reply = {url?:string,error?:string}
type ExtensionRuntime = {
  sendMessage:(id:string,message:unknown,callback:(result?:Reply)=>void)=>void
  lastError?:{message?:string}
}

async function imageSource(src:string){
  const url=new URL(src,location.href)
  if(url.origin!==location.origin)return url.href
  const response=await fetch(url)
  if(!response.ok)throw new Error('无法读取稿件图片')
  const blob=await response.blob()
  if(!blob.type.startsWith('image/'))throw new Error('稿件包含无法读取的图片')
  return new Promise<string>((resolve,reject)=>{
    const reader=new FileReader()
    reader.onload=()=>resolve(String(reader.result))
    reader.onerror=()=>reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

export async function sendDraft(article:Draft){
  const task:LocalTask={id:crypto.randomUUID(),created:Date.now(),article:{...article,body:cleanBody(article.body)}}
  const juejin=article.targets.includes('juejin')
  if(juejin)task.juejin={state:'sending'}
  await saveTask(task)
  if(!juejin)return task.id
  let result:NonNullable<LocalTask['juejin']>
  try{
    const runtime=(window as Window & {chrome?:{runtime?:ExtensionRuntime}}).chrome?.runtime
    const missing='请在工作台所在浏览器加载 LinkGo 掘金草稿扩展，并登录掘金'
    if(!runtime?.sendMessage)throw new Error(missing)
    const fragment=document.createElement('template')
    fragment.innerHTML=task.article.body
    const markers=new Map<string,string>()
    function marker(src:string){
      if(!src)throw new Error('正文含空图片地址')
      if(!markers.has(src))markers.set(src,'linkgoasset'+crypto.randomUUID().replaceAll('-',''))
      return markers.get(src)!
    }
    for(const image of fragment.content.querySelectorAll('img'))image.setAttribute('src',marker(image.getAttribute('src')||''))
    const cover=article.cover?marker(article.cover):undefined
    const images=await Promise.all(Array.from(markers,async ([src,marker])=>({marker,source:await imageSource(src)})))
    const message={type:'distribute',title:article.title,markdown:pastedMarkdown(fragment.innerHTML),images,cover,excerpt:article.excerpt}
    const url=await new Promise<string>((resolve,reject)=>{
      runtime.sendMessage('egkcbefkcbmbenjgccnggaadcpfejplj',message,reply=>{
        if(runtime.lastError)reject(new Error(runtime.lastError.message?.includes('Receiving end')?missing:'扩展连接中断，请在掘金草稿箱核对结果'))
        else if(reply?.url && /^https:\/\/juejin\.cn\/editor\/drafts\/\d+$/.test(reply.url))resolve(reply.url)
        else reject(new Error(reply?.error||'未收到草稿地址，请检查掘金草稿箱'))
      })
    })
    result={state:'created',url}
  }catch(error){result={state:'error',message:error instanceof Error?error.message:'分发失败'}}
  await saveJuejinResult(task,result)
  return task.id
}
