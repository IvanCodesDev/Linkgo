// Read-back evidence travels with the saved receipt, including when Studio
// reconnects after the worker has finished. Never store article text, file
// names, editor URLs, platform responses or DOM in the evidence.
const fields={
  title:['match'],
  body:['markdown','text','blocks','html','file'],
  images:['references','count','positions','loaded','bytes','files','links'],
  tables:['source','count','grid','cells','changed'],
  formulas:['source','equations'],
  code:['source','text','count','changed'],
  excerpt:['match','field'],
  cover:['reference','bytes','file']
}

// A single flag per composer position, including a leading cover. A link
// (l), a placeholder (p) or just a number inside an outer text link (t).
// The checkpoint and report never need to keep the image addresses.
export function readPicturePlan(value,platform){
  if((platform==='reddit'||platform==='stackoverflow')&&typeof value==='string'&&
    value.length>0&&value.length<=8192&&!/[^lpt]/.test(value))return value
}

export function readIntegrity(value,platform){
  if(!value||value.version!==1||value.platform!==platform||typeof platform!=='string'||Array.isArray(value))return
  const safe={version:1,platform}
  let found=false
  for(const [key,allowed] of Object.entries(fields)){
    const check=value[key]
    if(check===undefined)continue
    if(!allowed.includes(check))return
    safe[key]=check
    found=true
  }
  const documentBody=(platform==='dingtalk'||platform==='tencentdocs'||platform==='feishu')&&safe.body==='text'
  if(documentBody&&value.listNumbering==='changed')safe.listNumbering='changed'
  if(documentBody&&value.wordSpacing==='changed')safe.wordSpacing='changed'
  if(documentBody&&['match','changed'].includes(value.headings)){
    safe.headings=value.headings
    const n=value.changedHeading
    if(value.headings==='changed'&&Number.isSafeInteger(n)&&n>0&&n<=8192)safe.changedHeading=n
  }
  if(documentBody&&['count','loaded'].includes(safe.images)&&['match','adjacent','changed'].includes(value.imagePositions)){
    safe.imagePositions=value.imagePositions
    const n=value.changedImage
    if(value.imagePositions==='changed'&&Number.isSafeInteger(n)&&n>0&&n<=8192)safe.changedImage=n
  }
  if(documentBody&&['match','changed'].includes(value.links)){
    safe.links=value.links
    const n=value.changedLink
    if(value.links==='changed'&&Number.isSafeInteger(n)&&n>0&&n<=512)safe.changedLink=n
  }
  const plan=safe.images==='links'&&readPicturePlan(value.picturePlan,platform)
  if(plan)safe.picturePlan=plan
  for(const [key,location] of [['tables','changedTable'],['code','changedCode']]){
    const n=value[location]
    if(safe[key]==='changed'&&Number.isSafeInteger(n)&&n>0&&n<=8192)safe[location]=n
  }
  if(documentBody){
    const at=n=>Number.isSafeInteger(n)&&n>0&&n<=100000
    if(safe.changedTable&&at(value.changedTableRow)){
      safe.changedTableRow=value.changedTableRow
      if(at(value.changedTableColumn))safe.changedTableColumn=value.changedTableColumn
    }
    if(safe.changedCode&&at(value.changedCodeLine))safe.changedCodeLine=value.changedCodeLine
  }
  if(found)return safe
}

// Missing evidence is deliberately different from a successful check. An
// older Studio keeps receiving its original, compact save receipt.
export function checkedReceipt(message,receipt,checks){
  if(message?.integrityVersion!==1||!receipt||receipt.error||receipt.verificationWarning||
    !(receipt.url||receipt.mediaId))return receipt
  const {platform}=message
  const integrity=readIntegrity({...checks,version:1,platform},platform)
  return integrity?{...receipt,integrity}:receipt
}

// A list of the checks required by *every* successful return path of the
// respective writer. Narrower checks (for example a readable document DOM)
// are attached at the actual point of observation. Never infer read-back
// from the existence of a draft link, progress text or a success status.
export function articleReceipt(message,response){
  if(!response)return response
  // Optional summary fields are not mounted in every editor. Keep a
  // positive match only if it came from a stable read of the field.
  const {excerptVerified,...result}=response
  if(message.integrityVersion!==1||result.integrity||result.error||result.verificationWarning)return result
  const {platform}=message
  const markdown={title:'match',body:'markdown',images:'references',tables:'source',formulas:'source',code:'source'}
  const excerpt=message.excerpt&&!result.excerptMismatch?{excerpt:'match'}:{}
  let checks
  switch(platform){
    // A normalized Markdown comparison includes references, not downloaded
    // image bytes or the final result of the site's formula renderer.
    case 'csdn':case 'juejin':case 'volcengine':
      checks={...markdown,...excerpt};break
    case 'cnblogs':
      checks={...markdown,...excerpt};break
    case 'modelscope':
      checks={title:'match',body:'blocks',images:'positions',tables:'cells',code:'text',cover:'reference',...excerpt};break
    case 'aistudio':
    case 'huawei':
      checks={...markdown,...excerpt,cover:'reference'};break
    case 'huaweidev':
      checks={...markdown,...excerpt,images:'bytes',cover:'bytes'};break
    case 'googledev':case 'oschina':case 'tencent':
      checks=markdown;break
    case 'notion':
      checks={title:'match',body:'blocks',code:'text',tables:'cells',formulas:'equations',images:'positions',cover:'reference'};break
    case 'feishu':
      checks=message.destination?.id==='personal-drive'?{title:'match'}:
        {title:'match',body:'blocks',images:'positions',code:'text'};break
    case 'yuque':
      checks={title:'match',body:'text',images:'positions',code:'text'};break
    case 'microsoft':
      checks={title:'match',body:'text',images:'positions',code:'text'};break
    case 'primebot':
      checks={title:'match',body:'html',images:'positions',tables:'count',code:'count',...excerpt,
        ...(!message.verifyOnly?{cover:'reference'}:{})};break
    case 'baijiahao':
      checks={title:'match',body:'html',images:'positions',code:'text'};break
    case 'toutiao':
      checks={title:'match',body:'text',images:'count',cover:'reference'};break
    case 'infoq':
      checks={title:'match',body:'text',images:'loaded',code:'text'};break
    case 'xiaohongshu':
      checks={title:'match',body:'text',images:'loaded'};break
    case 'zhihu':
      checks={title:'match',body:'text',images:'positions',code:'text'};break
    case 'douyin':case 'x':case 'netease':case 'sohu':
      checks={title:'match',body:'text',images:'positions'};break
    case 'weibo':case 'bilibili':
      if(message.verifyOnly)checks={title:'match',body:'text',images:'count'}
      break
  }
  if(message.excerpt&&!result.excerptMismatch&&(excerptVerified==='match'||excerptVerified==='field'))
    checks={...checks,excerpt:excerptVerified}
  return checks?checkedReceipt(message,result,checks):result
}

// Old workers relayed this Chromium error without recording whether it
// happened on the blank page or while reopening a newly saved draft.
export function browserErrorPage(message){
  return typeof message==='string'&&/^Frame with ID \d+ is showing error page\.?$/i.test(message.trim())
}

// Only these complete, platform-specific messages were emitted with IDs
// before the extension stored the number separately from the diagnostic.
export function numberedReceipt(platform,message){
  if(typeof message!=='string')return
  let match
  switch(platform){
    case 'primebot':
      match=message.match(/^启元未确认保存结果，请先核对平台草稿箱。草稿编号 ([a-zA-Z0-9_-]{1,80})。(.*)$/s)
      break
    case 'toutiao':
      match=message.match(/^头条号未确认保存，请先核对平台草稿箱。草稿编号 ([1-9]\d{0,24}|LOCAL\d{13})。(.*)$/s)
      break
    case 'baijiahao':
      match=message.match(/^百家号未确认保存，请先核对平台草稿箱。草稿编号 ([1-9]\d{0,24})。(.*)$/s)
      break
  }
  if(match)return {id:match[1],detail:match[2]||'尚未完成内容核对'}
}
