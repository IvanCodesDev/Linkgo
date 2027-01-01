import {extensionDownload} from './extensionClient'
import {useEffect,useRef,useState} from 'react'
import {X} from 'lucide-react'
import {Choice} from './Choice'
import {CoverUpload} from './CoverUpload'
import {coverPresets} from './coverGeometry'
import type {Draft} from './data'
import type {Variant} from './variants'
import {articleExcerpt,excerptCounter,excerptGroup} from './articleExcerpt'
import {titleMeasure} from './preflight'
import {targets,isTarget} from './deliveryTargets'

import {checkExtension} from './sendDraft'
import {type Groups,readGroups,saveGroups,exportGroups,importGroups} from './platformGroups'
import {extensionLabel,extensionRelease,olderPackage} from './extensionRelease'
function ExtensionStatus(){
  const [status,setStatus]=useState<Awaited<ReturnType<typeof checkExtension>>>()
  const [attempt,setAttempt]=useState(0)
  useEffect(()=>{
    let active=true
    void checkExtension(true).then(next=>{if(active)setStatus(next)},()=>{if(active)setStatus({state:'unreachable'})})
    return ()=>{active=false}
  },[attempt])
  const current=status?.state==='connected'?status.version:undefined
  const updateAvailable=olderPackage(current)
  const edge=/Edg\//.test(navigator.userAgent)
  return <>
    <div className="option-line"><small role="status">{!status?'正在连接扩展…':status.state==='wrongPage'?'请从本机文章编辑器打开':status.state==='unreachable'?'未连接 LinkGo 扩展':'扩展已连接 '+(extensionLabel(current)??'')+(updateAvailable?' · 可更新至 '+extensionRelease:'')}</small>
      <button disabled={!status} onClick={()=>{setStatus(undefined);setAttempt(i=>i+1)}}>重新检测</button></div>
    {status&&status.state!=='wrongPage'&&(!current||updateAvailable)&&<details>
      <summary>{current?'更新':'安装'}扩展</summary>
      <p><a href={extensionDownload} download>下载 LinkGo {extensionRelease}</a> 并解压。在 {edge?'edge://extensions':'chrome://extensions'} 开启开发者模式，{current?'替换原扩展目录里的文件后点重新加载':'加载解压后的文件夹'}。回到文章编辑器重新检测。</p>
    </details>}
  </>
}
export function PlatformOptions({article,update,close}:{article:Draft,update:(change:Partial<Draft>)=>void,close:()=>void}){
  const ref=useRef<HTMLDialogElement>(null)
  const [groups,setGroups]=useState<Groups>([])
  const [name,setName]=useState('')
  const [ids,setIds]=useState(()=>article.targets.filter(isTarget))
  const [variants,setVariants]=useState(article.variants??{})
  const [active,setActive]=useState<string>(ids[0]||'')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [note,setNote]=useState('')
  const file=useRef<HTMLInputElement>(null)
  function download(){
    try{
      const a=document.createElement('a')
      a.href=URL.createObjectURL(new Blob([exportGroups()],{type:'application/json'}))
      a.download='LinkGo-平台组合.json'
      a.click()
      setTimeout(()=>URL.revokeObjectURL(a.href),30000)
    }catch{setError('无法读取本地组合')}
  }
  async function restore(source:File){
    setBusy(true);setError('');setNote('')
    try{
      const result=await importGroups(source)
      setGroups(result.groups)
      setNote('已导入 '+result.count+' 个组合。同名组合保留本机设置。')
    }catch{setError('无法导入，请检查组合文件及浏览器可用空间。最多保存 200 个组合。')}
    finally{setBusy(false)}
  }
  useEffect(()=>{
    ref.current?.showModal()
    try{setGroups(readGroups())}catch{setError('无法读取本地组合')}
  },[])
  function saveGroup(remove?:string){
    const label=name.trim()
    try{
      const latest=readGroups()
      if(!remove&&latest.some(g=>g.name===label))return setError('组合名称已存在')
      const next=remove?latest.filter(g=>g.name!==remove):[...latest,{ids,name:label}]
      saveGroups(next);setNote('')
      setGroups(next);setName('');setError('')
    }catch{setError('无法保存组合，请检查浏览器存储')}
  }
  const current=variants[active]??{}
  const preset=isTarget(active)&&coverPresets[active]
  function change(patch:Variant){
    setVariants(all=>{
      const next={...all}
      const value={...next[active],...patch}
      if(Object.values(value).every(v=>v===undefined))delete next[active]
      else next[active]=value
      return next
    })
  }
  const intro=isTarget(active)&&excerptGroup(active)!=='none'?articleExcerpt(active,current.excerpt??article.excerpt):null
  const title=isTarget(active)&&titleMeasure(active,current.title?.trim()||article.title)
  return <dialog ref={ref} className="studio-options" aria-label="平台设置" onCancel={e=>{if(busy)e.preventDefault();else close()}}>
    <div className="modal-head"><h2>平台设置</h2><button disabled={busy} onClick={close} aria-label="关闭"><X/></button></div>
    <div className="options-body">
    <details className="group-manager" open={groups.length>0&&!ids.length}>
      <summary>常用组合<small>已选 {ids.length} 个平台</small></summary>
    {groups.map(g=><div key={g.name} className="option-line">
      <button className="group-name" disabled={busy} onClick={()=>{
        const next=g.ids.filter(isTarget)
        setIds(next);setActive(next[0]||'')
      }}>{g.name} · {g.ids.length}</button>
      <button disabled={busy} aria-label={'删除组合 '+g.name} onClick={()=>saveGroup(g.name)}>删除</button></div>)}
    <div className="option-line"><input maxLength={30} aria-label="组合名称" placeholder="给当前选择命名" value={name} onChange={e=>setName(e.target.value)}/>
      <button disabled={!ids.length||!name.trim()||busy} onClick={()=>saveGroup()}>保存组合</button></div>
    <div className="option-line">
      <button disabled={busy} onClick={()=>file.current?.click()}>导入组合</button>
      {groups.length>0&&<button disabled={busy} onClick={download}>导出组合</button>}
      <input hidden type="file" accept=".json" ref={file} onChange={e=>{
        const source=e.target.files?.[0]
        if(source)void restore(source)
        e.target.value=''
      }}/>
    </div>
    </details>
    {note&&<p role="status">{note}</p>}
    {error&&<p role="alert">{error}</p>}
    {isTarget(active)?<>
      <div className="option-line"><h3>单独设置</h3>
        <button disabled={!variants[active]||busy} onClick={()=>change({title:undefined,excerpt:undefined,cover:undefined,coverCrop:undefined})}>恢复通用设置</button></div>
      <div inert={busy}><Choice label="选择平台" options={ids.map(id=>[id,targets[id].name+(variants[id]?' · 已调整':'')])}
        value={active} onChange={setActive}/></div>
      {active!=='baijiahao'&&<small>{preset?'LinkGo 封面预设 '+preset.width+' × '+preset.height+' px':'封面默认保留原比例'}</small>}
      <label>文章标题<input placeholder={article.title||'使用通用标题'} value={current.title??''} onChange={e=>change({title:e.target.value||undefined})}/></label>
      {title&&<small role="status">{title.invalid?'标题需为 '+title.min+' 至 '+title.max+' 个'+title.unit+'，当前 '+title.size:title.size+' / '+title.max}</small>}
      {intro&&<><label>文章简介<textarea rows={3} placeholder={current.excerpt===''?'不发送简介':article.excerpt||'使用通用简介'} value={current.excerpt??''}
        onChange={e=>change({excerpt:e.target.value||undefined})}/></label>
        <div className="option-line"><small role="status">{isTarget(active)&&excerptCounter(active,current.excerpt??article.excerpt)}</small>
        <button onClick={()=>change({excerpt:current.excerpt===''?undefined:''})}>{current.excerpt===''?'恢复通用简介':'不发送简介'}</button></div>
        {intro.truncated&&intro.value&&<details><summary>查看将发送的简介</summary><p>{intro.value}</p></details>}</>}
      {active!=='baijiahao'&&<div className="option-line">
        <CoverUpload key={active} platform={active} cover={(current.cover??article.cover)||undefined} onBusy={setBusy}
          crop={current.coverCrop} inheritedCrop={current.cover===undefined?article.coverCrop:undefined}
          onChange={(cover,coverCrop)=>change({cover:cover??'',coverCrop})}/>
        {current.cover!==undefined&&<button disabled={busy} onClick={()=>change({cover:undefined,coverCrop:undefined})}>恢复通用封面</button>}
      </div>}
    </>:<p>先在目标平台勾选平台，或使用已保存的组合。</p>}
    <ExtensionStatus/>
    </div>
    <div className="option-line apply-settings"><small>仅应用到当前文章</small>
      <button disabled={busy} className="action-btn" onClick={()=>{update({targets:ids,variants:Object.keys(variants).length?variants:undefined});close()}}>应用设置</button></div>
  </dialog>
}
