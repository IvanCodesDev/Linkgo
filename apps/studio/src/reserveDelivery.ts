import {articleExcerpt,excerptGroup,singleLineExcerpt} from './articleExcerpt.ts'
import type {Draft} from './data'
import type {Target,ExistingTarget,Reservation,TaskSummary,LocalTask,ReservationStore} from './tasks'
import {forTarget} from './variants.ts'

function snapshotText(article:Draft,excerpt=article.excerpt??''){
  return JSON.stringify([article.title,article.body,article.markdown??null,excerpt,article.cover??''])
}

// Baijiahao receives the title and body only. Keep the full snapshot and
// index the second digest only for tasks that actually include Baijiahao.
function baijiahaoText(article:Draft){
  return JSON.stringify([article.title.trim(),article.body,article.markdown??null])
}

async function digest(text:string){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
}

// Keep the original single-line index for compatibility. Obsidian also
// compares the exact YAML description, including intentional line breaks.
function indexedExcerpt(platform:Target,source?:string){
  return platform==='obsidian'?singleLineExcerpt(source):articleExcerpt(platform,source).value
}

async function excerptHashes(article:Draft,selected:Target[]){
  const groups=new Map(selected.map(platform=>[excerptGroup(platform),platform]))
  const keys:Record<string,string>={}
  await Promise.all([...groups].map(async ([group,platform])=>{
    const value=indexedExcerpt(platform,article.excerpt)
    if(value)keys[group]=await digest(value)
  }))
  if(selected.includes('obsidian'))keys.description=await digest(articleExcerpt('obsidian',forTarget(article,'obsidian').excerpt).value)
  return keys
}

// One transaction across tabs. The body stays frozen, even when the user
// chooses to send only the remaining destinations in a new task.
export async function reserveDelivery(storeApi:ReservationStore,article:Draft,targets:Target[],another?:ExistingTarget[],signal?:AbortSignal,beforeReserve?:()=>Promise<void>):Promise<Reservation>{
  const {openTasks,insertTask,notifyTasks,restoreReceipt,canCreateAnother,uncertainSave,requiresDraftId,preparingDelivery}=storeApi
  signal?.throwIfAborted()
  const selected=[...new Set(targets)]
  if(!selected.length)throw new Error('请先选择已接入的平台')
  const text=snapshotText(article)
  const body=selected.includes('baijiahao')?baijiahaoText(article):undefined
  const content=selected.some(platform=>platform!=='baijiahao')?(article.excerpt?snapshotText(article,''):text):undefined
  const rawHash=digest(text)
  const [snapshot,baijiahaoSnapshot,contentSnapshot,hashes]=await Promise.all([
    rawHash,body&&digest(body),content===text?rawHash:content&&digest(content),excerptHashes(article,selected)
  ])
  // Only customized outputs need their own index entry. A change to one
  // destination must never authorize a repeat of its unchanged siblings.
  const variants=new Map<Target,{key:string,content:string,intro?:string}>()
  const keys=new Map<Target,string>()
  // An intro-only override reuses the original body. Serialize each distinct
  // title/cover combination once, sequentially, so a large article with many
  // recipients never needs one full UTF-8 buffer per platform at the same time.
  const bodyHashes=new Map<string,string>()
  for(const id of selected){
    signal?.throwIfAborted()
    const news=id==='baijiahao'
    const effective=forTarget(article,id)
    const value=indexedExcerpt(id,effective.excerpt)
    const changedBody=effective.title!==article.title||!news&&effective.cover!==article.cover
    const changedIntro=!news&&value!==indexedExcerpt(id,article.excerpt)
    let content=news?baijiahaoSnapshot!:contentSnapshot!
    if(changedBody){
      const identity=JSON.stringify([news,effective.title,news?'':effective.cover??''])
      const known=bodyHashes.get(identity)
      content=known??await digest(news?baijiahaoText(effective):snapshotText(effective,''))
      bodyHashes.set(identity,content)
    }
    const intro=changedIntro?(value?await digest(value):undefined):hashes[excerptGroup(id)]
    const key=id+':'+content+':'+(intro??'')
    if(changedBody||changedIntro)variants.set(id,{key,content,intro})
    keys.set(id,key)
  }
  signal?.throwIfAborted()
  const db=await openTasks()
  try{
    signal?.throwIfAborted()
    // Read the workspace before opening the write transaction. Waiting on
    // a different database inside that transaction would let it auto-commit.
    if(beforeReserve){
      await beforeReserve()
      signal?.throwIfAborted()
    }
    return await new Promise<Reservation>((resolve,reject)=>{
      const tx=db.transaction(['tasks','articles'],'readwrite')
      const store=tx.objectStore('tasks')
      let reservation:Reservation
      tx.oncomplete=()=>{
        if('task' in reservation)notifyTasks([reservation.task.id])
        resolve(reservation)
      }
      tx.onabort=()=>reject(tx.error)
      const current=store.index('snapshot').getAll(snapshot)
      const sameBody=baijiahaoSnapshot?store.index('baijiahaoSnapshot').getAll(baijiahaoSnapshot):undefined
      const sameContent=contentSnapshot?store.index('contentSnapshot').getAll(contentSnapshot):undefined
      // Pre-index tasks have no body digest. Only open old snapshots from
      // this local article, never unrelated manuscripts or modern receipts.
      const variantRows=[...keys.values()].map(key=>store.index('variantKeys').getAll(key))
      const standardRows=[...new Set([...variants.values()].map(v=>v.content))]
        .filter(hash=>hash!==contentSnapshot&&hash!==baijiahaoSnapshot)
        .map(hash=>store.index(variants.get('baijiahao')?.content===hash?'baijiahaoSnapshot':'contentSnapshot').getAll(hash))
      const history=store.index('article').getAll(article.id)
      const olderMatches=new Map<string,Set<Target>>()
      const descriptions=new Set<string>()
      history.onsuccess=()=>{
        const exact:TaskSummary[]=current.result
        const bodyOnly:TaskSummary[]=sameBody?.result??[]
        const candidates:TaskSummary[]=sameContent?.result??[]
        const legacy:TaskSummary[]=history.result.filter((row:TaskSummary)=>!row.cancelledAt&&row.snapshot!==snapshot&&
          (!row.snapshot||body&&row.baijiahao&&!row.baijiahaoSnapshot||
            content&&!row.contentSnapshot&&row.article.title===article.title&&
            selected.some(id=>id!=='baijiahao'&&row[id]&&row[id].state!=='cancelled')))
        // Only older vault receipts with a matching content index need a
        // snapshot read. Never inspect unrelated notes or store plaintext.
        const legacyIds=new Set(legacy.map(row=>row.id))
        const pending=new Map(legacy.map(row=>[row.id,row]))
        if(selected.includes('obsidian')){
          const noteKey=keys.get('obsidian')
          const noteContent=variants.get('obsidian')?.content??contentSnapshot
          const indexed:TaskSummary[]=[...exact,...candidates,...variantRows.flatMap(r=>r.result),...standardRows.flatMap(r=>r.result)]
          for(const row of indexed){
            if(!row.obsidian||row.obsidian.state==='cancelled'||row.cancelledAt||row.excerptHashes?.description)continue
            const priorKey=row.variantKeys?.find(key=>key.startsWith('obsidian:'))
            if(priorKey?priorKey!==noteKey:row.contentSnapshot&&row.contentSnapshot!==noteContent)continue
            pending.set(row.id,row)
          }
        }
        if(!pending.size){reserve(exact,bodyOnly,candidates);return}
        let remaining=pending.size
        for(const row of pending.values()){
          const get=tx.objectStore('articles').get(row.id)
          get.onsuccess=()=>{
            if(!get.result){tx.abort();return}
            if(row.obsidian&&articleExcerpt('obsidian',forTarget(get.result,'obsidian').excerpt).value===
              articleExcerpt('obsidian',forTarget(article,'obsidian').excerpt).value)descriptions.add(row.id)
            if(!legacyIds.has(row.id)){
              if(--remaining===0)reserve(exact,bodyOnly,candidates)
              return
            }
            if(!row.snapshot&&snapshotText(get.result)===text)exact.push(row)
            else{
              if(body&&row.baijiahao&&baijiahaoText(get.result)===body)bodyOnly.push(row)
              if(content&&snapshotText(get.result,'')===content){
                const matches=selected.filter(id=>row[id]&&id!=='baijiahao'&&
                  articleExcerpt(id,get.result.excerpt).value===articleExcerpt(id,article.excerpt).value)
                olderMatches.set(row.id,new Set(matches))
                candidates.push(row)
              }
            }
            if(--remaining===0)reserve(exact,bodyOnly,candidates)
          }
        }
      }
      function reserve(exact:TaskSummary[],bodyOnly:TaskSummary[],candidates:TaskSummary[]){
        // The user may have started an import while we hashed the old body
        // or looked up previous receipts. Do not queue that stale snapshot.
        if(signal?.aborted){
          tx.abort()
          reject(signal.reason)
          return
        }
        const latest=(a:TaskSummary,b:TaskSummary)=>b.created-a.created
        const extra:TaskSummary[]=[...variantRows,...standardRows].flatMap(r=>r.result)
        const rows=[...new Map([...exact,...bodyOnly,...candidates,...extra].map(row=>[row.id,row])).values()].sort(latest)
        const exactIds=new Set(exact.map(row=>row.id))
        const newsIds=new Set(bodyOnly.map(row=>row.id))
        const existing:ExistingTarget[]=[]
        for(const platform of selected){
          const group=excerptGroup(platform)
          const match=rows.find(row=>{
            if(row.cancelledAt||!row[platform]||row[platform].state==='cancelled')return false
            if(platform==='obsidian'&&(row.excerptHashes?.description?
              row.excerptHashes.description!==hashes.description:!descriptions.has(row.id)))return false
            const custom=variants.get(platform)
            const priorKey=row.variantKeys?.find(key=>key.startsWith(platform+':'))
            if(priorKey){
              if(priorKey!==keys.get(platform))return false
            }else if(custom){
              if(platform==='baijiahao')return row.baijiahaoSnapshot===custom.content
              const prior=row.excerptHashes?.[group]??(platform==='huawei'||platform==='tencent'?row.excerptHashes?.full:undefined)
              if(row.contentSnapshot!==custom.content||prior!==custom.intro)return false
            }else if(!exactIds.has(row.id)){
              if(platform==='baijiahao')return newsIds.has(row.id)
              if(row.contentSnapshot!==contentSnapshot){
                if(!olderMatches.get(row.id)?.has(platform))return false
              }else{
                // Earlier releases sent Huawei's and Tencent's full summary when it fit.
                // Preserve duplicate detection without reopening old articles.
                const prior=row.excerptHashes?.[group]??(platform==='huawei'||platform==='tencent'?row.excerptHashes?.full:undefined)
                if(prior!==hashes[group])return false
              }
            }
            if(platform!=='dingtalk'&&platform!=='tencentdocs'&&platform!=='obsidian'&&platform!=='notion'&&platform!=='feishu'&&platform!=='yuque'&&platform!=='microsoft'&&platform!=='reddit')return true
            const old=row.article.destinations?.[platform],current=article.destinations?.[platform]
            return old?.account===current?.account&&old?.id===current?.id&&old?.parent===current?.parent
          })
          if(!match)continue
          const result=restoreReceipt(match)[platform]
          if(!result||result.state==='cancelled')continue
          const entry:ExistingTarget={platform,id:match.id,state:result.state}
          if(result.state==='created'&&(result.verificationWarning||result.excerptMismatch)||
            result.state==='error'&&(uncertainSave(platform,result)||requiresDraftId(result)||result.candidateId))entry.needsCheck=true
          existing.push(entry)
        }
        // Two windows may both have confirmed a duplicate of the same draft.
        // Never grant that confirmation to a newer task or a pending save.
        const approved=existing.every(e=>canCreateAnother(e)&&another?.some(a=>
          canCreateAnother(a)&&a.id===e.id&&a.platform===e.platform))
        if(existing.length&&!approved){
          reservation={existing}
          return
        }
        const task:LocalTask={id:crypto.randomUUID(),snapshot,baijiahaoSnapshot,contentSnapshot,excerptHashes:hashes,created:Math.max(Date.now(),(rows[0]?.created??0)+1),article:{...article,targets:selected}}
        if(variants.size)task.variantKeys=selected.flatMap(id=>variants.get(id)?.key||[])
        for(const platform of selected)task[platform]=preparingDelivery()
        insertTask(tx,task)
        reservation={task}
      }
    })
  }finally{db.close()}
}
