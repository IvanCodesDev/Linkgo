import {useEffect,useMemo,useRef,useState} from 'react'
import {File,Music2,Video,Image as Picture,X} from 'lucide-react'
import {fileKinds,filePath} from './articleFiles'
import {ImageHostAccess} from './ImageHostAccess'
import {articleResources,isRemotePicture,matchOriginals,type PictureMatch,type Resource} from './editorResources'

export type PictureRepair={checks:Map<string,boolean>,close:()=>void,resume?:()=>void}
type ResourceProps={
  source:string,images:Map<string,string>,repair?:PictureRepair,progress?:string,message?:string
  locate:(item:Resource)=>void,close:()=>void,rename:(item:Resource,name:string)=>void
  replace:(item:Resource,group?:Resource[])=>void,remove:(item:Resource)=>void,localize:(items:Resource[],checked:ReadonlyMap<string,Blob>)=>void
  batch?:(matches:PictureMatch[])=>void
}
export function Resources({source,images,close,rename,replace,remove,locate,localize,repair,progress,message,batch}:ResourceProps){
  const items=useMemo(()=>articleResources(source).map(item=>{
    // Match the rendered src during repair, but do not reparse its already
    // decoded query as another Markdown document.
    if(item.html||!isRemotePicture(item))return item
    try{return {...item,url:encodeURI(item.url).replace(/%25/g,'%')}}catch{return item}
  }),[source])
  const remote=useMemo(()=>items.filter(isRemotePicture),[items])
  const [query,setQuery]=useState('')
  const [readable,setReadable]=useState<Map<string,boolean>|undefined>(repair?.checks)
  const [onlyProblems,setOnlyProblems]=useState(!!repair)
  const [checking,setChecking]=useState(false)
  const [hosts,setHosts]=useState<string[]>([])
  const [error,setError]=useState(false)
  const request=useRef<AbortController|null>(null)
  const checkedFiles=useRef(new Map<string,Blob>())
  const pictures=items.filter(item=>item.kind==='image')
  const address=(item:Resource)=>images.get(item.url)??item.url
  const problem=(item:Resource)=>item.kind==='image'&&(item.missing||readable?.get(address(item))===false)
  const unchecked=readable&&pictures.some(item=>!item.missing&&!readable.has(address(item)))
  const groups=new Map<string,Resource[]>()
  for(const item of pictures){
    if(!item.url||item.missing||!problem(item))continue
    const group=groups.get(item.url)
    if(group)group.push(item)
    else groups.set(item.url,[item])
  }
  const count=pictures.filter(problem).length
  const candidates=pictures.filter(item=>problem(item)&&(item.missing||isRemotePicture(item)))
  const picker=useRef<HTMLInputElement>(null)
  const [selection,setSelection]=useState<{source:string,matches:PictureMatch[]}>()
  const matches=selection?.source===source?selection.matches:undefined
  useEffect(()=>{
    if(!count)setOnlyProblems(false)
  },[count])
  useEffect(()=>()=>{
    request.current?.abort()
    request.current=null
  },[])
  async function scan(retry=false){
    if(request.current){request.current.abort();return}
    const controller=request.current=new AbortController()
    if(!retry)checkedFiles.current=new Map()
    setHosts([])
    setSelection(undefined)
    setChecking(true)
    setError(false)
    try{
      const {checkPictures}=await import('./preflight')
      const refs=new Map<string,string>()
      for(const item of pictures){
        if(item.missing)continue
        const src=address(item)
        const local=filePath(src)||src==='/assets/city-walk.webp'||/^data:image\//i.test(src)
        refs.set(src,local||isRemotePicture(item)?src:'')
      }
      const links=new Set(remote.map(address))
      const broken=new Set(await checkPictures([...refs.values()].filter(src=>src&&!links.has(src)),controller.signal))
      if(links.size){
        const {scanOriginals}=await import('./distributionImages')
        const origins=new Set<string>()
        const failures=await scanOriginals(links,controller.signal,checkedFiles.current,undefined,undefined,origins)
        if(!controller.signal.aborted)setHosts([...origins].sort())
        for(const src of failures.keys())broken.add(src)
      }
      if(!controller.signal.aborted)setReadable(new Map([...refs].map(([url,src])=>[url,!!src&&!broken.has(src)])))
    }catch{
      if(!controller.signal.aborted)setError(true)
    }finally{
      if(request.current===controller){request.current=null;setChecking(false)}
    }
  }
  const needle=query.trim().normalize('NFKC').toLowerCase()
  const filtered=onlyProblems&&count?items.filter(problem):items
  const visible=needle?filtered.filter(item=>(item.label+(item.missing?' 图片未导入':'')).normalize('NFKC').toLowerCase().includes(needle)):filtered
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{dialog.current?.showModal()},[])
  return <dialog ref={dialog} className="resources" aria-labelledby="resources-label" onCancel={close}>
    <div className="modal-head"><h2 id="resources-label">文章文件</h2><button aria-label="关闭" onClick={close}><X/></button></div>
    {!!pictures.length&&<div className="resource-check">
      <button type="button" disabled={!!progress} onClick={()=>scan()}>{checking?'停止检查':readable?'重新检查':'检查正文图片'}</button>
      <span role="status">{checking?'正在检查…':error?'检查中断，请重试':count?count+' 处需处理':unchecked?'有图片待检查':readable?'图片均可读取':''}</span>
      {count>0&&<button type="button" aria-pressed={onlyProblems} onClick={()=>setOnlyProblems(!onlyProblems)}>{onlyProblems?'显示全部文件':'只看需处理'}</button>}
    </div>}
    {hosts.length>0&&<ImageHostAccess hosts={hosts} disabled={!!progress||checking} finish={granted=>{if(granted.length)void scan(true)}}/>}
    {batch&&candidates.length>1&&<div className="batch-repair">
      <input hidden ref={picker} type="file" accept="image/*" multiple aria-label="批量选择原图" onChange={event=>{
        const files=Array.from(event.target.files??[])
        event.target.value=''
        if(files.length)setSelection({source,matches:matchOriginals(candidates,files)})
      }}/>
      <button disabled={!!progress||checking} onClick={()=>picker.current?.click()}>{matches?'重新选择':'批量补图'}</button>
      <span role="status">{!matches?'按文件名匹配，可一次选择多张原图':!matches.length?'没有匹配的唯一文件名，可逐张替换':
        '匹配到 '+matches.length+' 张原图，未匹配的图片将保留'}</span>
      {!!matches?.length&&<>
        <ul>{matches.map(({file,items})=><li key={file.name}>第 {items.map(i=>i.line).join('、')} 行 · {file.name}</li>)}</ul>
        <button disabled={!!progress||checking} onClick={()=>{setSelection(undefined);batch(matches)}}>确认补图</button>
        <button onClick={()=>setSelection(undefined)}>取消</button>
      </>}
    </div>}
    {(progress||message)&&<p className="resource-message" role="status">{progress||message}</p>}
    {repair?.resume&&!count&&<button className="primary resume-send" disabled={!!progress||checking} onClick={repair.resume}>重新检查并分发</button>}
    {!!remote.length&&!onlyProblems&&<button className="save-linked" disabled={!!progress||checking} onClick={()=>localize(remote,checkedFiles.current)}>将全部 {remote.length} 张外链图片存到本机</button>}
    {!items.length&&<p className="muted">当前文章还没有图片或附件。</p>}
    {(items.length>6||query)&&<input type="search" aria-label="搜索文件名" placeholder="搜索文件名" value={query} onChange={e=>setQuery(e.target.value)}/>}
    {!!items.length&&!visible.length&&<p className="muted">没有符合条件的文件</p>}
    {visible.map((item,index)=>{
      const group=groups.get(item.url)
      const Icon={image:Picture,video:Video,audio:Music2,file:File}[item.kind]
      return <div className="resource-row" key={item.from+'-'+item.label+'-'+item.to}><Icon/><div>
        {item.missing?<span className="missing-image">图片未导入{item.label?' · '+item.label:''}</span>:<form onSubmit={e=>{e.preventDefault();rename(item,String(new FormData(e.currentTarget).get('name')||''))}}>
          <input name="name" aria-label={'第 '+(index+1)+' 个文件的名称'} defaultValue={item.label} required/><button disabled={!!progress||checking}>保存名称</button>
        </form>}<div className="resource-actions"><span className={problem(item)?'resource-problem':undefined}>{!item.missing&&problem(item)?'图片无法读取':isRemotePicture(item)?'外链图片':fileKinds[item.kind]} · 第 {item.line} 行</span>
          <button aria-label={'定位到正文第 '+item.line+' 行'} onClick={()=>locate(item)}>定位</button><button disabled={!!progress||checking} onClick={()=>replace(item)}>{item.missing?'补选原图':'替换'}</button>
          {group&&group.length>1&&group[0]===item&&<button disabled={!!progress||checking} onClick={()=>replace(item,group)}>替换同图 {group.length} 处</button>}
          <button disabled={!!progress||checking} onClick={()=>remove(item)}>从正文移除</button></div>
      </div></div>
    })}
  </dialog>
}
