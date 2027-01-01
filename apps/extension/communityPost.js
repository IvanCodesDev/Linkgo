import {postPage} from './communityPage.mjs'
export {postPage}
import {checkedReceipt} from './deliveryIntegrity.mjs'
import {draftDocumentReady,draftScript,withDraftTab,whileVisible} from './draftTabs.js'
import {redditBoard,redditDraftPage,postImageLink} from './draftLinks.mjs'
import {imageDigest,bindDraftAccount,verifyDraftAccount} from './uploadCache.js'

const composers={
  reddit:{name:'Reddit',url:'https://www.reddit.com/submit/'},
  stackoverflow:{name:'Stack Overflow',url:'https://stackoverflow.com/questions/ask'}
}
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))

async function inComposer(platform,read,title,work){
  const {name,url}=composers[platform]
  return withDraftTab(url,async(tab,reveal,retain)=>{
    async function run(action,data={}){
      const [frame]=await draftScript({target:{tabId:tab.id},func:postPage,args:[platform,action,{read,title,...data}]},
        action==='fill'?30000:12000,name+' 编辑器未响应')
      const result=frame?.result
      if(result?.login)throw Error('请登录 '+name+' 后继续分发')
      if(result?.error)throw Object.assign(Error(result.error),{started:!!result.started})
      if(!result)throw Error('未收到'+name+'编辑器响应')
      return result
    }
    async function until(action,data={},max=46,accept){
      let stage=action==='empty'?'空草稿箱':'编辑器'
      for(let i=0;i<max;i++){
        await pause(350)
        const current=await chrome.tabs.get(tab.id)
        const origin=new URL(url).origin
        if(current.status==='complete'&&!current.pendingUrl&&!current.url?.startsWith(origin+'/'))throw Error('请登录 '+name+' 后继续分发')
        if(!await draftDocumentReady(tab.id,current,origin)){
          if(accept)await accept({waiting:true})
          continue
        }
        const result=await run(action,data)
        if(accept?await accept(result):!result.waiting)return result
        if(result.stage)stage=result.stage
      }
      throw Error(name+' '+stage+'未就绪')
    }
    await until('ready')
    // Wait for any saved content to hydrate before the final empty check.
    await pause(1800)
    await until('ready')
    return work(run,until,reveal,retain,tab)
  })
}

// Stack Overflow reparses Markdown through its rich editor. Normalize its
// escaped punctuation only outside literal code and destinations. Keep line
// breaks, indentation, URLs and literal entities inside code in the proof.
export function questionSource(source,encoded=false){
  let fence
  return source.replace(/\r\n?/g,'\n').replace(/^\n+|\n+$/g,'').split('\n').map(line=>{
    const match=line.match(/^ {0,3}(\x60{3,}|~{3,})(.*)$/)
    if(fence){
      if(match&&match[1][0]===fence[0]&&match[1].length>=fence.length&&!match[2].trim())fence=null
      return line
    }
    if(match){fence=match[1];return line}
    if(/^(\t| {4})/.test(line))return line
    const parts=line.split(/((\x60+).*?\2|\]\([^)]*\)|<[^>]+>)/g)
    return parts.filter((_,i)=>i%3!==2).map((segment,i)=>{
      if(i%2)return segment
      const normal=segment.replace(/&#(33|40|41|44|46|58|59|63|91|93);/g,(_,n)=>{
        const c=String.fromCharCode(Number(n))
        return n==='91'||n==='93'?'\\'+c:c
      })
      return encoded?normal.replace(/\\([\[\]])/g,'$1').replace(/[!-/:-@[-\x60{-~]/g,c=>'&#'+c.charCodeAt(0)+';'):normal
    }).join('')
  }).join('\n')
}

function digest(platform,draft){
  const text=draft.source===undefined?draft.text:platform==='stackoverflow'?questionSource(draft.source):draft.source
  const values=[platform,draft.title,text,draft.links,draft.code||[]]
  if(draft.linkRanges?.length)values.push(draft.linkRanges)
  if(draft.inlineCode?.length)values.push({inlineCode:draft.inlineCode})
  return imageDigest(JSON.stringify(values))
}

async function matchesDraft(platform,draft,id){
  if(await digest(platform,draft)===id)return true
  // Older rich posts checked preformatted blocks only. Never issue new
  // code evidence for a draft matched by this earlier digest format.
  if(draft.inlineCode?.length){
    draft={...draft,inlineCode:undefined}
    if(await digest(platform,draft)===id)return true
  }
  // Older rich posts used the ordered URLs without their text ranges.
  // Check that distinct receipt format, never discard ranges on a new ID.
  if(draft.linkRanges?.length&&await digest(platform,{...draft,linkRanges:undefined})===id)return true
  // The first beta kept the normalized Markdown text without a code array.
  // Require the original digest even for that older receipt.
  const old=text=>imageDigest(JSON.stringify([platform,draft.title,text,draft.links]))
  if(await old(draft.text)===id)return true
  if(platform!=='stackoverflow'||!draft.source)return false
  const reencoded=questionSource(draft.source,true).replace(/\s+/g,' ').trim()
  return await old(reencoded)===id
}

async function recover(platform,title,id,windowId,expectedCommunity,message){
  const {url,name}=composers[platform]
  if(!title||!id)throw Error('缺少原稿校验信息')
  return inComposer(platform,true,title,async(run,until,reveal)=>{
    if(platform==='reddit'&&(await run('inspect')).waiting){
      const opened=await until('list')
      if(!opened.loaded)await until('select')
    }
    const question=platform==='stackoverflow'
    if(question){
      const loaded=await until('inspect')
      if(loaded.title!==title)throw Error(name+' 草稿标题与本次不同，请核对提问页')
      if((await run('mode')).switched)await pause(850)
    }
    // On restart only a digest of the original projected table survives.
    // It distinguishes cell boundaries even when the flattened text agrees.
    const tables=message?.integrityVersion!==1?{}:message.tableDigest?{compareTables:true}:
      message.tablePlan?{tablePlan:message.tablePlan}:
      message.html?.includes('<table')?{tableSource:message.html}:{}
    // Both forms hydrate in stages, sometimes with the old version first.
    // Only accept two consecutive matching snapshots from the same location.
    let previous,visible=0
    const draft=await until('inspect',{source:question,...tables},46,async candidate=>{
      if(candidate.waiting){previous=undefined;return false}
      const current=await digest(platform,candidate)
      const matches=candidate.title===title&&(current===id||await matchesDraft(platform,candidate,id))
      const snapshot=matches&&JSON.stringify([current,candidate.markdown,candidate.address,candidate.community,candidate.profile,
        candidate.owner,candidate.tableSnapshot,candidate.tables,candidate.changedTable])
      if(matches&&previous===snapshot)return true
      previous=snapshot
      if(++visible>=8)throw Error(name+' 原稿与重开后的'+(candidate.markdown?' Markdown ':'正文')+'不一致（'+candidate.text.length+' 字符、'+candidate.links.length+' 个链接），请在平台核对')
      return false
    })
    const exact=await digest(platform,draft)===id
    if(windowId!==undefined){await reveal(windowId);return {opened:true}}
    const address=platform==='reddit'?redditDraftPage(draft.address):undefined
    const actual=address?.split('/')[4]||draft.community
    if(expectedCommunity==='@me'?!!actual:expectedCommunity&&expectedCommunity!==actual)
      throw Error(actual||draft.profile?'Reddit 重开后的社区与本次选择不一致，请核对原草稿':'Reddit 未确认原草稿的社区，请核对草稿箱')
    if(platform==='reddit'&&draft.owner)await verifyDraftAccount('reddit',message?.taskId,()=>draft.owner)
    if(expectedCommunity==='@me'){
      if(!draft.profile)throw Error('Reddit 未确认原草稿的个人资料，请核对草稿箱')
      await verifyDraftAccount('reddit',message?.taskId,()=>draft.profile)
    }
    const receipt={url:(address||url)+'#linkgo-'+id}
    // Older digests did not cover code whitespace. Do not upgrade their
    // evidence merely because the current editor displays the same title.
    if(exact&&tables.compareTables&&Array.isArray(draft.tableSnapshot))
      draft.tables=await imageDigest(JSON.stringify(draft.tableSnapshot))===message.tableDigest?'cells':'changed'
    const picturePlan=message?.picturePlan
    return checkedReceipt(message,receipt,!exact?{title:'match'}:draft.markdown?
      {title:'match',body:'markdown',images:'links',picturePlan,code:'source',tables:'source',formulas:'source'}:
      {title:'match',body:'text',images:'links',picturePlan,code:'text',tables:draft.tables,changedTable:draft.changedTable})
  })
}

export function openCommunityPost(platform,id,title,windowId){
  return recover(platform,title,id,windowId)
}

export async function communityPost(message,report,checkpoint){
  const {platform,verifyOnly,receiptId,bodyDigest,html,markdown}=message
  const title=message.title?.trim()
  const {name}=composers[platform]
  if(verifyOnly){
    if(!receiptId||receiptId!==bodyDigest)throw Error('未收到原草稿编号，请核对平台草稿箱')
    const board=message.destination?.id
    return recover(platform,title,receiptId,undefined,platform==='reddit'&&(board==='@me'?board:redditBoard(board)),message)
  }
  if(!title||title.length>(platform==='reddit'?300:150)||platform==='stackoverflow'&&title.length<15)throw Error(name+' 标题长度不符合要求')
  if(!html||!markdown||!Array.isArray(message.images))throw Error('请填写帖子正文')
  const images=message.images.map(({marker,source})=>({marker,source:postImageLink(source)}))
  const postPictures=message.postPictures?.map(({from,to,html,wrapper,linkEnd})=>({from,to,html,linkEnd,
    ...(wrapper?{wrapper:{from:wrapper.from,to:wrapper.to,href:postImageLink(wrapper.href)}}:{})}))
  const publicLinks=message.publicLinks?.filter(value=>postImageLink(value))
  const destination=message.destination?.id
  const community=platform==='reddit'?redditBoard(destination):undefined
  if(platform==='reddit'&&destination!=='@me'&&!community)throw Error('请先选择 Reddit 社区或个人资料')
  report(36,'检查编辑器和已有草稿')
  let started=false
  try{
    if(message.repair){
      if(platform!=='reddit'||!message.resumeReddit||!message.receiptId||message.bodyDigest!==message.receiptId)
        throw Error('未找到 Reddit 原稿校验记录')
      report(39,'确认 Reddit 草稿箱为空')
      await inComposer(platform,true,title,async(run,until)=>{
        await until('list')
        await pause(2500)
        await until('empty',{},14)
        await pause(1000)
        if(!(await run('empty')).empty)throw Error('无法确认 Reddit 草稿箱为空，已停止补存')
      })
    }
    return await inComposer(platform,false,title,async(run,until,reveal,retain,tab)=>{
      let handle
      if(platform==='reddit'){
        report(43,community?'核对所选社区':'核对个人资料')
        handle=await whileVisible(tab,async()=>{
          await until('choose')
          const {handle}=await until('ownProfile')
          if(!/^[\w-]{1,32}$/.test(handle))throw Error('未找到 Reddit 个人资料入口')
          const path=community?'r/'+community:'user/'+handle
          await chrome.tabs.update(tab.id,{url:'https://www.reddit.com/'+path+'/submit/'})
          await until('chosen',{handle,community})
          await pause(1000)
          await until('chosen',{handle,community})
          return handle
        })
        await bindDraftAccount('reddit',message.taskId,handle,false)
      }
      if(platform==='stackoverflow'&&(await run('mode')).switched){
        await pause(600)
        await until('ready')
      }
      try{
        const write=async()=>{
          report(52,'填写标题和正文')
          started=true
          const result=await run('fill',{html,markdown,postPictures,publicLinks,images,handle,community,recordPlan:message.integrityVersion===1}).catch(error=>{
            if(error.started===false)started=false
            throw error
          })
          if(!result.filled)throw Error(name+' 编辑器发生变化')
          if(message.repair&&!await matchesDraft(platform,result,message.receiptId))
            throw Error('帖子与原送稿内容不一致，未点击保存')
          const id=message.repair?message.receiptId:await digest(platform,result)
          if(result.tablePlan?.length)
            await checkpoint(id,undefined,id,result.picturePlan,await imageDigest(JSON.stringify(result.tablePlan)))
          else if(result.picturePlan)await checkpoint(id,undefined,id,result.picturePlan)
          else await checkpoint(id,undefined,id)
          if(platform==='reddit'){
            report(72,'保存帖子草稿')
            await until('save',{...result,handle,community})
            await pause(3200)
            await run('outcome')
          }else{
            report(72,'等待提问自动保存')
            await pause(16000)
          }
          return {id,picturePlan:result.picturePlan,tablePlan:result.tablePlan}
        }
        // Autosave timers in a background tab can be delayed indefinitely.
        const {id,picturePlan,tablePlan}=await whileVisible(tab,write)
        const submitted={...message,picturePlan,tablePlan}
        report(90,'重开并核对草稿')
        try{return await recover(platform,title,id,undefined,community||platform==='reddit'&&'@me',submitted)}
        catch(error){
          if(platform!=='stackoverflow'||!error.message.includes('草稿正文未就绪'))throw error
          report(94,'等待平台同步提问草稿')
          await pause(4500)
          return await recover(platform,title,id,undefined,undefined,submitted)
        }
      }catch(error){
        if(started){
          retain()
          throw Error(error.message+'。请检查已保留的编辑页')
        }
        throw error
      }
    })
  }catch(error){
    if(!started)throw error
    throw Object.assign(Error(name+' 未确认保存，请核对草稿箱。'+error.message),{needsCheck:true})
  }
}
