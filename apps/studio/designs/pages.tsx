import {platforms as directory} from '../src/data'
import {Choice} from '../src/Choice'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowLeft, ArrowRight, Check, ChevronRight, Clock3, FileText, History, Image as Photo, Layers, Search, SquarePen } from 'lucide-react'
import '../src/style.css'
import '../src/workflow.css'

const articles = [
  { id:'walk', title:'城市散步指南', date:'12 月 6 日 10:24', image:true, paragraphs:['从街角的梧桐树出发，沿着老邮局旁的小路往前走。清晨的光落在骑楼下，这段路值得慢慢走。','过了路口，街道渐渐安静下来。沿着树荫折返，正好经过一间刚开门的面包房。'] },
  { id:'light', title:'记录街角的清晨', date:'12 月 5 日 16:37', image:false, paragraphs:['清晨七点半，街角的店铺陆续开门。隔着一条马路，玻璃上的树影比昨天又长了一点。','我把相机收进口袋，站在人行道旁等了一会儿。第一班公交驶过，街区才慢慢醒来。'] },
  { id:'notes', title:'一份周末阅读手记', date:'12 月 3 日 09:12', image:false, paragraphs:['周末整理书架时，翻到了夹在书里的旧便签。上面记着第一次读到这篇散文时，想留给自己的几句话。','再读一遍，同样的段落有了新的停顿。'] },
]
const platforms=directory.map(([id,name,icon])=>({id,name,icon}))
const names = { library:'我的文章', content:'内容确认', targets:'目标设置', task:'任务详情', history:'历史记录' }
type Page = keyof typeof names
type Task = { id:string, article:string, targets:string[], time:string, pending?:string }
const initialTasks:Task[] = [
  {id:'sample-1',article:'walk',targets:['wechat','csdn'],time:'12 月 6 日 10:30',pending:'csdn'},
  {id:'sample-2',article:'light',targets:['juejin'],time:'12 月 5 日 16:42'},
]
function route(){
  const [key,id] = location.hash.slice(1).split('/')
  return {page:(Object.hasOwn(names,key)?key:'library') as Page,id}
}
function BrandIcon({id}:{id:string}) {
  const platform=platforms.find(p=>p.id===id)!
  return <img className="brand-icon" src={'/assets/platforms/'+platform.icon} alt={platform.name}/>
}
function App(){
  const [view,setView]=useState(route)
  const [tasks,setTasks]=useState(initialTasks)
  const [targets,setTargets]=useState(['wechat','csdn'])
  const [query,setQuery]=useState('')
  const [category,setCategory]=useState('生活')
  useEffect(()=>{
    const change=()=>{setView(route());window.scrollTo(0,0)}
    window.addEventListener('hashchange',change)
    return ()=>window.removeEventListener('hashchange',change)
  },[])
  const {page,id}=view
  const task=tasks.find(t=>t.id===id)??tasks[0]
  const article=articles.find(a=>a.id===(page==='task'?task.article:id))??articles[0]
  const home=page==='history'||page==='task'?'history':'library'
  const back=page==='task'?'history':page==='targets'?'content/'+article.id:'library'
  function submit(){
    const next:Task={ id:crypto.randomUUID(),article:article.id,targets:[...targets],time:'刚刚' }
    setTasks(all=>[next,...all]);location.hash='task/'+next.id
  }
  return <div className="studio flow-view">
    <header><div className="brand"><img src="/assets/linkgo-wordmark.svg" alt="LinkGo"/></div><img className="avatar" src="/assets/avatar.webp" alt="用户头像"/></header>
    <nav aria-label="页面导航">
      <a href="/" aria-label="创作工作台"><SquarePen/></a>
      <a href="#library" aria-label="我的文章" className={home==='library'?'current':''}><Layers/></a>
      <a href="#history" aria-label="历史记录" className={home==='history'?'current':''}><History/></a>
    </nav>
    <main>
      <div className="workspace-head">{page!==home && <a className="back-link" href={'#'+back} aria-label="返回上一级"><ArrowLeft/></a>}<h1>{names[page]}</h1></div>

      {page==='library' && <section className="sheet list-card">
        <div className="list-top"><h2>全部文章 <small>{articles.length}</small></h2><label className="search"><Search/><input type="search" placeholder="搜索标题" aria-label="搜索标题" value={query} onChange={e=>setQuery(e.target.value)}/></label></div>
        <div className="article-head"><span>文章</span><span>最近编辑</span><span/></div>
        {articles.filter(a=>a.title.includes(query.trim())).map(a=><a key={a.id} className="article-row" href={'#content/'+a.id}>
          <div className="article-name">{a.image?<img className="thumb" src="/assets/city-walk.webp" alt="街道拱廊"/>:<span className="thumb placeholder"><FileText/></span>}
          <div><strong>{a.title}</strong><p>{a.paragraphs[0]}</p></div></div>
          <time>{a.date}</time><ChevronRight/></a>)}
        {!articles.some(a=>a.title.includes(query.trim())) && <p className="empty">找不到匹配的文章</p>}
      </section>}

      {page==='content' && <section className="sheet reading">
        <article><h2>{article.title}</h2><div className="meta"><span>工作台草稿</span><span><Photo/>{article.image?'1':'0'} 张图片</span></div>
        <p>{article.paragraphs[0]}</p>{article.image && <img className="cover" src="/assets/city-walk.webp" alt="树影下的街边拱廊"/>}<p>{article.paragraphs[1]}</p></article>
        <footer><a href="#library">返回文章库</a><a className="action-btn" href={'#targets/'+article.id}>选择目标平台<ArrowRight/></a></footer>
      </section>}

      {page==='targets' && <section className="sheet workflow"><h2>{article.title}</h2><p className="subline">保存到所选平台的草稿箱</p>
        <div className="target-list">{platforms.map(p=><div className="target" key={p.id}>
          <label><input type="checkbox" checked={targets.includes(p.id)} onChange={e=>setTargets(e.target.checked?[...targets,p.id]:targets.filter(t=>t!==p.id))}/><BrandIcon id={p.id}/><strong>{p.name}</strong></label><span className="account-state">林舟 · 已登录</span>
          {p.id==='csdn' && targets.includes(p.id) && <div className="category">文章分类 <Choice label="文章分类" value={category} options={[['生活','生活'],['随笔','随笔']]} onChange={setCategory}/></div>}
        </div>)}</div><footer><span>已选择 {targets.length} 个平台</span><button className="action-btn" disabled={!targets.length} onClick={submit}>分发到草稿箱</button></footer>
      </section>}

      {page==='task' && <section className="sheet workflow"><h2>{article.title}</h2><div className="meta"><span><Clock3/>{task.time}</span><span>{task.targets.length-(task.pending?1:0)} / {task.targets.length} 个平台已保存</span></div>
        <div className="task-list">{task.targets.map(t=><div className="task-row" key={t}><BrandIcon id={t}/><div><strong>{platforms.find(p=>p.id===t)?.name}</strong><p>{task.pending===t?'平台会话已过期，请重新登录后重试。':article.image?'正文与 1 张图片已写入草稿箱':'正文已写入草稿箱'}</p></div>
          <span className={'state '+(t===task.pending?'waiting':'')}>{t===task.pending?<Clock3/>:<Check/>}{t===task.pending?'等待登录':'已保存草稿'}</span></div>)}</div>
        <footer><a href="#history"><ArrowLeft/>历史记录</a></footer>
      </section>}

      {page==='history' && <section className="sheet list-card"><div className="list-top"><h2>分发记录 <small>{tasks.length}</small></h2></div>
        <div className="history-head"><span>文章</span><span>目标平台</span><span>分发时间</span><span>结果</span><span/></div>
        {tasks.map(t=><a key={t.id} className="history-row" href={'#task/'+t.id}><strong>{articles.find(a=>a.id===t.article)?.title}</strong>
          <span className="icons">{t.targets.map(p=><BrandIcon id={p} key={p}/>)}</span><time>{t.time}</time><span className={t.pending?'waiting':'muted'}>{t.pending?'等待登录':'已保存草稿'}</span><ChevronRight/></a>)}
      </section>}
    </main>
  </div>
}
createRoot(document.getElementById('root')!).render(<App/>)
