import {useEffect,useRef,useState} from 'react'
import {forTarget} from './variants'
import {Check,ChevronRight,Folder as FolderIcon,X} from 'lucide-react'
import type {Destination,DocumentPlatform,Draft} from './data'
import {connectNotion,documentAccess,listFolders,type Folder} from './documentAccess'
import {isTarget,targets} from './deliveryTargets'
import {microsoftBoard,redditBoard} from '../../extension/draftLinks.mjs'
import {ObsidianPicker} from './ObsidianPicker'
import {extensionDownload,sendExtensionMessage} from './extensionClient'

const key=(platform:DocumentPlatform,account:string)=>'linkgo.location.'+platform+'.'+account

function LocationPicker({platform,title,choose}:{platform:DocumentPlatform,title:string,choose:(value?:Destination)=>void}){
  const notion=platform==='notion'
  const drive=platform==='dingtalk'||platform==='tencentdocs'
  const yuque=platform==='yuque'
  const [account,setAccount]=useState('')
  const [items,setItems]=useState<Folder[]>([])
  const [path,setPath]=useState<Folder[]>([])
  const [saved,setSaved]=useState<Destination>()
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState('')
  const [selected,setSelected]=useState<Destination>()
  const request=useRef<AbortController|null>(null)
  function select(value?:Destination){setSelected(value);choose(value)}
  async function load(next:Folder[]=[],useSaved=false){
    request.current?.abort()
    request.current=new AbortController()
    const {signal}=request.current
    setLoading(true)
    setError('')
    setSaved(undefined)
    select()
    try{
      const {account:identity,folders,duplicate}=await listFolders(platform,next.at(-1)?.id,signal,drive?{title}:undefined)
      if(signal.aborted)return
      if(duplicate)throw Error('个人目录已有同名文档。请先核对原文档，或更换标题后再分发。')
      if(next.length&&identity!==account)throw Error('账号已切换，请刷新保存位置')
      setAccount(identity)
      setItems(folders)
      setPath(next)
      if((notion||drive)&&folders.length===1){
        select({account:identity,id:folders[0].id,label:folders[0].name})
        return
      }
      if(!next.length&&useSaved){
        let last:Destination|undefined
        try{last=JSON.parse(localStorage.getItem(key(platform,identity))||'null')}catch{/* Storage is optional. */}
        const matched=folders.find(f=>f.id===last?.id)
        if(last?.account===identity&&matched){
          if(yuque&&last.parent){
            const sub=await listFolders(platform,matched.id,signal)
            if(signal.aborted)return
            const group=sub.folders.find(f=>f.id===last?.parent)
            if(!group||sub.account!==identity)return
            const value={account:identity,id:matched.id,parent:group.id,label:matched.name+' / '+group.name}
            setSaved(value)
            select(value)
          }else{
            const value={account:identity,id:matched.id,label:matched.name}
            setSaved(value)
            select(value)
          }
        }
      }
      if(next.length){
        const folder=next.at(-1)!
        select({account:identity,id:folder.id,label:next.map(f=>f.name).join(' / ')})
      }
    }catch(e){
      if(!signal.aborted)setError(e instanceof Error&&e.name!=='TimeoutError'?e.message:'保存位置读取失败，请刷新重试')
    }finally{if(!signal.aborted)setLoading(false)}
  }
  useEffect(()=>{void load([],true);return ()=>request.current?.abort()},[])
  const reconnect=useRef(false)
  useEffect(()=>{
    function refresh(){
      if(reconnect.current){reconnect.current=false;void load([],true)}
    }
    window.addEventListener('focus',refresh)
    return ()=>window.removeEventListener('focus',refresh)
  },[])
  async function connect(){
    select()
    reconnect.current=true
    try{await connectNotion()}catch(e){reconnect.current=false;setError((e as Error).message)}
  }
  async function disconnect(){
    select()
    setLoading(true)
    try{
      await documentAccess('disconnect')
      if(request.current?.signal.aborted)return
      setAccount('')
      void load()
    }catch{
      if(request.current?.signal.aborted)return
      setLoading(false)
      setError('飞书断开失败')
    }
  }
  const personalDrive=platform==='feishu'&&error.includes('飞书个人')
  return <section className="doc-place">
    <div className="doc-name"><strong>{targets[platform].name}</strong>
      {notion&&!loading&&<button onClick={connect}>{account&&!error?'管理连接':'连接 Notion'}</button>}
      {!loading&&platform==='feishu'&&account&&!items.some(f=>f.id==='personal-drive')&&!error&&<button onClick={disconnect}>断开连接</button>}
      <button disabled={loading} onClick={()=>load([],true)}>刷新</button></div>
    {loading?<p>读取保存位置…</p>:error?<p role="alert">{error}
      {!notion&&(personalDrive||/登录/.test(error))&&<a href={personalDrive?'https://my.feishu.cn/drive/home/':targets[platform].login}
        target="_blank" rel="noreferrer" onClick={()=>{reconnect.current=true}}>
        {drive?'登录'+targets[platform].name:yuque?'登录语雀':personalDrive?'打开飞书个人云盘':'连接飞书'}
      </a>}
      {/扩展|0\.6\.10/.test(error)&&<a href={extensionDownload} download>下载扩展</a>}</p>:
      drive?<p>{selected?.label} · 新建文档，沿用个人目录的权限</p>:
      notion?<p>{selected?.label}{selected?.id!=='private'&&' · 新页面沿用父页面权限'}</p>:
      saved?<div className="doc-name"><span>{saved.label}</span><button onClick={()=>{setSaved(undefined);select()}}>更改</button></div>:
      <>
        {path.length>0&&<button className="doc-path" onClick={()=>load(path.slice(0,-1))}>‹ 返回 · {path.map(f=>f.name).join(' / ')}</button>}
        <div className="doc-folders">
          {yuque&&!!path.length&&<button aria-pressed={selected?.id===path[0].id&&!selected.parent} onClick={()=>select({account,id:path[0].id,label:path[0].name})}>知识库根目录{selected?.id===path[0].id&&!selected.parent&&<Check size={15}/>}</button>}
          {yuque&&!path.length&&!items.length&&<p>请先在语雀打开一个个人私密知识库，再刷新列表。</p>}
          {items.map(folder=>{
            const group=yuque&&path.length>0
            const active=(group?selected?.parent:selected?.id)===folder.id
            return <div key={folder.id} className="doc-row">
              <button aria-pressed={active} onClick={()=>select({account,...(group?{id:path[0].id,parent:folder.id}:{id:folder.id}),label:[...path,folder].map(f=>f.name).join(' / ')})}>
                <FolderIcon size={16}/><span>{folder.name}</span>{active?<Check size={15}/>:null}
              </button>
              {!group&&folder.id!=='root'&&folder.id!=='personal-drive'&&<button aria-label={'进入'+folder.name} onClick={()=>load([...path,folder])}><ChevronRight size={16}/></button>}
            </div>
          })}
          {!yuque&&path.length>0&&<button aria-pressed={selected?.id===path.at(-1)?.id} onClick={()=>select({account,id:path.at(-1)!.id,label:path.map(f=>f.name).join(' / ')})}>保存到当前文件夹{selected?.id===path.at(-1)?.id&&<Check size={15}/>}</button>}
        </div>
      </>}
  </section>
}

const boardKey='linkgo.location.microsoft'
function BoardPicker({select}:{select:(value?:Destination)=>void}){
  const [url,setUrl]=useState('')
  const [boards,setBoards]=useState<string[]>([])
  function choose(value:string){
    setUrl(value)
    const id=microsoftBoard(value)
    select(id?{id,label:id.split('/').at(-1)!,account:''}:undefined)
  }
  async function load(){
    const reply=await sendExtensionMessage({type:'microsoftBoards'},'扩展未连接',
      {timeoutMs:4000,timeoutMessage:'未能获取版块'}).catch(()=>undefined)
    const items=reply?.boards
    setBoards(Array.isArray(items)?items.filter(item=>microsoftBoard(item)===item):[])
  }
  useEffect(()=>{
    try{const saved=microsoftBoard(localStorage.getItem(boardKey));if(saved)choose(saved)}catch{/* Optional preference. */}
    void load()
  },[])
  return <section className="doc-place">
    <div className="doc-name"><strong>微软开发者社区</strong>
      <a href="https://techcommunity.microsoft.com/" target="_blank" rel="noreferrer">浏览社区</a>
      <button onClick={load}>刷新</button>
    </div>
    <p>选择已打开的讨论版块，或粘贴版块主页链接。</p>
    <div className="doc-folders">{boards.map(item=><button key={item} onClick={()=>choose(item)}>
      <span>{item.split('/').slice(-3).filter(s=>s!=='discussions').join(' / ')}</span>
      {microsoftBoard(url)===item&&<Check size={15}/>}
    </button>)}</div>
    <input className="board-url" aria-label="微软讨论版块链接" value={url} placeholder="https://techcommunity.microsoft.com/category/…/discussions/…"
      onChange={e=>choose(e.target.value)}/>
    {url&&!microsoftBoard(url)&&<p role="alert">请使用版块主页链接，具体帖子链接无法创建讨论。</p>}
  </section>
}

function RedditPicker({select}:{select:(value?:Destination)=>void}){
  const [value,setValue]=useState('')
  const [profile,setProfile]=useState(false)
  function choose(input:string,personal=false){
    setValue(input)
    setProfile(personal)
    const id=redditBoard(input)
    select(personal?{id:'@me',label:'我的个人资料',account:''}:id?{id,label:'r/'+id,account:''}:undefined)
  }
  return <section className="doc-place">
    <div className="doc-name"><strong>Reddit</strong>
      <a href="https://www.reddit.com/" target="_blank" rel="noreferrer">浏览社区</a>
    </div>
    <p>填写帖子所属社区，或选择个人资料。只保存草稿，发布前请核对版规。</p>
    <input className="board-url" aria-label="Reddit 社区" value={value} placeholder="r/社区名 或社区主页链接"
      onChange={e=>choose(e.target.value)} autoComplete="off" spellCheck={false}/>
    {value&&!redditBoard(value)&&<p role="alert">请输入社区名或社区主页链接，不能使用帖子链接。</p>}
    <div className="doc-folders"><button type="button" aria-pressed={profile} onClick={()=>choose('',!profile)}>
      <span>我的个人资料</span>{profile&&<Check size={15}/>}
    </button></div>
  </section>
}

export function DocumentDestinations({article,close,confirm}:{article:Draft,close:()=>void,confirm:(article:Draft)=>void}){
  const modal=useRef<HTMLDialogElement>(null)
  const platforms=article.targets.filter((id):id is DocumentPlatform=>id==='dingtalk'||id==='tencentdocs'||id==='yuque'||id==='feishu'||id==='notion')
  const [selected,setSelected]=useState<NonNullable<Draft['destinations']>>({})
  useEffect(()=>{modal.current?.showModal()},[])
  const obsidian=article.targets.includes('obsidian')
  const microsoft=article.targets.includes('microsoft')
  const reddit=article.targets.includes('reddit')
  const ready=platforms.every(id=>selected[id])&&(!obsidian||!!selected.obsidian)&&(!microsoft||!!selected.microsoft)&&(!reddit||!!selected.reddit)
  const remaining=article.targets.filter(isTarget).filter(id=>(id!=='dingtalk'&&id!=='tencentdocs'&&id!=='yuque'&&id!=='feishu'&&id!=='notion'&&id!=='obsidian'&&id!=='microsoft'&&id!=='reddit')||!!selected[id])
  function submit(){
    const destinations:NonNullable<Draft['destinations']>={}
    for(const platform of platforms){
      const value=selected[platform]
      if(!value)continue
      destinations[platform]=value
      try{localStorage.setItem(key(platform,value.account),JSON.stringify(value))}catch{/* Preferences are optional. */}
    }
    if(obsidian&&selected.obsidian)destinations.obsidian=selected.obsidian
    if(reddit&&selected.reddit)destinations.reddit=selected.reddit
    if(microsoft&&selected.microsoft){
      destinations.microsoft=selected.microsoft
      try{localStorage.setItem(boardKey,selected.microsoft.id)}catch{/* Optional preference. */}
    }
    confirm({...article,targets:remaining,destinations})
  }
  return <dialog ref={modal} className="duplicate doc-locations" onCancel={close} aria-labelledby="doc-heading">
    <div className="modal-head"><h2 id="doc-heading">保存位置</h2><button aria-label="关闭" onClick={close}><X size={18}/></button></div>
    <p className="muted">{platforms.includes('notion')&&'Notion 将新建可编辑页面，可在连接页指定父页面。'}{platforms.includes('yuque')&&'选择语雀个人私密知识库，或展开选择分组。'}{platforms.includes('feishu')&&'飞书文档沿用所选文件夹的访问权限。'}</p>
    {obsidian&&<ObsidianPicker choose={value=>setSelected(current=>({...current,obsidian:value}))}/>}
    {reddit&&<RedditPicker select={value=>setSelected(current=>({...current,reddit:value}))}/>}
    {microsoft&&<BoardPicker select={value=>setSelected(current=>({...current,microsoft:value}))}/>}
    {platforms.map(platform=><LocationPicker key={platform} platform={platform} title={forTarget(article,platform).title} choose={value=>setSelected(current=>({...current,[platform]:value}))}/>)}
    <button className="primary" disabled={!ready} onClick={submit}>确认并继续</button>
    {!ready&&remaining.length>0&&<button className="text-action" onClick={submit}>
      仅分发到{remaining.length===1?targets[remaining[0]].name:'已就绪的 '+remaining.length+' 个平台'}
    </button>}
  </dialog>
}
