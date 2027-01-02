import {articlePicturePlan,preparedUpload} from './imageData.js'
import {imageDigest,bindDraftAccount} from './uploadCache.js'
import {documentLink} from './documentLinks.mjs'

const valid=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{5,128}$/.test(value)
const login='请登录飞书并授权云文档'
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))

function client(access){
  if(!access||typeof access!=='string')throw Error(login)
  return async(path,body,method=body?'POST':'GET')=>{
    const headers={Authorization:'Bearer '+access}
    if(body&&!(body instanceof FormData)){
      headers['Content-Type']='application/json'
      body=JSON.stringify(body)
    }
    let response
    for(let attempt=0;attempt<2;attempt++){
      try{
        response=await fetch('https://open.feishu.cn/open-apis/'+path,{method,headers,body,
          cache:'no-store',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(26000)})
        if(method!=='GET'||attempt||response.headers.has('retry-after')||![502,503,504].includes(response.status))break
      }catch{
        if(method!=='GET'||attempt)throw Error('飞书请求超时或网络不可用')
      }
      await pause(450)
    }
    if(response.headers.has('retry-after')||response.status===429)throw Error('飞书暂时限制请求，请稍后重试')
    if(response.status===401)throw Error(login)
    if(response.status===403)throw Error('飞书没有文档或文件夹权限')
    if(!response.ok||response.status===206||response.headers.has('content-range'))throw Error('飞书请求失败（HTTP '+response.status+'）')
    const result=await response.json()
    if(!result||[result.ok,result.success].some(v=>[false,0,'false','0'].includes(v))||
      [result.statusCode,result.errorCode].some(v=>v!=null&&!/^(?:0+|200)$/.test(String(v)))||result.error||result.errors?.length)
      throw Error('飞书未确认文档操作，请稍后重试')
    if([99991663,99991668,99991677].includes(result.code))throw Error(login)
    if(result.code!==0||!result.data)throw Error('飞书未完成文档操作（返回码 '+Number(result.code)+'）')
    return result.data
  }
}

async function identity(call){
  const {open_id}=await call('authen/v1/user_info')
  if(!valid(open_id))throw Error(login)
  return imageDigest('feishu:'+open_id)
}

export async function feishuFolders(access,parent){
  const call=client(access)
  const account=await identity(call)
  if(parent&&!valid(parent))throw Error('飞书文件夹编号无效')
  const folders=parent?[]:[{id:'root',name:'我的空间'}]
  const visited=new Set()
  let next=''
  do{
    const params=new URLSearchParams({page_size:'200'})
    if(parent)params.set('folder_token',parent)
    if(next)params.set('page_token',next)
    const page=await call('drive/v1/files?'+params)
    for(const f of page.files||[])if(f.type==='folder'&&valid(f.token))folders.push({id:f.token,name:f.name})
    if(page.has_more&&(!page.next_page_token||visited.has(page.next_page_token)))throw Error('飞书文件夹列表不完整')
    next=page.has_more?page.next_page_token:''
    visited.add(next)
  }while(next)
  return {account,folders}
}

// Keep complete trees (including tables) in one request and preserve the
// server's top-level order even when the returned block array is shuffled.
export function blockBatches({blocks,first_level_block_ids:roots},limit=500){
  if(!roots?.length||!blocks?.length)throw Error('飞书未转换正文')
  const index=new Map(blocks.map(b=>[b.block_id,b]))
  const seen=new Set(),groups=[]
  function visit(id,tree){
    if(seen.has(id)||!index.has(id))throw Error('飞书文档层级不完整')
    seen.add(id)
    const {parent_id,...node}=index.get(id)
    if(node.table?.property){
      const {merge_info,...property}=node.table.property
      node.table={...node.table,property}
    }
    tree.push(node)
    for(const child of node.children||[])visit(child,tree)
  }
  for(const id of roots){
    const tree=[]
    visit(id,tree)
    if(tree.length>limit)throw Error('飞书单个表格或列表过长，请拆分后重试')
    if(!groups.length||groups.at(-1).descendants.length+tree.length>limit)groups.push({children_id:[],descendants:[],index:-1})
    groups.at(-1).children_id.push(id)
    groups.at(-1).descendants.push(...tree)
  }
  if(seen.size!==blocks.length)throw Error('飞书正文存在未关联的内容')
  return groups
}

// A readback can be paginated and unordered. Only a single unambiguous
// tree may determine which image belongs to which paragraph.
function documentBody(list,id){
  const pages=list.filter(b=>b.block_type===1)
  if(pages.length>1||pages.length===1&&pages[0].block_id!==id)return
  if(list.some(b=>b.document_id!=null&&b.document_id!==id||
    typeof b.block_id!=='string'||!b.block_id.trim()||b.children!=null&&!Array.isArray(b.children)))return
  const body=list.filter(b=>b.block_type!==1)
  const byId=new Map(body.map(b=>[b.block_id,b]))
  if(byId.size!==body.length||byId.has(id))return
  // Some responses omit the root block and list its children directly.
  const nested=new Set(body.flatMap(b=>b.children||[]))
  const roots=pages[0]?.children??body.map(b=>b.block_id).filter(key=>!nested.has(key))
  const stack=roots.map(key=>[key,id]).reverse(),out=[]
  while(stack.length){
    const [key,parent]=stack.pop()
    const item=byId.get(key)
    if(!item||item.parent_id!=null&&item.parent_id!==parent)return
    byId.delete(key)
    out.push(item)
    for(let i=(item.children?.length||0)-1;i>=0;i--)stack.push([item.children[i],key])
  }
  if(!byId.size)return out
}

async function readBack(call,id,title,folder,original,mediaDigest){
  const base='docx/v1/documents/'+id
  const {document}=await call(base)
  if(document?.document_id!==id||document.title!==title)return false
  if(folder!=='root'&&document.folder_token!=null&&document.folder_token!==folder)return false
  const list=[]
  const visited=new Set()
  let next=''
  do{
    const page=await call(base+'/blocks?page_size=500'+(next?'&page_token='+encodeURIComponent(next):''))
    if(!Array.isArray(page.items)||page.items.length+list.length>original.length+1)return false
    list.push(...page.items)
    if(page.has_more&&(!page.page_token||visited.has(page.page_token)))return false
    next=page.has_more?page.page_token:''
    visited.add(next)
  }while(next)
  const text=b=>{
    const value=Object.values(b).flatMap(item=>item?.elements?.map(el=>el.text_run?.content||el.equation?.content||'')||[]).join('')
    return b.code?value.replace(/\r\n?/g,'\n').replace(/\n$/,''):value.replace(/\s/g,'')
  }
  const actual=documentBody(list,id)
  if(!actual||actual.length!==original.length)return false
  const tokens=actual.filter(b=>b.block_type===27).map(b=>b.image?.token)
  if(tokens.some(token=>!valid(token)))return false
  if(mediaDigest&&await imageDigest(JSON.stringify([id,...tokens]))!==mediaDigest)return false
  return actual.every((b,i)=>{
    const source=original[i]
    if(!source||b.block_type!==source.block_type||(b.children?.length??0)!==(source.children?.length??0))return false
    return text(b)===text(source)
  })
}

export async function feishuDraft(article,progress,checkpoint){
  const call=client(article.access)
  const account=await identity(call)
  const target=article.destination
  if(!target||account!==target.account)throw Error('飞书账号已变更，请切回原账号')
  if(target.id!=='root'&&!valid(target.id))throw Error('请选择飞书文件夹')
  await bindDraftAccount('feishu',article.taskId,account,article.verifyOnly)
  const title=article.title.trim()
  if(!title||!article.markdown?.trim())throw Error('请先填写文档标题和正文')
  progress(33,'转换飞书文档')
  // The conversion service returns blocks and image assignments in
  // independent orders. Count only slots in the original Markdown.
  const render=articlePicturePlan('飞书',{html:article.verifyOnly?'':article.html??'',markdown:article.markdown,images:article.images})
  const sources=new Map(),counts=new Map(),links=new Map()
  for(const {marker,source} of article.images){
    if(!/^linkgoasset[a-f0-9]{32}$/.test(marker))throw Error('飞书正文图片位置不完整')
    const url='https://linkgo.invalid/'+marker+'.png'
    links.set(marker,url)
    sources.set(url,source)
  }
  const sourceOrder=render.order.map(key=>links.get(key))
  for(const url of sourceOrder)counts.set(url,(counts.get(url)||0)+1)
  const {markdown:content}=render(links)
  const converted=await call('docx/v1/documents/blocks/convert',{content_type:'markdown',content})
  const groups=blockBatches(converted)
  const pictures=converted.block_id_to_image_urls||[]
  const pendingImages=new Set(converted.blocks.filter(b=>b.block_type===27).map(b=>b.block_id))
  for(const picture of pictures){
    if(!pendingImages.delete(picture.block_id)||!counts.get(picture.image_url))throw Error('飞书图片位置不匹配')
    counts.set(picture.image_url,counts.get(picture.image_url)-1)
  }
  if(pendingImages.size||[...counts.values()].some(n=>n!==0))throw Error('飞书未保留全部正文图片')
  // The conversion lists are unordered. Follow the actual document tree
  // to catch a swapped pair even when all placeholder counts are correct.
  const byBlock=new Map(pictures.map(item=>[item.block_id,item.image_url]))
  const original=groups.flatMap(group=>group.descendants)
  const pictureIds=original.filter(b=>b.block_type===27).map(b=>b.block_id)
  const sequence=pictureIds.map(key=>byBlock.get(key))
  if(sourceOrder.length!==sequence.length||sequence.some((url,i)=>url!==sourceOrder[i]))
    throw Error('飞书转换后的图片顺序不符，已停止写入')
  const pending='飞书未确认保存，请核对云文档'
  let id=article.receiptId
  if(article.verifyOnly){
    const url=documentLink('feishu',id)
    if(!await readBack(call,id,title,target.id,original,article.mediaDigest))throw Error(pending)
    return {url}
  }
  for(const [url,source] of sources){
    const {file,data}=await preparedUpload(source,{portable:true,maxBytes:12*1024*1024})
    if(file.size>20*1024*1024)throw Error('飞书图片超过 20 MB')
    sources.set(url,{file,digest:await imageDigest(data)})
  }
  try{
    progress(45,'创建飞书文档')
    const created=await call('docx/v1/documents',{title,...(target.id==='root'?{}:{folder_token:target.id})})
    id=created.document?.document_id
    if(typeof id!=='string'||id===target.id||created.document.title!=null&&created.document.title!==title||
      target.id!=='root'&&created.document.folder_token!=null&&created.document.folder_token!==target.id)
      throw Error('飞书返回的文档或保存位置不符')
    const url=documentLink('feishu',id)
    await checkpoint(id)
    const base='docx/v1/documents/'+id+'/blocks/'
    const ids=new Map(),assigned=new Set()
    for(const [i,group] of groups.entries()){
      progress(50+Math.floor(i*20/groups.length),'写入第 '+(i+1)+'/'+groups.length+' 组文档内容')
      if(i)await pause(350)
      const saved=await call(base+id+'/descendant?client_token='+crypto.randomUUID(),group)
      const requested=new Set(group.descendants.map(b=>b.block_id))
      for(const {temporary_block_id:temporary,block_id:block} of saved.block_id_relations||[]){
        if(!requested.has(temporary)||ids.has(temporary)||!valid(block)||block===id||assigned.has(block))
          throw Error('飞书返回的文档块编号重复或不符，已停止写入')
        ids.set(temporary,block)
        assigned.add(block)
      }
    }
    if(pictures.some(picture=>!ids.has(picture.block_id)))throw Error('飞书未返回图片块编号')
    const uploaded=new Map(),media=new Map()
    let mediaDigest
    for(const [i,picture] of pictures.entries()){
      progress(70+Math.floor(i*24/pictures.length),'上传第 '+(i+1)+'/'+pictures.length+' 张图片')
      const block=ids.get(picture.block_id)
      const {file,digest}=sources.get(picture.image_url)
      const form=new FormData()
      const name='image.'+file.type.split('/')[1]
      for(const [key,value] of Object.entries({file_name:name,parent_type:'docx_image',parent_node:block,size:String(file.size),extra:JSON.stringify({drive_route_token:id})}))form.append(key,value)
      form.append('file',file,name)
      const upload=await call('drive/v1/medias/upload_all',form)
      if(!valid(upload.file_token))throw Error('飞书未确认图片上传')
      const previous=media.get(upload.file_token)
      if(previous&&previous.digest!==digest)
        throw Error('第 '+(i+1)+' 张图片与第 '+previous.position+' 张图片的文件编号重复，已停止写入')
      if(!previous)media.set(upload.file_token,{digest,position:i+1})
      uploaded.set(picture.block_id,upload.file_token)
      if(uploaded.size===pictures.length){
        // A lost final PATCH can leave a complete but unconfirmed document.
        // Persist only its ordered proof before that last possible change.
        mediaDigest=await imageDigest(JSON.stringify([id,...pictureIds.map(key=>uploaded.get(key))]))
        await checkpoint(id,undefined,null,{mediaDigest})
      }
      await pause(350)
      await call(base+block,{replace_image:{token:upload.file_token}},'PATCH')
    }
    progress(96,'核对飞书文档')
    if(!await readBack(call,id,title,target.id,original,mediaDigest)){
      // Conversion and replacement can become visible after their receipts.
      // Re-read only. Do not resubmit a block, an image or the document.
      await pause(850)
      if(!await readBack(call,id,title,target.id,original,mediaDigest))throw Error('文档内容尚未完整读回')
    }
    return {url}
  }catch(error){
    if(!id&&error.message===login)throw error
    throw Error(pending+'。'+error.message)
  }
}
