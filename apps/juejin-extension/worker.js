import {AwsClient} from './vendor/aws4fetch.js'

const api = 'https://api.juejin.cn'
const studio = new Set(['http://127.0.0.1:5176', 'http://localhost:5176'])
async function request(url, options = {}) {
  const response = await fetch(url, {...options, signal: AbortSignal.timeout(45000)})
  if (!response.ok) throw new Error('请求失败 HTTP ' + response.status + ' · ' + new URL(url).hostname + new URL(url).pathname)
  return response
}
async function juejin(path, options) {
  const response=await request(api+path,{credentials:'include',...options})
  const result=await response.json()
  if(result.err_no || !result.data)throw new Error(result.err_msg||'掘金未返回结果')
  return result.data
}
function crc32(bytes) {
  let crc = -1
  for (const byte of bytes) {
    crc ^= byte
    for (let i=0; i<8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return ((crc ^ -1) >>> 0).toString(16).padStart(8,'0')
}
async function upload(source, client, uuid) {
  if (!/^data:image\//i.test(source) && !/^https:\/\//i.test(source)) throw new Error('图片地址无效')
  const file = await (await request(source, {credentials:'omit',referrerPolicy:'no-referrer'})).blob()
  if (!file.type.startsWith('image/')) throw new Error('图片来源没有返回图片')
  const endpoint = new URL('https://imagex.bytedanceapi.com/')
  endpoint.search = new URLSearchParams({Action:'ApplyImageUpload',Version:'2018-08-01',ServiceId:'73owjymdk6'})
  async function signed(method) {
    const req = await client.sign(endpoint.href,{method})
    return (await request(req.url,{method,headers:req.headers})).json()
  }
  const address = (await signed('GET')).Result?.UploadAddress
  const store = address?.StoreInfos?.[0]
  if (!store || !address.UploadHosts?.length) throw new Error('掘金未分配图片上传地址')
  const bytes = new Uint8Array(await file.arrayBuffer())
  await request('https://'+address.UploadHosts[0]+'/'+store.StoreUri,{
    method:'PUT',headers:{Authorization:store.Auth,'Content-Type':file.type,'Content-CRC32':crc32(bytes)},body:bytes
  })
  endpoint.searchParams.set('Action','CommitImageUpload')
  endpoint.searchParams.set('SessionKey',address.SessionKey)
  const result = (await signed('POST')).Result
  if (!result?.Results?.some(item=>item.Uri===store.StoreUri && item.UriStatus===2000)) throw new Error('图片提交未获确认')
  const query = new URLSearchParams({aid:'2608',uuid,uri:store.StoreUri,img_type:'private'})
  const data = await juejin('/imagex/v2/get_img_url?'+query)
  const url = data.main_url || data.backup_url
  if (!url?.startsWith('https://')) throw new Error('掘金未返回图片链接')
  return url
}
async function distribute({title,markdown,images,cover,excerpt}) {
  const user=await juejin('/user_api/v1/user/get')
  if(!user.user_id || user.user_id==='0')throw new Error('请先在当前浏览器登录掘金')
  let coverUrl=''
  if (images.length) {
    const uuid=crypto.randomUUID().replaceAll('-','')
    const {token:keys}=await juejin('/imagex/v2/gen_token?aid=2608&client=web&uuid='+uuid)
    const client=new AwsClient({accessKeyId:keys.AccessKeyId,secretAccessKey:keys.SecretAccessKey,sessionToken:keys.SessionToken,service:'imagex',region:'cn-north-1'})
    for (const {marker,source} of images) {
      const url=await upload(source,client,uuid)
      markdown=markdown.replaceAll(marker,()=>url)
      if (cover===marker) coverUrl=url
    }
  }
  const tab=await chrome.tabs.create({url:'https://juejin.cn/editor/drafts/new'})
  for(let i=0;i<90;i++){
    const current=await chrome.tabs.get(tab.id)
    if(current.status==='complete' && current.url==='https://juejin.cn/editor/drafts/new')break
    await new Promise(resolve=>setTimeout(resolve,500))
  }
  const [{result}]=await chrome.scripting.executeScript({
    target:{tabId:tab.id},world:'MAIN',func:fillOfficialEditor,args:[title,markdown,coverUrl,excerpt||'']
  })
  if(!result?.url)throw new Error(result?.error||'未确认保存，请到掘金草稿箱核对')
  return result.url
}
// Runs in the newly opened editor tab so the normal autosave uses the author's session.
async function fillOfficialEditor(title,markdown,coverUrl,excerpt){
  try{
    const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
    let cm,input
    for(let i=0;i<120;i++){
      cm=document.querySelector('.CodeMirror')?.CodeMirror
      input=document.querySelector('input.title-input')
      if(cm && input)break
      await wait(250)
    }
    if(!cm || !input)throw new Error('掘金编辑器未就绪，请检查登录状态')
    if(location.pathname!=='/editor/drafts/new'||input.value||cm.getValue().trim())throw new Error('当前不是空白新稿，已停止填写')
    if(input.maxLength>0 && title.length>input.maxLength)throw new Error('标题超过掘金长度限制')
    const summary=document.querySelector('.summary textarea')
    if(excerpt && (!summary || (summary.maxLength>0 && excerpt.length>summary.maxLength)))throw new Error('摘要无法完整写入掘金编辑器')
    const coverInput=document.querySelector('.form-item-content input[type=file]')
    if(coverUrl){
      if(!coverInput)throw new Error('未找到掘金封面上传入口')
      const response=await fetch(coverUrl)
      if(!response.ok)throw new Error('无法读取所选封面')
      const blob=await response.blob()
      const files=new DataTransfer()
      files.items.add(new File([blob],'cover.'+(blob.type.split('/')[1]||'png'),{type:blob.type}))
      coverInput.files=files.files
      coverInput.dispatchEvent(new Event('change',{bubbles:true}))
    }
    input.value=title
    input.dispatchEvent(new Event('input',{bubbles:true}))
    cm.setValue(markdown)
    if(excerpt){summary.value=excerpt;summary.dispatchEvent(new Event('input',{bubbles:true}))}
    for(let i=0;i<60;i++){
      await wait(1000)
      if(!/^\/editor\/drafts\/\d+$/.test(location.pathname))continue
      const id=location.pathname.split('/').pop()
      if(input.value===title && cm.getValue()===markdown && (!excerpt||summary.value===excerpt)){
        return {url:'https://juejin.cn/editor/drafts/'+id}
      }
      await wait(1000)
    }
    throw new Error('掘金未确认保存完整稿件，请检查已打开的编辑器')
  }catch(error){return {error:error.message}}
}
chrome.runtime.onMessageExternal.addListener((message,sender,reply)=>{
  if (!studio.has(sender.origin) || sender.frameId!==0 || message.type!=='distribute') return
  distribute(message).then(url=>reply({url}),err=>reply({error:err.message}))
  return true
})
