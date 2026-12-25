import type {Draft} from './data'

type WorkspaceData={drafts:Draft[],active:string}
export type Version={revision:string,time:number,title:string,size:number}
type StoredDraft={id:string,revision:string,draft:Draft,versions?:Version[]}
const versionKey=(id:string,revision:string)=>['version',id,revision]
export class VersionSaveError extends Error {}
function checkpoint(store:IDBObjectStore,row:StoredDraft,force=false){
  const versions=row.versions??[]
  const {draft,revision,id}=row
  const time=Date.now()
  if(versions[0]?.revision===revision||!force&&versions[0]&&time-versions[0].time<300000)return versions
  if(!(draft.markdown??draft.body)?.trim()&&!draft.title?.trim()&&!draft.excerpt?.trim()&&!draft.cover){
    if(force)throw new VersionSaveError('请先填写文章内容')
    return versions
  }
  const size=JSON.stringify(draft).length*2
  if(size>24*1024*1024){
    if(force)throw new VersionSaveError('当前稿件过大，请使用文章库备份')
    return versions
  }
  const list=[{revision,time,title:draft.title,size},...versions]
  let total=size
  store.put({...draft,destinations:undefined},versionKey(id,revision))
  for(let i=1;i<list.length;i++){
    total+=list[i].size
    if(i>=12||total>24*1024*1024){
      for(const prior of list.splice(i))store.delete(versionKey(id,prior.revision))
      break
    }
  }
  return list
}
type Recovery={local:Draft,copy:Draft,original?:Draft}
export class DraftConflict extends Error {}
export function importQuotaError(reason:unknown){
  if((reason instanceof Error||reason instanceof DOMException)&&reason.name==='QuotaExceededError'){
    return '浏览器存储空间不足，文章尚未导入。请腾出空间后在此重试。'
  }
}
export type BackupSnapshot=(items:Draft[],all:boolean,signal:AbortSignal)=>Promise<Draft[]>

const importsChannel='linkgo-imports'
// Broadcast identifiers only, after the transaction succeeds. A browser
// disabling cross-tab messages must not turn a completed save into an error.
function announce(value:string|string[]){
  if(typeof BroadcastChannel==='undefined')return
  try{
    const channel=new BroadcastChannel(importsChannel)
    try{channel.postMessage(value)}finally{channel.close()}
  }catch{/* Other tabs will pick up the new drafts on reload. */}
}

// Keep edits made while IndexedDB was writing, including a late image upload.
export function applyRecoveries(drafts:Draft[],recoveries:Recovery[]){
  const byId=new Map(recoveries.map(item=>[item.local.id,item]))
  return drafts.flatMap(draft=>{
    const recovery=byId.get(draft.id)
    if(!recovery)return [draft]
    const {local,copy,original}=recovery
    const current=draft===local?copy:{...draft,id:copy.id,recovered:true}
    return original?[current,original]:[current]
  })
}

export function openWorkspaceDatabase(){
  return new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open('linkgo.studio.workspace',1)
    request.onupgradeneeded=()=>{
      request.result.createObjectStore('drafts',{keyPath:'id'})
      request.result.createObjectStore('meta')
    }
    request.onsuccess=()=>{
      const db=request.result
      db.onversionchange=()=>db.close()
      resolve(db)
    }
    request.onerror=()=>reject(request.error)
  })
}

// A missing active key means a first run. An empty library is a valid saved
// workspace. The marker and all migrated drafts commit in one transaction.
function initialize(db:IDBDatabase,legacy:()=>WorkspaceData){
  return new Promise<{rows:StoredDraft[],active:string}>((resolve,reject)=>{
    const tx=db.transaction(['drafts','meta'],'readwrite')
    const drafts=tx.objectStore('drafts'),meta=tx.objectStore('meta')
    const request=meta.get('active')
    let rows:StoredDraft[],active:string
    tx.oncomplete=()=>resolve({rows,active})
    tx.onabort=()=>reject(tx.error)
    function chooseActive(preferred:string){
      if(preferred&&rows.some(row=>row.id===preferred))return preferred
      // Older tabs could leave the key pointing to a deleted record. Use
      // the latest edit, without materializing any of the article bodies.
      let latest:StoredDraft|undefined
      for(const row of rows)if(!latest||(row.draft.modified??0)>(latest.draft.modified??0))latest=row
      return latest?.id??''
    }
    request.onsuccess=()=>{
      if(request.result!==undefined){
        const all=drafts.getAll()
        all.onsuccess=()=>{
          rows=all.result
          active=chooseActive(request.result)
          if(active!==request.result)meta.put(active,'active')
        }
        return
      }
      try{
        const data=legacy()
        rows=data.drafts.map(draft=>({id:draft.id,draft,revision:crypto.randomUUID()}))
        for(const entry of rows)drafts.add(entry)
        active=chooseActive(data.active)
        meta.put(active,'active')
      }catch(error){tx.abort();reject(error)}
    }
  })
}

// Sorting, filtering and autosaving untouched rows only require metadata.
// Keep raw persisted HTML private until the first read (including spreads,
// JSON and structuredClone), then keep only the cleaned string.
function lazyBody(draft:Draft,clean:(body:string)=>string):Draft{
  let html=draft.body
  let ready=false
  return {...draft,
    get body(){
      if(!ready){html=clean(html);ready=true}
      return html
    },
    set body(value:string){html=value;ready=false}
  }
}

export async function openWorkspace(legacy:()=>WorkspaceData,clean:(body:string)=>string){
  const db=await openWorkspaceDatabase()
  const {rows,active}=await initialize(db,legacy).catch(error=>{db.close();throw error})
  for(const row of rows)row.draft=lazyBody(row.draft,clean)
  const stored=new Map(rows.map(row=>[row.id,row]))
  let lastActive=active
  let tail:Promise<void>=Promise.resolve()
  let pending:{snapshot:WorkspaceData,autosave:boolean,write:Promise<Recovery[]>}|undefined
  // Edits already queued before React learns the new ID must use the same copy.
  const redirects=new Map<string,Recovery>()
  const deleted=new Set<string>()

  // Serialize edits and deletions from this window. Compare revisions inside
  // the same transaction as the write, so a stale tab can't restore a deleted
  // article or silently overwrite a newer version.
  function save(drafts:Draft[],next:string,autosave:boolean,remove?:string){
    // Only coalesce full snapshots that haven't started writing. An import,
    // deletion, or change of active article always starts a separate transaction.
    if(!remove&&pending&&pending.autosave===autosave&&pending.snapshot.active===next&&pending.snapshot.drafts.length===drafts.length&&
      pending.snapshot.drafts.every((draft,i)=>draft.id===drafts[i].id)){
      pending.snapshot.drafts=drafts
      return pending.write
    }
    pending=undefined
    const snapshot={drafts,active:next}
    const write=tail.then(()=>{
      if(pending?.snapshot===snapshot)pending=undefined
      for(const [id,{copy}] of redirects){
        if(snapshot.drafts.some(d=>d.id===copy.id))redirects.delete(id)
      }
      if(remove&&redirects.has(remove))throw new DraftConflict()
      const edits=snapshot.drafts.filter(d=>redirects.has(d.id)||!deleted.has(d.id)&&stored.get(d.id)?.draft!==d)
      if(!autosave&&edits.some(d=>redirects.has(d.id)))throw new DraftConflict()
      const requested=redirects.get(next)?.copy.id??(deleted.has(next)?lastActive:next)
      if(!edits.length&&requested===lastActive&&!remove)return []
      const persist=(keepHistory:boolean)=>new Promise<Recovery[]>((resolve,reject)=>{
        const recovered=new Map<string,Recovery>()
        let activeId=requested
        const tx=db.transaction(['drafts','meta'],'readwrite')
        const store=tx.objectStore('drafts')
        const changes:StoredDraft[]=[]
        const removed:string[]=[]
        const added:string[]=[]
        const meta=tx.objectStore('meta')
        tx.oncomplete=()=>{
          for(const id of removed){stored.delete(id);deleted.add(id)}
          for(const row of changes)stored.set(row.id,row)
          for(const [id,item] of recovered)redirects.set(id,item)
          if(remove){stored.delete(remove);deleted.add(remove)}
          lastActive=activeId
          resolve([...recovered.values()])
          // Announce version, backup and conflict copies together. Never
          // broadcast an editor's blank draft or its first keystroke. Other
          // tabs intentionally do not refresh revisions under local edits.
          if(added.length)announce(added)
        }
        tx.onabort=()=>reject(tx.error)
        function update(sourceId:string,draft?:Draft){
          const prior=redirects.get(sourceId)
          const id=prior?.copy.id??sourceId
          const current=store.get(id)
          current.onsuccess=()=>{
            const remote:StoredDraft|undefined=current.result
            if(remote?.revision!==stored.get(id)?.revision){
              // Explicit deletion stays strict. Autosave can only insert a
              // separate draft, never overwrite or revive the original ID.
              if(!autosave||!draft){
                tx.abort()
                reject(new DraftConflict())
                return
              }
              if(remote){
                remote.draft.body=clean(remote.draft.body)
                changes.push(remote)
              }else removed.push(id)
              const copy={...draft,id:crypto.randomUUID(),recovered:true}
              const row={draft:copy,id:copy.id,revision:crypto.randomUUID()}
              changes.push(row)
              added.push(row.id)
              store.add(row)
              recovered.set(sourceId,{local:draft,copy,original:prior?prior.original:remote?.draft})
              if(activeId===id){
                activeId=copy.id
                meta.put(activeId,'active')
              }
            }else if(draft){
              const value=prior?{...draft,id,recovered:true}:draft
              if(prior)recovered.set(sourceId,{...prior,local:draft,copy:value})
              const versions=keepHistory&&remote&&remote.draft.modified!==value.modified?
                checkpoint(meta,remote):remote?.versions
              const row={draft:value,id,revision:crypto.randomUUID(),versions}
              changes.push(row)
              if(!remote&&(!autosave||value.recovered)&&/^[0-9a-f-]{36}$/.test(id))added.push(id)
              store.put(row)
            }else{
              for(const version of remote?.versions??[])meta.delete(versionKey(id,version.revision))
              store.delete(id)
            }
          }
        }
        for(const draft of edits)update(draft.id,draft)
        if(remove)update(remove)
        const firstNew=edits.find(draft=>!stored.has(draft.id)&&!redirects.has(draft.id))
        if(activeId!==lastActive||remove||firstNew){
          // lastActive belongs to this tab. Another tab may have selected
          // the draft being removed, deleted our next selection or imported
          // the only surviving article while this tab was asleep.
          const shared=meta.get('active')
          shared.onsuccess=()=>{
            if(activeId!==requested)return // conflict copy already selected
            const previous=shared.result as string
            if(previous&&previous!==remove&&(!activeId||activeId===lastActive))return
            // update() has now enqueued its puts/deletes. Check keys after
            // those writes, in this same transaction, without reading bodies.
            const selected=store.getKey(activeId)
            selected.onsuccess=()=>{
              if(selected.result!==undefined){
                if(activeId!==previous)meta.put(activeId,'active')
              }else if(!previous||previous===remove){
                if(firstNew)meta.put(firstNew.id,'active')
                else{
                  const first=store.openKeyCursor()
                  first.onsuccess=()=>meta.put(first.result?.primaryKey??'','active')
                }
              }
            }
          }
        }
      })
      // A failed transaction has written nothing. Give the live article
      // priority over the optional automatic checkpoint if storage is full.
      return persist(true).catch(error=>{
        if(error?.name==='QuotaExceededError'&&edits.length)return persist(false)
        throw error
      })
    })
    if(!remove)pending={snapshot,autosave,write}
    tail=write.then(()=>{},()=>{})
    return write
  }
  const commit=(drafts:Draft[],next:string,remove?:string)=>save(drafts,next,false,remove)
  const autosave=(drafts:Draft[],next:string)=>save(drafts,next,true)

  // Export a single committed revision of the library. The visible list can
  // predate edits, additions and removals in another window. Do not install
  // the snapshot into this editor's revision map: a later edit still needs
  // the normal conflict check.
  const backupSnapshot:BackupSnapshot=async(items,all,signal)=>{
    signal.throwIfAborted()
    await tail
    signal.throwIfAborted()
    if(items.some(item=>stored.get(item.id)?.draft!==item)){
      throw new Error('有文章尚未保存，请确认保存成功后再备份。')
    }
    return new Promise<Draft[]>((resolve,reject)=>{
      const tx=db.transaction('drafts','readonly')
      const store=tx.objectStore('drafts')
      const snapshot:Draft[]=[]
      const cancel=()=>{try{tx.abort()}catch{/* The transaction has just finished. */}}
      signal.addEventListener('abort',cancel,{once:true})
      tx.onabort=()=>{
        signal.removeEventListener('abort',cancel)
        reject(signal.reason??tx.error??new DraftConflict('所选文章已在其他窗口修改或删除，请刷新后重新选择。'))
      }
      tx.oncomplete=()=>{
        signal.removeEventListener('abort',cancel)
        if(signal.aborted)reject(signal.reason)
        else resolve(snapshot)
      }
      if(all){
        const request=store.openCursor()
        request.onsuccess=()=>{
          const cursor=request.result
          if(!cursor)return
          const row:StoredDraft=cursor.value
          const local=stored.get(row.id)
          snapshot.push(local?.revision===row.revision?local.draft:lazyBody(row.draft,clean))
          cursor.continue()
        }
      }else{
        // A page or filtered selection is limited to the articles the
        // author saw. Do not silently substitute other rows after a change.
        for(const item of items){
          const request=store.get(item.id)
          request.onsuccess=()=>{
            if(!request.result||request.result.revision!==stored.get(item.id)?.revision){tx.abort();return}
            snapshot.push(item)
          }
        }
      }
    })
  }
  // Two imports can finish together in different tabs. Check the current
  // persisted versions and insert in one transaction, after this tab's edits.
  function importDraft(draft:Draft,signal:AbortSignal){
    pending=undefined
    const write=tail.then(()=>{
      signal.throwIfAborted()
      if(!draft.source||draft.markdown===undefined)throw new Error('缺少来源稿件')
      const source=draft.source
      return new Promise<Draft>((resolve,reject)=>{
        const tx=db.transaction(['drafts','meta'],'readwrite')
        const store=tx.objectStore('drafts')
        const cancel=()=>{try{tx.abort()}catch{/* The import is already committed. */}}
        signal.addEventListener('abort',cancel,{once:true})
        let selected:StoredDraft
        let matchingCopy:StoredDraft|undefined
        let inserted=false
        const cursor=store.openCursor()
        cursor.onsuccess=()=>{
          const entry=cursor.result
          const row:StoredDraft|undefined=entry?.value
          if(entry&&row){
            const prior=row.draft
            if(prior.source?.platform!==source.platform||
              (source.platform==='obsidian'&&prior.source.platform==='obsidian'&&source.noteId!==prior.source.noteId)||
              (source.platform==='notion'&&(prior.cover!==draft.cover||(prior.excerpt||'')!==(draft.excerpt||'')))||
              (source.platform==='markdown'||source.platform==='obsidian'
                ?prior.cover!==draft.cover||(prior.excerpt||'')!==(draft.excerpt||'')
                :!('url' in prior.source)||prior.source.url!==source.url)||
              prior.title!==draft.title||prior.markdown!==draft.markdown){
              entry.continue()
              return
            }
            // UUIDs of restored copies normally sort before source-* IDs.
            // Keep the copy as a fallback only, so its platform settings
            // and its revision cannot shadow the original import.
            if(prior.recovered){
              if(!matchingCopy||row.id===lastActive)matchingCopy=row
              entry.continue()
              return
            }
          }
          const match=row??matchingCopy
          if(match){
            const local=stored.get(match.id)
            if(local&&local.revision!==match.revision){
              tx.abort()
              return
            }
            selected=local??match
            if(!local)selected.draft.body=clean(selected.draft.body)
          }else{
            selected={id:draft.id,revision:crypto.randomUUID(),draft}
            store.add(selected)
            inserted=true
          }
          tx.objectStore('meta').put(selected.id,'active')
        }
        tx.onabort=()=>{
          signal.removeEventListener('abort',cancel)
          reject(signal.reason??tx.error??new DraftConflict())
        }
        tx.oncomplete=()=>{
          signal.removeEventListener('abort',cancel)
          stored.set(selected.id,selected)
          deleted.delete(selected.id)
          lastActive=selected.id
          resolve(selected.draft)
          if(inserted)announce(selected.id)
        }
      })
    })
    tail=write.then(()=>{},()=>{})
    return write
  }
  // Other tabs can add articles without replacing this window's active editor
  // or bypassing the revision check on its unsaved work.
  async function readAddedBatch(ids:string[],signal?:AbortSignal){
    await tail
    signal?.throwIfAborted()
    const missing=Array.from(new Set(ids)).filter(id=>!stored.has(id)&&!deleted.has(id))
    const incoming:StoredDraft[]=[]
    for(let start=0;start<missing.length;start+=64){
      await new Promise<void>((resolve,reject)=>{
        const tx=db.transaction('drafts','readonly')
        const store=tx.objectStore('drafts')
        tx.oncomplete=()=>resolve()
        tx.onabort=()=>reject(tx.error)
        for(const id of missing.slice(start,start+64)){
          const request=store.get(id)
          request.onsuccess=()=>{if(request.result)incoming.push(request.result)}
        }
      })
      signal?.throwIfAborted()
    }
    const added:Draft[]=[]
    for(const row of incoming){
      const id=row.id
      if(!stored.has(id)&&!deleted.has(id)){
        row.draft=lazyBody(row.draft,clean)
        stored.set(id,row)
        added.push(row.draft)
      }
    }
    return added
  }
  async function readAdded(id:string){
    return (await readAddedBatch([id]))[0] as Draft|undefined
  }
  function watchAdded(onAdded:(drafts:Draft[])=>void,onError:()=>void){
    let channel:BroadcastChannel|undefined
    try{channel=new BroadcastChannel(importsChannel)}catch{/* Check keys on focus instead. */}
    if(!channel&&typeof window==='undefined')return
    const controller=new AbortController()
    const {signal}=controller
    const hidden=()=>typeof document!=='undefined'&&document.visibilityState==='hidden'
    let checking=false,again=false
    const queued=new Set<string>()
    // Frozen pages may miss imports. Fetch only keys on wake, then load new
    // records in small groups. Never refresh revisions beneath local edits.
    async function refresh(scan=false){
      if(signal.aborted||hidden())return
      if(checking){if(scan)again=true;return}
      checking=true
      try{
        do{
          again=false
          if(scan){
            const keys=await new Promise<IDBValidKey[]>((resolve,reject)=>{
              const tx=db.transaction('drafts','readonly')
              const request=tx.objectStore('drafts').getAllKeys()
              tx.oncomplete=()=>resolve(request.result)
              tx.onabort=()=>reject(tx.error)
            })
            if(signal.aborted||hidden())return
            for(const key of keys)if(typeof key==='string'&&!stored.has(key))queued.add(key)
          }
          const ids=Array.from(queued)
          queued.clear()
          if(ids.length){
            const added=await readAddedBatch(ids,signal)
            if(!signal.aborted&&added.length)onAdded(added)
          }
          scan=again
        }while(!signal.aborted&&!hidden()&&(again||queued.size))
      }catch{if(!signal.aborted)onError()}
      finally{checking=false}
    }
    if(channel)channel.onmessage=({data})=>{
      if(hidden())return
      const ids=typeof data==='string'&&data.startsWith('source-')?[data]:
        Array.isArray(data)?data.filter(id=>typeof id==='string'&&/^[0-9a-f-]{36}$/.test(id)):[]
      if(!ids.length)return
      for(const id of ids)queued.add(id)
      void refresh()
    }
    let scheduled=false
    const wake=()=>{
      if(hidden()||scheduled)return
      scheduled=true
      queueMicrotask(()=>{scheduled=false;void refresh(true)})
    }
    const restore=(event:PageTransitionEvent)=>{if(event.persisted)wake()}
    if(typeof window!=='undefined'){
      if(!channel)window.addEventListener('focus',wake)
      window.addEventListener('pageshow',restore)
    }
    if(typeof document!=='undefined')document.addEventListener('visibilitychange',wake)
    return ()=>{
      controller.abort()
      channel?.close()
      if(typeof window!=='undefined'){
        window.removeEventListener('focus',wake)
        window.removeEventListener('pageshow',restore)
      }
      if(typeof document!=='undefined')document.removeEventListener('visibilitychange',wake)
    }
  }
  async function restoreCopies(copies:Draft[],next:string){
    const ids=copies.map(d=>d.id)
    if(new Set(ids).size!==ids.length||ids.some(id=>stored.has(id)||deleted.has(id)))throw new DraftConflict()
    await commit(copies,next)
  }
  // A failed autosave settles the queue too. Pin only the exact draft the
  // author saw, never the preceding successful write with the same ID.
  async function versions(id:string,pin?:Draft){
    await tail
    if(pin&&stored.get(id)?.draft!==pin)throw new VersionSaveError('当前修改尚未保存，请先重新保存文章。')
    return new Promise<Version[]>((resolve,reject)=>{
      const tx=db.transaction(['drafts','meta'],pin?'readwrite':'readonly')
      const store=tx.objectStore('drafts')
      const read=store.get(id)
      let list:Version[]=[]
      read.onsuccess=()=>{
        const row:StoredDraft|undefined=read.result
        if(!row||row.revision!==stored.get(id)?.revision){reject(new DraftConflict());tx.abort();return}
        if(pin){
          try{row.versions=checkpoint(tx.objectStore('meta'),row,true)}
          catch(error){reject(error);tx.abort();return}
          store.put(row)
        }
        list=row.versions??[]
      }
      tx.oncomplete=()=>resolve(list)
      tx.onabort=()=>reject(tx.error)
    })
  }
  async function readVersion(id:string,revision:string){
    return new Promise<Draft>((resolve,reject)=>{
      const request=db.transaction('meta').objectStore('meta').get(versionKey(id,revision))
      request.onsuccess=()=>{
        const value:Draft|undefined=request.result
        if(!value||value.id!==id)return reject(new DraftConflict())
        resolve({...value,body:clean(value.body)})
      }
      request.onerror=()=>reject(request.error)
    })
  }
  function revisionOf(draft:Draft){
    const row=stored.get(draft.id)
    return row?.draft===draft?row.revision:undefined
  }
  return {active,get drafts(){return Array.from(stored.values(),row=>row.draft)},revisionOf,commit,autosave,backupSnapshot,importDraft,restoreCopies,readAdded,watchAdded,versions,readVersion,close:()=>db.close()}
}
