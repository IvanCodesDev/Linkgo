import {useEffect,useMemo,useRef,useState} from 'react'
import {File,Music2,Video,Image as Picture,X} from 'lucide-react'
import {fileKinds} from './articleFiles'
import {articleResources,isRemotePicture,type Resource} from './editorResources'

export function Resources({source,close,rename,replace,remove,locate,localize}:{source:string,locate:(item:Resource)=>void,close:()=>void,rename:(item:Resource,name:string)=>void,replace:(item:Resource)=>void,remove:(item:Resource)=>void,localize:(items:Resource[])=>void}){
  const items=useMemo(()=>articleResources(source),[source])
  const remote=useMemo(()=>items.filter(isRemotePicture),[items])
  const [query,setQuery]=useState('')
  const needle=query.trim().normalize('NFKC').toLowerCase()
  const visible=needle?items.filter(item=>(item.label+(item.missing?' 图片未导入':'')).normalize('NFKC').toLowerCase().includes(needle)):items
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{dialog.current?.showModal()},[])
  return <dialog ref={dialog} className="resources" aria-labelledby="resources-label" onCancel={close}>
    <div className="modal-head"><h2 id="resources-label">文章文件</h2><button aria-label="关闭" onClick={close}><X/></button></div>
    {!!remote.length&&<button className="save-linked" onClick={()=>localize(remote)}>将全部 {remote.length} 张外链图片存到本机</button>}
    {!items.length&&<p className="muted">当前文章还没有图片或附件。</p>}
    {(items.length>6||query)&&<input type="search" aria-label="搜索文件名" placeholder="搜索文件名" value={query} onChange={e=>setQuery(e.target.value)}/>}
    {!!items.length&&!visible.length&&<p className="muted">没有符合条件的文件</p>}
    {visible.map((item,index)=>{
      const Icon={image:Picture,video:Video,audio:Music2,file:File}[item.kind]
      return <div className="resource-row" key={item.from+'-'+item.label}><Icon/><div>
        {item.missing?<span className="missing-image">图片未导入{item.label?' · '+item.label:''}</span>:<form onSubmit={e=>{e.preventDefault();rename(item,String(new FormData(e.currentTarget).get('name')||''))}}>
          <input name="name" aria-label={'第 '+(index+1)+' 个文件的名称'} defaultValue={item.label} required/><button>保存名称</button>
        </form>}<div className="resource-actions"><span>{isRemotePicture(item)?'外链图片':fileKinds[item.kind]} · 第 {item.line} 行</span>
          <button aria-label={'定位到正文第 '+item.line+' 行'} onClick={()=>locate(item)}>定位</button><button onClick={()=>replace(item)}>{item.missing?'补选原图':'替换'}</button><button onClick={()=>remove(item)}>从正文移除</button></div>
      </div></div>
    })}
  </dialog>
}
