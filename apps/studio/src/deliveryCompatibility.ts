import type {Draft} from './data'
import type {Target} from './tasks'
import type {Preflight} from './preflight'
import type {taskBodies} from './sendDraft'
import {articleExcerpt,excerptGroup} from './articleExcerpt'
import {forTarget} from './variants'
import {deliveryFormat,usesNativeCover,usesPipeTables} from './deliveryFormats'
import {prepareContent} from './deliveryContent'
import {deliverySnapshot,postPictureSummary} from './deliverySnapshot'
import {markdownParser} from './markdown'
import {wordTables} from './tableSections'
import {postImageLink} from '../../extension/draftLinks.mjs'

type Body=ReturnType<typeof deliverySnapshot>
type Prepared=ReturnType<typeof prepareContent>
type Preparation=ReturnType<typeof taskBodies>
type Format=ReturnType<typeof deliveryFormat>
type Field='封面'|'配图'|'表格'|'公式'|'代码'|'简介'|'正文'
export type FormatNote={label:Field,value:string,tone:'info'|'change'|'repair'}
export type Compatibility={summary:string,platforms:Partial<Record<Target,FormatNote[]>>}

class FormatProblem extends Error {}

// Measure the exact text that the forum writer will paste, including markers
// for private links and mixed captions. No editor tab or network is involved.
async function measurePost(id:'reddit'|'stackoverflow',content:Prepared){
  const {postPage}=await import('../../extension/communityPage.mjs')
  const {markers,fragment,postPictures,publicLinks,markdown}=content
  const images=Array.from(markers,([src,marker])=>({marker,source:postImageLink(src)}))
  const result=await postPage(id,'measure',{html:fragment.innerHTML,postPictures,publicLinks,markdown,images,recordPlan:true})
  if('error' in result)throw new FormatProblem(result.error)
  const {markdownSize,textSize}=result
  if(id==='stackoverflow'&&(markdownSize<220||markdownSize>30000))
    throw new FormatProblem('替换配图后，提问正文需为 220 至 30000 个字符，当前 '+markdownSize+' 个字符')
  if(id==='reddit'&&Math.min(markdownSize,textSize)>40000)
    throw new FormatProblem('帖子正文最多 40000 个字符，请缩短正文或减少链接')
  return result
}

function countTables(tree:ReturnType<typeof markdownParser.parse>){
  let count=0
  tree.iterate({enter({name}){
    if(name==='Table'){count++;return false}
  }})
  return count
}

// Image addresses do not exist until upload. Count literal text separately
// from the exact marker occurrences, including duplicates and formula images.
function markdownSize({markdown,markers}:Prepared){
  const markerSet=new Set(markers.values())
  let reserved=0
  if(markerSet.size)for(const match of markdown.matchAll(/linkgoasset[a-f0-9]{32}/g))
    if(markerSet.has(match[0]))reserved+=match[0].length
  const fixed=markdown.length-reserved
  return {marked:markdown.length,fixed,normalized:fixed-(markdown.match(/\r\n/g)?.length||0),links:reserved>0}
}

type Converted={
  mathImages:number,pipeTables:number,files?:number,
  post?:Awaited<ReturnType<typeof measurePost>>,
  size?:ReturnType<typeof markdownSize>
}
async function convert(article:Draft,id:Target,format:Format,original:Body,prepare:Preparation):Promise<Converted>{
  const {renderMath,mathMarkdown,formulaTarget}=format
  const wordTablesNeeded=original.tables&&(format.cloudDrive||format.personal||id==='netease')
  const stats:Converted={mathImages:0,pipeTables:0}
  if(id==='obsidian'){
    const {inspectNote}=await import('./markdownExport')
    const {tree,files}=inspectNote(article)
    return {...stats,files,pipeTables:countTables(tree)}
  }
  const html=await prepare(formulaTarget)
  // Image-only writers have no Markdown conversion or table projection to
  // validate. The renderer still needs to have succeeded for every equation.
  if(renderMath&&!mathMarkdown&&!original.math&&!wordTablesNeeded&&id!=='modelscope')return stats
  const content=prepareContent(article,id,html)
  const root=content.fragment.content
  if(wordTablesNeeded)wordTables(root)
  if(id==='notion'){
    const {notionBlocks}=await import('./notionPageBlocks')
    notionBlocks(root)
  }
  if(original.math&&(renderMath||formulaTarget==='markdown'))
    stats.mathImages=root.querySelectorAll('img.math-inline[width],img.math-display[width]').length
  if(id==='reddit'||id==='stackoverflow')stats.post=await measurePost(id,content)
  if(usesPipeTables(id)&&!format.textPost)stats.size=markdownSize(content)
  if(original.tables&&content.markdown&&(!renderMath||mathMarkdown)){
    stats.pipeTables=countTables(markdownParser.parse(content.markdown))
  }
  return stats
}

// Equivalent targets share one in-memory rehearsal. Cover placement changes
// the marked Markdown. A community's cover also changes the link/number plan.
function conversionKey(id:Target,format:Format,article:Draft,original:Body){
  if(format.textPost||id==='modelscope'||id==='notion'||id==='obsidian'||id==='feishu'&&!format.destination)return id
  const media=format.renderMath?(id==='wechat'?'wechat':'inline'):'markdown'
  if(original.tables&&(format.cloudDrive||format.personal||id==='netease'))return 'word-tables'
  if(format.renderMath&&!format.mathMarkdown)return media
  const table=id==='51cto'?'cto':usesPipeTables(id)?'pipe':'original'
  const prefix=article.cover&&!usesNativeCover(id)&&!original.first(article.cover)
  return [media,table,!!prefix].join(':')
}

function describe(article:Draft,id:Target,format:Format,original:Body,result:Converted,sourceHasCover:boolean){
  const {textPost,cloudDrive,renderMath,personal}=format
  const {math,images,tables,code}=original
  const {mathImages,pipeTables,post}=result
  const plan=post?.picturePlan
  const details:FormatNote[]=[]
  const alerts:string[]=[]
  const add=(label:Field,value:string,tone:FormatNote['tone']='info',confirm=false)=>{
    details.push({label,value,tone})
    if(confirm||tone==='repair')alerts.push(label+' · '+value)
  }
  const cover=article.cover
  const reused=!!cover&&original.first(cover)
  const word=cloudDrive||personal||id==='netease'
  const unresolved=id==='feishu'&&!format.destination
  if(unresolved)add('正文','选择保存位置后，按个人云盘或云文档的格式检查','change')
  else if((id==='volcengine'||id==='huaweidev')&&result.size){
    const {marked,fixed,normalized,links}=result.size
    // Volcengine checks both the marker payload and the uploaded URLs.
    // Huawei Developer checks only after normalizing line endings and uploading.
    const limit=id==='volcengine'?100000:50000
    const count=id==='volcengine'?fixed:normalized
    if(id==='volcengine'&&marked>limit||count>limit||count===limit&&links)
      throw new FormatProblem('转换后 Markdown 正文超过 '+limit+' 个字符，请缩短正文或拆分文章')
    const message='Markdown '+count+' / '+limit+' 字符'+(links?'，未含图片地址，上传后再次检查':'')
    add('正文',message,links&&marked>limit?'change':'info',links&&marked>limit)
  }
  else if(word)add('正文','通过 Word 文档导入，重开后请核对排版')
  else if(id==='notion')add('正文','转换为 Notion 可编辑内容块')
  else if(id==='obsidian')add('正文','在本地仓库保存 Markdown 笔记'+(result.files?'和 '+result.files+' 个素材文件':''))
  else if(id==='reddit'&&post){
    const limited=post.markdownSize>40000?'Markdown':post.textSize>40000?'富文本':''
    if(limited)add('正文',limited+' 模式超过 40000 个字符，请缩短正文或链接','change',true)
    else add('正文','按发帖页的编辑模式填写文字帖')
  }else if(id==='stackoverflow'&&post)add('正文','Markdown '+post.markdownSize+' / 30000 字符，等待提问页自动保存')
  if(id==='baijiahao'&&sourceHasCover)add('封面','请在百家号编辑页自行选择','change')
  if(cover){
    if(textPost){
      const linked=plan?.[0]==='l'
      add('封面',(linked?'配图 1 保留为链接':'待补配图 1（封面）')+(reused?'，与首图相同':''),linked?'change':'repair')
    }else if(id==='obsidian')add('封面','将文件路径写入笔记属性')
    else if(id==='zhihu')add('封面','按扩展支持情况设置独立封面或用作正文首图')
    else if(usesNativeCover(id))add('封面','作为独立封面发送')
    else add('封面',reused?'已是正文首图，不重复插入':'插入正文开头，作为首图',reused?'info':'change')
  }
  if(images){
    if(plan){
      const {message,missing}=postPictureSummary(plan,cover&&!reused?1:0)
      add('配图',message,missing?'repair':'change')
    }else add('配图',images+' 处'+(id==='obsidian'?'随笔记保存':word?'随 Word 文档导入':'按原文顺序处理'))
  }
  if(tables){
    if(id==='x'||id==='douyin')add('表格',tables+' 张转为逐行文字，列用竖线分隔','change')
    else if(id==='notion')add('表格',tables+' 张转为原生表格，表格中的图片单独排列')
    else if(word)add('表格',tables+' 张随文档导入，请核对单元格和行列')
    else if(unresolved)add('表格',tables+' 张，保存后请核对行列')
    else if(renderMath&&!format.mathMarkdown)add('表格',tables+' 张按富文本处理，保存后请核对行列')
    else{
      const html=Math.max(0,tables-pipeTables)
      const parts=[pipeTables?pipeTables+' 张使用 Markdown 表格':'',html?html+' 张保留 HTML，请核对显示':'']
      add('表格',parts.filter(Boolean).join('，'),html?'change':'info',html>0)
    }
  }
  if(math){
    if(textPost)add('公式',math+' 处保留 LaTeX 源码，请核对显示','change',true)
    else if(id==='notion')add('公式',math+' 处写入 Notion 公式')
    else if(id==='obsidian')add('公式',math+' 处保留 LaTeX 源码')
    else if(unresolved)add('公式','个人云盘会转为文字或图片，选定位置后重新检查')
    else{
      const remainder=Math.max(0,math-mathImages)
      add('公式',[mathImages?mathImages+' 处转为图片':'',remainder?
        remainder+(renderMath?' 处转为行内文字':' 处保留 LaTeX 源码'):''].filter(Boolean).join('，'),
        renderMath||mathImages?'change':'info',renderMath||mathImages>0)
    }
  }
  if(code)add('代码',code+' 段'+(word||renderMath&&!format.mathMarkdown||id==='reddit'?'，保存后请核对换行和缩进':'，保留代码块'))
  if(article.excerpt?.trim()){
    const {value,truncated}=articleExcerpt(id,article.excerpt)
    if(excerptGroup(id)==='none')add('简介','本平台不单独发送简介','change')
    else if(truncated)add('简介',value?'截短后发送 '+Array.from(value).length+' 字':'首个字符超出限制，不发送','change')
    else add('简介',Array.from(value).length+' 字'+(id==='obsidian'?'写入笔记属性':'，完整发送'))
  }
  return {details,alerts}
}

// Only surface local conversion diagnostics. A parser error may contain
// arbitrary source text, a signed image URL or an internal cache key.
function conversionFailure(error:unknown){
  if(error instanceof FormatProblem)return error.message
  const message=error instanceof Error?error.message:''
  if(message.startsWith('请先补齐「'))return '有图片或附件无法保存到笔记，请补回文件或使用 HTTPS 图片链接'
  if(message.startsWith('请先把 HTML 中的本地文件'))return '请先把 HTML 中的本地文件改为 Markdown 图片或链接'
  if(/^(?:第 \d+ (?:处公式转换失败|张图带有受限链接)|转换后(?:第|正文|缺少)|51CTO (?:表格|不支持)|魔搭(?:代码块| ?表格)|Word 表格|Notion (?:公式|表格|链接|图注)|正文含空图片地址|无法保留配图位置|数学字形加载失败|没有可保存到 Notion 的正文)/.test(message)
    &&message.length<=110&&!/[:/?#\r\n]/.test(message))return message
  return '未能完成格式转换，请检查原文排版或重新检查'
}

// Original files survive only this review and its confirmation dialogs.
// No credentials, draft IDs or delivery receipts belong here.
export type Inspection={
  body:string,markdown?:string,prepare:Preparation,snapshot?:Body,
  originals?:Map<string,Blob>,
  coverDefaults?:Draft['variants'],
  completed:Map<string,{cover?:string,value:Converted}>
}
export function inspectionFor({body,markdown}:Draft,prepare:Preparation,previous?:Inspection):Inspection{
  return previous&&previous.body===body&&previous.markdown===markdown?previous:
    {body,markdown,prepare,completed:new Map()}
}

export async function inspectConversions(article:Draft,report:Preflight,session:Inspection,signal:AbortSignal,
    progress?:(done:number,total:number)=>void):Promise<Preflight>{
  signal.throwIfAborted()
  if(!report.allowed.length)return report
  if(session.body!==article.body||session.markdown!==article.markdown)throw Error('稿件已更改，请重新检查')
  const {prepare,completed}=session
  const original=session.snapshot??=deliverySnapshot(await prepare())
  signal.throwIfAborted()
  const compatibility:Compatibility={summary:original.summary,platforms:{}}
  const blocked=[...report.blocked],changes=report.changes.filter(issue=>!issue.provisional)
  const allowed:Target[]=[]
  const runs=new Map<string,Promise<Converted>>()
  let start=performance.now(),done=0
  for(const id of report.allowed){
    if(performance.now()-start>45){
      await new Promise(resolve=>setTimeout(resolve,0))
      start=performance.now()
    }
    signal.throwIfAborted()
    const outgoing=forTarget(article,id)
    const format=deliveryFormat(outgoing,id)
    const key=conversionKey(id,format,outgoing,original)
    try{
      // Feishu chooses between Word and cloud blocks in the next dialog.
      // Do not reject a valid personal drive import using the other route.
      const cover=format.textPost||id==='obsidian'||id==='notion'?outgoing.cover:undefined
      const cached=completed.get(key)
      let result:Converted
      if(cached&&cached.cover===cover)result=cached.value
      else{
        // Only coalesce failures inside the current pass. A later recheck
        // can recover from an interrupted font or module load.
        let pending=runs.get(key)
        if(!pending){
          pending=id==='feishu'&&!format.destination?Promise.resolve({mathImages:0,pipeTables:0}):
            convert(outgoing,id,format,original,prepare)
          runs.set(key,pending)
        }
        result=await pending
        signal.throwIfAborted()
        completed.set(key,{cover,value:result})
      }
      const {details,alerts}=describe(outgoing,id,format,original,result,!!article.cover)
      compatibility.platforms[id]=details
      // Keep routine information tucked away. Confirm conversions that lose
      // editability, HTML fallbacks and the exact numbers of missing photos.
      for(const message of alerts)changes.push({platform:id,message})
      allowed.push(id)
    }catch(error){
      signal.throwIfAborted()
      blocked.push({platform:id,message:conversionFailure(error)})
    }
    progress?.(++done,report.allowed.length)
  }
  signal.throwIfAborted()
  return {...report,compatibility,allowed,blocked,changes:changes.filter(issue=>!issue.platform||allowed.includes(issue.platform))}
}
