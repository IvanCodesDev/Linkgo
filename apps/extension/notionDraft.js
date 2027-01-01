import {connected,notionId,readConnection} from './notionApi.js'
import {imageDigest,uploadCache} from './uploadCache.js'
import {imageData} from './imageData.js'
import {documentLink} from './documentLinks.mjs'

export async function notionFolders(){
  const {target}=await connected()
  return {account:target.account,folders:[{id:target.id,name:target.label}]}
}
export async function notionStatus(){
  try{await connected();return 'in'}
  catch(error){return error.message.startsWith('请连接 Notion')?'out':'unknown'}
}

const maxBytes=5*1024*1024
async function upload(call,data,reserved){
  const blob=await (await fetch(data)).blob()
  if(!blob.size||blob.size>maxBytes)throw Error('Notion 图片需在 5 MB 以内')
  const filename='linkgo.'+blob.type.split('/')[1]
  const start=await call('file_uploads',{mode:'single_part',filename,content_type:blob.type})
  const id=notionId(start.id)
  // The send endpoint writes to this ID. Check it before sending any bytes,
  // including when a resumed task encounters the files in a new order.
  if(reserved.has(id))throw Error('图片上传编号重复，已停止写入')
  if(start.status&&start.status!=='pending')throw Error('图片上传位置不可用')
  reserved.add(id)
  const form=new FormData()
  form.append('file',blob,filename)
  const saved=await call('file_uploads/'+id+'/send',form)
  if(saved.status!=='uploaded'||notionId(saved.id)!==id)throw Error('Notion 未确认图片上传')
  const expiresAt=Date.parse(saved.expiry_time)
  if(saved.expiry_time!=null&&!Number.isFinite(expiresAt))throw Error('图片上传凭证有效期无效')
  return {fileId:saved.id,expiresAt}
}

// Lists can carry a second level of content, including an image reused
// as a cover. Do not mutate the marker tree needed for later readback.
function withUploads(blocks,files){
  return blocks.map(block=>{
    const {type}=block
    if(type==='image')return {type,image:{...files.get(block.image.marker),caption:block.image.caption}}
    const data=block[type]
    return type!=='table'&&data?.children?.length?
      {...block,[type]:{...data,children:withUploads(data.children,files)}}:block
  })
}

// Reserve space for page metadata. Table rows and list children count
// against the request limit even though their parent occupies one slot.
export function batches(blocks){
  const groups=[]
  const encoder=new TextEncoder()
  let size=0,count=0,group=[]
  for(const block of blocks){
    const bytes=encoder.encode(JSON.stringify(block)).length+1
    const nested=block[block.type]?.children??[]
    if(nested.length>100||nested.some(child=>child[child.type]?.children?.length))throw Error('Notion 子项过多或层级过深，请拆分列表或表格')
    const items=1+nested.length
    if(bytes>440000||items>1000)throw Error('Notion 单个内容块过大，请拆分表格或代码')
    if(size+bytes>440000||count+items>1000||group.length===100){
      groups.push(group)
      group=[]
      size=count=0
    }
    group.push(block)
    size+=bytes
    count+=items
  }
  if(group.length)groups.push(group)
  return groups
}

async function children(call,id){
  const result=[]
  const cursors=new Set()
  let cursor=''
  for(;;){
    const page=await call('blocks/'+notionId(id)+'/children?page_size=100'+(cursor?'&start_cursor='+encodeURIComponent(cursor):''))
    if(!Array.isArray(page.results))throw Error('Notion 未返回正文')
    result.push(...page.results)
    if(!page.has_more){
      if(page.next_cursor)throw Error('Notion 正文分页不完整')
      return result
    }
    cursor=page.next_cursor
    if(typeof cursor!=='string'||!cursor||cursors.has(cursor))throw Error('Notion 正文分页不完整')
    cursors.add(cursor)
  }
}
const plain=runs=>runs?.map(item=>item.equation?.expression??item.text?.content??item.plain_text).join('').replace(/\r\n/g,'\n')
function stored(file){
  if(file?.type!=='file'||typeof file.file?.url!=='string')return false
  try{
    const url=new URL(file.file.url)
    return url.protocol==='https:'&&!url.username&&!url.password&&url.pathname!=='/'
  }catch{return false}
}
// Notion can merge or split adjacent text runs and materialize default
// annotations. Compare the formatting spans rather than API run boundaries.
function spans(runs=[]){
  const parts=[]
  for(const run of runs){
    const a=run.annotations||{}
    const style=JSON.stringify([run.equation?'equation':'text',run.text?.link?.url??run.href??'',
      !!a.bold,!!a.italic,!!a.strikethrough,!!a.underline,!!a.code,a.color||'default'])
    const value=plain([run])
    if(!value)continue
    if(!run.equation&&parts.at(-1)?.style===style)parts.at(-1).value+=value
    else parts.push({style,value})
  }
  return JSON.stringify(parts)
}
function pageMismatch(page,id,target,title,partial=false){
  if(notionId(page.id)!==id||id===target.id||page.archived||page.in_trash||
    (page.object&&page.object!=='page'))return '页面或保存位置不符'
  const parent=page.parent
  if((parent||!partial)&&(target.id==='private'?
    parent?.type!=='workspace'||parent.workspace===false:
    (parent?.type&&parent.type!=='page_id')||notionId(parent?.page_id)!==target.id))
    return '页面或保存位置不符'
  if((page.properties?.title||!partial)&&plain(page.properties?.title?.title)!==title)return '页面标题不符'
  return ''
}
async function difference(call,id,target,article){
  const page=await call('pages/'+id)
  const reason=pageMismatch(page,id,target,article.title)
  if(reason)return reason
  if(article.cover&&!stored(page.cover))return '封面尚未载入'
  return compareBlocks(call,id,article.blocks)
}

async function compareBlocks(call,id,blocks,parent=''){
  const actual=await children(call,id)
  if(actual.length!==blocks.length)return (parent?parent+'子项':'正文块')+'数量不符（'+actual.length+'/'+blocks.length+'）'
  for(const [index,block] of blocks.entries()){
    const {type}=block
    const item=actual[index],expected=block[type],saved=item[type]
    const at=parent+'第 '+(index+1)+(parent?' 个子项':' 个内容块')
    if(type!==item.type||!saved)return at+'类型不符'
    if(plain(expected.rich_text)!==plain(saved.rich_text))return at+'文字不符'
    if(spans(expected.rich_text)!==spans(saved.rich_text))return at+'行内格式、链接或公式不符'
    if(type==='image'&&(!stored(saved)||plain(saved.caption)!==plain(expected.caption)))return at+'图片或图注不符'
    if(type==='equation'&&saved.expression!==expected.expression)return at+'公式不符'
    if(type==='code'&&saved.language!==expected.language)return at+'代码语言不符'
    if(type==='to_do'&&saved.checked!==expected.checked)return at+'勾选状态不符'
    if(type==='table'){
      if(saved.table_width!==expected.table_width||!!saved.has_column_header!==expected.has_column_header||
        !!saved.has_row_header!==expected.has_row_header)return at+'表头或列数不符'
      const rows=await children(call,item.id)
      if(rows.length!==expected.children.length)return at+'表格行数不符'
      for(const [r,row] of expected.children.entries()){
        const cells=rows[r].table_row?.cells
        if(cells?.length!==row.table_row.cells.length||
          row.table_row.cells.some((runs,c)=>spans(runs)!==spans(cells[c])))return at+'表格第 '+(r+1)+' 行不符'
      }
    }else if(expected.children?.length){
      if(item.has_children===false||!item.id)return at+'子项未读回'
      const reason=await compareBlocks(call,item.id,expected.children,at)
      if(reason)return reason
    }else if(item.has_children)return at+'子项数量不符'
  }
  return ''
}

export async function notionDraft(article,progress,checkpoint){
  if(!checkpoint||article.openOnly||article.repair)throw Error('请从工作台分发到 Notion')
  const {call,target}=await connected()
  const chosen=article.destination
  if(chosen?.account!==target.account||chosen.id!==target.id)
    throw Error('Notion 账号或保存位置已更改，请恢复原连接或重新选择位置')
  if(!article.title?.trim()||article.title.length>2000||!article.blocks?.length)
    throw Error('请填写 Notion 页面标题和正文，标题最多 2000 个字符')
  let id
  if(article.verifyOnly){
    if(!article.receiptId)throw Error('缺少 Notion 页面编号，请先核对保存结果')
    id=notionId(article.receiptId)
  }else{
    const all=article.blocks.flatMap(b=>[b,...(b[b.type]?.children||[])])
    const markers=new Set(all.filter(b=>b.type==='image').map(b=>b.image.marker))
    if(article.cover)markers.add(article.cover)
    const files=new Map()
    if(markers.size!==article.images.length||article.images.some(img=>!markers.has(img.marker)))throw Error('Notion 图片位置不完整')
    if(new Set(article.images.map(img=>img.marker)).size!==markers.size)throw Error('Notion 图片位置重复')
    // Validate the exact request shape before uploading anything, including
    // legacy clients where the editor did not split blocks by UTF-8 size.
    if(markers.size)batches(withUploads(article.blocks,{get:()=>({type:'file_upload',file_upload:{id:'0'.repeat(36)}})}))
    const cache=await uploadCache('notion',article.taskId,target.account)
    const refs=new Map()
    const previous=cache.reservedFileIds?.()||[]
    const reserved=new Set(previous.map(notionId))
    if(reserved.size!==previous.length){
      await cache.clear()
      throw Error('Notion 图片上传编号重复，请重试此平台')
    }
    for(const [i,img] of article.images.entries()){
      const percent=32+Math.floor(38*i/article.images.length)
      const position='第 '+(i+1)+'/'+article.images.length+' 张图片'
      progress(percent,'上传'+position)
      try{
        const data=await imageData(img.source,{portable:true,maxBytes})
        const digest=await imageDigest(data)
        const reuse=()=>progress(percent,'复用'+position)
        if(refs.has(digest))reuse()
        const ref=refs.get(digest)??await cache.use(data,()=>upload(call,data,reserved),'image',reuse,digest)
        refs.set(digest,ref)
        files.set(img.marker,{type:'file_upload',file_upload:{id:ref.fileId}})
      }catch(error){
        if(error.message.startsWith('请连接 Notion'))throw error
        throw Error('Notion '+position+'上传失败：'+error.message)
      }
    }
    if([...refs.values()].some(ref=>ref.expiresAt<=Date.now()+60000))throw Error('Notion 图片上传凭证即将过期，请重试此平台')
    const groups=batches(withUploads(article.blocks,files))
    const page={
      ...(target.id==='private'?{}:{parent:{type:'page_id',page_id:target.id}}),
      properties:{title:{title:[{type:'text',text:{content:article.title}}]}},
      ...(article.cover?{cover:files.get(article.cover)}:{}),
      children:groups[0]
    }
    // Recheck the selected location after a long image upload. A disconnect
    // or a switch to a shared page in another tab must cancel this write.
    const current=(await readConnection())?.target
    if(current?.account!==target.account||current.id!==target.id)throw Error('Notion 连接发生变化，请重新确认保存位置')
    progress(72,'创建 Notion 页面')
    let acknowledged=false
    try{
      const created=await call('pages',page)
      acknowledged=true
      const candidate=notionId(created.id)
      let reason=pageMismatch(created,candidate,target,article.title,true)
      // An ID alone is not sufficient authority to append the next batch.
      if(!reason&&groups.length>1&&(!created.parent||!created.properties?.title))
        reason=pageMismatch(await call('pages/'+candidate),candidate,target,article.title)
      if(reason)throw Error(reason)
      id=candidate
      await checkpoint(id)
      await cache.clear()
      for(let i=1;i<groups.length;i++){
        progress(72+Math.floor(20*i/groups.length),'写入第 '+(i+1)+'/'+groups.length+' 组内容')
        const connection=(await readConnection())?.target
        if(connection?.account!==target.account||connection.id!==target.id)throw Error('Notion 连接发生变化，请核对原页面')
        try{
          await call('blocks/'+id+'/children',{children:groups[i]},'PATCH')
        }catch(error){
          // An append may have succeeded despite a lost response. Never replay
          // it. Only continue after reading back the exact expected prefix.
          if(error.rejected)throw error
          const written=groups.slice(0,i+1).reduce((sum,part)=>sum+part.length,0)
          const reason=await difference(call,id,target,{...article,blocks:article.blocks.slice(0,written)})
          if(reason)throw Error('第 '+(i+1)+'/'+groups.length+' 组写入待核对，'+reason)
          if(i===groups.length-1)return {url:documentLink('notion',id)}
        }
      }
    }catch(error){
      if(!acknowledged&&error.rejected)throw error
      throw Error('Notion 未确认保存，请核对页面。'+error.message)
    }
  }
  progress(94,'核对 Notion 页面和图片')
  try{
    let reason
    for(let i=0;i<3;i++){
      if(i)await new Promise(resolve=>setTimeout(resolve,800*i))
      reason=await difference(call,id,target,article)
      if(!reason)return {url:documentLink('notion',id)}
    }
    throw Error(reason)
  }catch(error){
    if(error.message.startsWith('请连接 Notion'))throw error
    throw Error('Notion 未确认保存，请核对页面。'+error.message)
  }
}
