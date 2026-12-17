import {mediaRequest,uploadImageX} from './imageX.js'
import {AwsClient} from './vendor/aws4fetch.js'
import {checkJuejin,recoverJuejin,saveJuejin} from './juejinDraft.js'
import {bindDraftAccount} from './uploadCache.js'

const json=response=>response.json()
async function juejin(stage,path){
  const result=await mediaRequest('掘金'+stage,signal=>fetch('https://api.juejin.cn'+path,{credentials:'include',signal}),json)
  if(Number(result.err_no)!==0||!result.data){
    const detail=String(result.err_msg||'未返回数据').slice(0,100)
    if(/not logged in|login required|未登[录陆]|请先登[录陆]/i.test(detail))throw new Error('请登录掘金后继续分发')
    throw new Error('掘金'+stage+'失败（'+result.err_no+'）：'+detail)
  }
  return result.data
}

async function uploader(uuid){
  const {token:keys}=await juejin('获取图片上传凭证','/imagex/v2/gen_token?aid=2608&client=web&uuid='+uuid)
  if(!keys?.AccessKeyId||!keys.SecretAccessKey||!keys.SessionToken)throw new Error('掘金未返回完整的图片上传凭证')
  return new AwsClient({accessKeyId:keys.AccessKeyId,secretAccessKey:keys.SecretAccessKey,sessionToken:keys.SessionToken,service:'imagex',region:'cn-north-1'})
}

async function upload(source,session,refreshing){
  if(!/^(data:image\/|https:\/\/)/i.test(source))throw new Error('图片地址无效')
  const file=await mediaRequest('掘金读取原图',signal=>fetch(source,{credentials:'omit',referrerPolicy:'no-referrer',signal}),r=>r.blob())
  if(!file.type.startsWith('image/')||!file.size)throw new Error('图片来源没有返回图片')
  return uploadImageX(file,{serviceId:'73owjymdk6',platform:'掘金',session,getClient:()=>uploader(session.uuid),refreshing})
}

export async function distributeJuejin({taskId,title,markdown,images,cover,coverFirst,excerpt,verifyOnly,confirmedNoDraft,receiptId,requireDraftId},report,recordId,onFirstImage){
  const user=await juejin('检查登录状态','/user_api/v1/user/get')
  if(!user.user_id||user.user_id==='0')throw new Error('请先在当前浏览器登录掘金')
  await bindDraftAccount('juejin',taskId,user.user_id,verifyOnly)
  const key='juejin-draft:'+user.user_id+':'+taskId
  const saved=(await chrome.storage.local.get(key))[key]
  if(saved?.firstImage)onFirstImage?.()
  if(receiptId&&saved?.id&&receiptId!==saved.id)throw Error('掘金草稿编号不一致，已停止核对')
  if(saved?.id||receiptId){
    const id=saved?.id||receiptId
    if(!/^[1-9]\d+$/.test(id))throw Error('掘金草稿编号无效，请核对草稿箱')
    await recordId?.(id)
    // The pre-submit fingerprint survives even if storage filled up just
    // after the platform returned its ID. Do not search by title here.
    if(!saved?.id&&!saved?.expected)throw Error('缺少掘金正文核对记录，请核对原草稿')
    return checkJuejin({...saved,id},title,markdown,report)
  }
  if(requireDraftId)throw Error('缺少掘金原草稿编号，请核对草稿箱')
  if(verifyOnly||saved?.expected){
    const url=await recoverJuejin(key,saved,title,markdown,images,
      confirmedNoDraft&&!verifyOnly?(_,label)=>report(35,label):report,recordId)
    if(url)return url
    if(verifyOnly||!confirmedNoDraft)throw new Error('未确认掘金草稿编号，请核对草稿箱')
  }
  report(40,images.length?'准备上传图片':'账号已确认')
  let coverUrl=''
  let checkpoint
  if(images.length){
    const uuid=crypto.randomUUID().replaceAll('-','')
    const session={uuid}
    // Markers change on every attempt. Use a source digest scoped to this
    // account and task. Cache only committed object keys, never credentials.
    const resume=Date.now()-saved?.startedAt<30*60*1000
    const uploaded=resume?saved.uploaded||{}:{}
    const startedAt=resume?saved.startedAt:Date.now()
    checkpoint={uploaded,startedAt}
    for(const [index,{marker,source}] of images.entries()){
      const position=(index+1)+'/'+images.length
      const progress=40+Math.floor(40*index/images.length)
      try{
        const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(source))
        const digest=Array.from(new Uint8Array(hash)).join(',')
        if(!uploaded[digest]){
          report(progress,'上传图片 '+position)
          uploaded[digest]=await upload(source,session,(label='重新申请图片地址')=>report(progress,label+' '+position))
          await chrome.storage.local.set({[key]:checkpoint})
        }else report(progress,'复用已上传图片 '+position)
        report(progress,'获取图片链接 '+position)
        const query=new URLSearchParams({aid:'2608',uuid,uri:uploaded[digest],img_type:'private'})
        const data=await juejin('获取图片链接','/imagex/v2/get_img_url?'+query)
        const url=data.main_url||data.backup_url
        if(!url?.startsWith('https://'))throw new Error('掘金未返回图片链接')
        markdown=markdown.replaceAll(marker,()=>url)
        if(cover===marker)coverUrl=url
      }catch(error){
        if(error.message.startsWith('请登录'))throw error
        throw new Error('掘金第 '+position+' 张图片：'+error.message.replace(/^掘金/,''))
      }
    }
  }
  const current=await juejin('核对账号','/user_api/v1/user/get')
  if(String(current.user_id)!==String(user.user_id))throw new Error('掘金账号已切换，请确认后重试')
  return saveJuejin({key,title,markdown,coverUrl,coverFirst,excerpt,checkpoint,useEditor:!!saved?.expected,onFirstImage},report,recordId)
}
