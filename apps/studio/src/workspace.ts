import type {Draft} from './data'

type WorkspaceData={drafts:Draft[],active:string}
type StoredDraft={id:string,revision:string,draft:Draft}
export class DraftConflict extends Error {}

function database(){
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
    request.onsuccess=()=>{
      if(request.result!==undefined){
        active=request.result
        const all=drafts.getAll()
        all.onsuccess=()=>{rows=all.result}
        return
      }
      try{
        const data=legacy()
        rows=data.drafts.map(draft=>({id:draft.id,draft,revision:crypto.randomUUID()}))
        for(const entry of rows)drafts.add(entry)
        active=data.active
        meta.put(active,'active')
      }catch(error){tx.abort();reject(error)}
    }
  })
}

export async function openWorkspace(legacy:()=>WorkspaceData,clean:(body:string)=>string){
  const db=await database()
  const {rows,active}=await initialize(db,legacy).catch(error=>{db.close();throw error})
  for(const row of rows)row.draft.body=clean(row.draft.body)
  const stored=new Map(rows.map(row=>[row.id,row]))
  let lastActive=active
  let tail=Promise.resolve()
  let pending:{snapshot:WorkspaceData,write:Promise<void>}|undefined

  // Serialize edits and deletions from this window. Compare revisions inside
  // the same transaction as the write, so a stale tab can't restore a deleted
  // article or silently overwrite a newer version.
  function commit(drafts:Draft[],next:string,remove?:string){
    // Only coalesce full snapshots that haven't started writing. An import,
    // deletion, or change of active article always starts a separate transaction.
    if(!remove&&pending&&pending.snapshot.active===next&&pending.snapshot.drafts.length===drafts.length&&
      pending.snapshot.drafts.every((draft,i)=>draft.id===drafts[i].id)){
      pending.snapshot.drafts=drafts
      return pending.write
    }
    pending=undefined
    const snapshot={drafts,active:next}
    const write=tail.then(()=>{
      if(pending?.snapshot===snapshot)pending=undefined
      const edits=snapshot.drafts.filter(d=>stored.get(d.id)?.draft!==d)
      if(!edits.length&&next===lastActive&&!remove)return
      return new Promise<void>((resolve,reject)=>{
        const tx=db.transaction(['drafts','meta'],'readwrite')
        const store=tx.objectStore('drafts')
        const changes=edits.map(draft=>({draft,id:draft.id,revision:crypto.randomUUID()}))
        tx.oncomplete=()=>{
          for(const row of changes)stored.set(row.id,row)
          if(remove)stored.delete(remove)
          lastActive=next
          resolve()
        }
        tx.onabort=()=>reject(tx.error)
        function update(id:string,row?:StoredDraft){
          const current=store.get(id)
          current.onsuccess=()=>{
            if(current.result?.revision!==stored.get(id)?.revision){
              tx.abort()
              reject(new DraftConflict())
              return
            }
            if(row)store.put(row)
            else store.delete(id)
          }
        }
        for(const row of changes)update(row.id,row)
        if(remove)update(remove)
        if(next!==lastActive)tx.objectStore('meta').put(next,'active')
      })
    })
    if(!remove)pending={snapshot,write}
    tail=write.catch(()=>{})
    return write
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
        const cancel=()=>tx.abort()
        signal.addEventListener('abort',cancel,{once:true})
        let selected:StoredDraft
        let inserted=false
        const cursor=store.openCursor()
        cursor.onsuccess=()=>{
          const entry=cursor.result
          if(entry){
            const row:StoredDraft=entry.value
            const prior=row.draft
            if(prior.source?.platform!==source.platform||
              (source.platform!=='markdown'&&(!('url' in prior.source)||prior.source.url!==source.url))||
              prior.title!==draft.title||prior.markdown!==draft.markdown){
              entry.continue()
              return
            }
            const local=stored.get(row.id)
            if(local&&local.revision!==row.revision){
              tx.abort()
              return
            }
            selected=local??row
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
          lastActive=selected.id
          resolve(selected.draft)
          if(inserted&&typeof BroadcastChannel!=='undefined'){
            const channel=new BroadcastChannel('linkgo-imports')
            channel.postMessage(selected.id)
            channel.close()
          }
        }
      })
    })
    tail=write.then(()=>{},()=>{})
    return write
  }
  // Other tabs can add articles without replacing this window's active editor
  // or bypassing the revision check on its unsaved work.
  async function readAdded(id:string){
    await tail
    if(stored.has(id))return
    return new Promise<Draft|undefined>((resolve,reject)=>{
      const request=db.transaction('drafts').objectStore('drafts').get(id)
      request.onsuccess=()=>{
        const row:StoredDraft|undefined=request.result
        if(!row||stored.has(id)){resolve(undefined);return}
        row.draft.body=clean(row.draft.body)
        stored.set(id,row)
        resolve(row.draft)
      }
      request.onerror=()=>reject(request.error)
    })
  }
  return {active,drafts:rows.map(row=>row.draft),commit,importDraft,readAdded,close:()=>db.close()}
}
