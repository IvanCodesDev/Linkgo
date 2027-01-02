import {draftScript,withDraftTab,withUploadTab} from './draftTabs.js'
import {prepareToutiaoHtml} from './toutiaoHeadings.js'
import {articlePicturePlan,imageData} from './imageData.js'
import {checkedArticleUploads,imageDigest,uploadCache,verifyDraftAccount} from './uploadCache.js'
import {draftLink} from './draftLinks.mjs'

const editor='https://baijiahao.baidu.com/builder/rc/edit?type=news'
const login='请先登录百家号后继续分发'
const uncertain='百家号未确认保存，请先核对平台草稿箱'

async function openEditors(){
  const tabs=await chrome.tabs.query({url:'https://baijiahao.baidu.com/builder/rc/edit*'})
  const editors=new Map()
  for(const tab of tabs){
    if(!tab.url||tab.discarded||tab.frozen||tab.pendingUrl||Boolean(tab.incognito)!==Boolean(chrome.extension?.inIncognitoContext))continue
    try{
      const {id}=draftLink('baijiahao',tab.url)
      if(tab.active||!editors.has(id))editors.set(id,tab)
    }catch{/* A blank composer is never a recovery candidate. */}
  }
  return editors
}

// A click can reach the worker while Chrome still reports pendingUrl.
// Wait only for the exact editor the author requested, never create a tab.
async function waitForEditor(id){
  for(let i=0;i<=20;i++){
    const tab=(await openEditors()).get(id)
    if(tab)return tab
    if(i<20)await new Promise(resolve=>setTimeout(resolve,300))
  }
}

// This function also runs against an existing list tab. Navigation is
// allowed only in the temporary background tab owned by this lookup.
export function draftCards(title,visited=null){
  if(location.origin!=='https://baijiahao.baidu.com'||location.pathname==='/builder/rc/edit')return {}
  if(!document.body)return {loading:true}
  // Content management can mount its list in a separate document. Do not
  // descend into third-party frames or editors, even inside a dashboard.
  const roots=[document]
  for(const root of roots){
    for(const host of root.querySelectorAll('*')){
      if(host.shadowRoot)roots.push(host.shadowRoot)
      if(host.tagName!=='IFRAME'||!host.getClientRects().length)continue
      const doc=host.contentDocument
      if(doc?.body&&doc.location.origin===location.origin&&/^\/builder\//.test(doc.location.pathname)&&
          doc.location.pathname!=='/builder/rc/edit'&&!roots.includes(doc))roots.push(doc)
    }
  }
  const all=selector=>roots.flatMap(root=>[...root.querySelectorAll(selector)])
  const norm=s=>String(s||'').normalize('NFC').replace(/[\s\u200b\ufeff]+/g,'')
  const target=norm(title)
  const addresses=new Set()
  const local=(value,base)=>{
    if(!value)return
    try{
      const url=new URL(value,base)
      if(url.origin===location.origin&&!url.username&&!url.password&&
        (url.pathname.startsWith('/builder/')||url.pathname==='/preview/s'))return url
    }catch{/* Ignore malformed links. */}
  }
  const rowSelector='li,tr,article,[role=row],[class*="draft-item"],[class*="draft-card"],[class*="article-item"],[data-article-id],[data-draft-id]'
  const sameTitle=el=>[el.title,el.getAttribute('aria-label'),el.textContent].some(t=>norm(t)===target)
  const matchingRow=row=>row&&[...row.querySelectorAll('a,[title],h2,h3,h4,[class*="title" i],[data-testid*="title"]')].some(sameTitle)
  const draftAddress=id=>location.origin+'/builder/rc/edit?type=news&article_id='+id
  const statuses=row=>[...row.querySelectorAll('span,div,em,i,b,small,[class*="status" i]')]
    .filter(el=>!el.childElementCount&&el.getClientRects().length)
    .map(el=>norm(el.textContent)).filter(label=>/^(草稿|已发布|待发布|未通过|已撤回|已下线|审核中|审核未通过|已删除|定时发布)$/.test(label))
  const draftRow=row=>{
    if(!row)return draftView
    const labels=statuses(row)
    if(labels.some(label=>label!=='草稿'))return false
    return draftView||row.matches('[data-draft-id],[class*="draft-item"],[class*="draft-card"]')||labels.includes('草稿')
  }
  // In the "全部" list the title links to a preview, while 修改 is a
  // script-only action. Do not invoke 修改 or follow the preview URL.
  // Stop at the first status-bearing ancestor to avoid crossing rows.
  function previewRow(link){
    for(let row=link.parentElement;row&&row.tagName!=='BODY';row=row.parentElement){
      const labels=statuses(row)
      if(labels.length){
        if(labels.length!==1||labels[0]!=='草稿')return
        if(!sameTitle(link)&&!matchingRow(row))return
        const previews=[...row.querySelectorAll('a[href],[data-href]')].filter(a=>
          /\/preview\/s\?/.test(a.getAttribute('href')||a.getAttribute('data-href')||''))
        if(previews.some(a=>!sameTitle(link)&&a!==link&&sameTitle(a)))return
        return row
      }
      if(row.matches(rowSelector))break
    }
  }
  const links=[]
  const nav=[]
  const tabSelector='[role=tab],[role=menuitem],nav li,aside li,[class*="tabs-tab"],[class*="menu-item"],[class*="tab-item"],[class*="tabItem"],[class*="tabs"] li,[class*="tabs"] span,[class*="filter"] li,[class*="filter"] span,[role=radiogroup] [role=radio],[class*="filter"] [role=radio],[class*="filter"] label'
  const labelOf=el=>norm(el.getAttribute('aria-label')||el.textContent).replace(/[（(]?\d+\+?[篇条个]?[）)]?$/,'')
  const isDraft=el=>/^(草稿箱|草稿|我的草稿)$/.test(labelOf(el))
  const statusPeer=el=>[...el.parentElement?.children||[]].some(other=>
    other!==el&&/^(已发布|待发布|未通过|审核中|已下线|待审核|全部状态|已撤回)$/.test(labelOf(other)))
  let draftView=roots.some(root=>root.location&&/(?:\/|[?&#=])draft(?:s|list|box)?(?:[/?&#=]|$)/i.test(root.location.href))
  // Limit native selects to status filters, never a publishing form.
  for(const el of all('select')){
    if(el.closest('form,[role=dialog],article,tr,[hidden],[aria-hidden=true]')||el.disabled||!el.getClientRects().length)continue
    const options=[...el.options]
    const draft=options.find(isDraft)
    if(!draft||!options.some(option=>/^(已发布|审核中|已下线)$/.test(labelOf(option))))continue
    if(draft.selected)draftView=true
    else if(!draft.disabled&&!visited?.includes('draft'))nav.push({kind:'draft',el,draft})
  }
  let unresolved=false
  const controls='[role=button],[role=option],nav [role=link],aside [role=link],[role=tablist] > *,[class*="tab-" i] > *,[class*="filter" i] > *'
  for(const el of all('a[href],[data-href],button,'+tabSelector+','+controls+',li,span,div')){
    const href=el.getAttribute('href')||el.getAttribute('data-href')
    const url=local(href,el.ownerDocument.location.href)
    if(url?.pathname.endsWith('/preview/s')){
      if(el.getClientRects().length&&previewRow(el)){
        const ids=url.searchParams.getAll('id')
        if(ids.length===1&&/^[1-9]\d{0,24}$/.test(ids[0]))addresses.add(draftAddress(ids[0]))
        else unresolved=true
      }
      continue
    }
    if(url?.pathname==='/builder/rc/edit'){
      const row=el.closest(rowSelector)
      if(url.searchParams.has('article_id')&&(sameTitle(el)||matchingRow(row)))links.push({url,row})
      continue
    }
    if(el.childElementCount>4&&!el.hasAttribute('aria-label'))continue
    const kind=isDraft(el)?'draft':/^(内容管理|作品管理|文章管理|我的内容)$/.test(labelOf(el))?'manage':null
    if(!kind||el.closest('form,[contenteditable=true],article,tr,[role=dialog],[hidden],[aria-hidden=true],[data-article-id],[data-draft-id],[class*="article-item"],[class*="draft-item"]'))continue
    if(!el.getClientRects().length||el.matches('label')&&el.control?.type!=='radio')continue
    const control=el.matches(tabSelector+','+controls+',button,a[href],[data-href]')||
      el.closest('nav,aside,[role=navigation],[role=menu]')||statusPeer(el)
    if(!control)continue
    const active=el.matches('[aria-selected=true],[aria-checked=true],[aria-current=page],[class~="active"],[class$="-active"],[class~="selected"]')||el.control?.checked
    if(kind==='draft'&&active)draftView=true
    if(active||el.matches(':disabled,[aria-disabled=true]')||el.control?.disabled)continue
    if(visited?.includes(kind)||kind==='manage'&&draftView)continue
    if(url&&url.href!==location.href&&/^\/builder\/(?:rc\/|author\/)?(?:draft|content|article|manage|works)(?:[a-z_-]*)(?:\/(?:list|draft|manage|index))*\/?$/i.test(url.pathname)&&
      !/delete|remove|publish|submit|logout|callback|redirect/i.test(url.href)){
      nav.push({kind,url:url.href})
    }else if(!href&&!el.closest('a,button[type=submit],button[disabled],label:has(input:not([type=radio]))')&&!el.querySelector('a[href],button')&&
      !el.closest('[role=row],[aria-disabled=true]')){
      nav.push({kind,el})
    }
  }
  // Published articles can also have an edit link in the mixed content list.
  for(const {url,row} of links){
    if(draftRow(row))addresses.add(url.href)
  }
  // Some draft lists render the edit action as a button, without an href.
  // Never infer an article number from generic DOM ids or a title alone.
  for(const row of all('[data-draft-id],[data-article-id]')){
    const id=row.dataset.draftId||row.dataset.articleId
    if(!/^[1-9]\d{0,24}$/.test(id)||!draftRow(row))continue
    if(row.dataset.type&&row.dataset.type!=='news')continue
    if(sameTitle(row)||matchingRow(row))addresses.add(draftAddress(id))
  }
  const result={addresses:[...addresses],draftView}
  const content=roots.map(root=>root.querySelector('main,[role=main]')||root.body||root)
  if(!addresses.size)result.unresolved=unresolved||content.flatMap(el=>[...el.querySelectorAll(rowSelector)]).some(row=>
    row.getClientRects().length&&matchingRow(row)&&draftRow(row))
  if(draftView){
    result.hasRows=result.unresolved||content.some(el=>el.querySelector('[data-article-id],[data-draft-id],[class*="draft-item"],[class*="article-item"],[class*="draft-card"],a[href*="article_id="]'))
    result.empty=content.some(el=>/暂无草稿|没有草稿|还没有.*?草稿|暂无相关内容|暂无数据/.test(el.innerText||el.textContent||''))
  }
  if(!addresses.size&&all('button,a').some(el=>
    el.getClientRects().length&&/^(登录|立即登录|去登录|登录\/注册)$/.test(norm(el.textContent))))return {...result,login:true}
  const next=!draftView&&(nav.find(item=>item.kind==='draft')||nav.find(item=>item.kind==='manage'))
  if(!draftView&&!next&&!norm(document.body.innerText??document.body.textContent))result.loading=true
  if(next?.url)return {...result,list:next.url,kind:next.kind}
  if(visited&&next?.el&&!addresses.size){
    if(next.draft){
      next.el.selectedIndex=next.draft.index
      next.el.dispatchEvent(new Event('input',{bubbles:true}))
      next.el.dispatchEvent(new Event('change',{bubbles:true}))
    }else next.el.click()
    return {...result,clicked:next.kind}
  }
  return result
}

async function recentDrafts(title){
  const home='https://baijiahao.baidu.com/'
  const ids=new Set()
  let unresolved=false
  const collect=found=>{
    unresolved||=!!found?.unresolved
    for(const address of found?.addresses||[]){
      try{ids.add(draftLink('baijiahao',address).id)}catch{/* Ignore non-news links. */}
    }
  }
  const inspect=async(tab,visited)=>{
    const [frame]=await draftScript({target:{tabId:tab.id},func:draftCards,args:[title,visited]},6000,'百家号草稿列表未响应')
    return frame?.result
  }
  const tabs=await chrome.tabs.query({url:home+'builder/*'})
  let listLink
  for(const tab of tabs){
    if(!tab.url?.startsWith(home+'builder/')||tab.pendingUrl||tab.discarded||tab.frozen||
      tab.url.startsWith(home+'builder/rc/edit')||tab.url.includes('/preview/')||
      Boolean(tab.incognito)!==Boolean(chrome.extension?.inIncognitoContext))continue
    const found=await inspect(tab,null).catch(()=>null)
    collect(found)
    if(found?.kind==='draft'&&found.list?.startsWith(home+'builder/'))listLink=found.list
  }
  if(ids.size)return {ids}
  const visited=[]
  let draftView=false,listed=false,inspected=false
  const scan=url=>withDraftTab(url,async tab=>{
    for(let i=0;i<25;i++){
      await new Promise(resolve=>setTimeout(resolve,400))
      const page=await chrome.tabs.get(tab.id)
      if(page.pendingUrl||!page.url||page.url==='about:blank')continue
      if(/\/login\b|^https:\/\/passport\.baidu\.com\//.test(page.url))throw Error(login)
      if(!page.url.startsWith(home)||page.active)return
      const found=await inspect(tab,visited).catch(error=>{
        if(error.pageTimeout)throw error
        return null
      })
      if(!found||found.loading)continue
      inspected=true
      if(found.login){
        if(i<3)continue
        throw Error(login)
      }
      collect(found)
      if(ids.size)return
      draftView||=!!found.draftView
      listed||=!!(found.draftView&&(found.hasRows||found.empty))
      const kind=found.clicked||found.kind
      if(!kind||visited.includes(kind)||!['manage','draft'].includes(kind))continue
      visited.push(kind)
      if(found.list?.startsWith(home+'builder/'))return found.list
    }
  })
  // Home often exposes only the creator sidebar. Start with content
  // management so a collapsed menu cannot hide the draft tab.
  const management=home+'builder/rc/content'
  let next=listLink||management
  const seen=new Set()
  while(next&&!seen.has(next)&&seen.size<3){
    seen.add(next)
    next=await scan(next)
    if(ids.size||listed)break
    if((!next||seen.has(next))&&!draftView)next=[management,home].find(url=>!seen.has(url))
  }
  if(!ids.size&&!inspected&&!unresolved)throw Error('无法读取内容管理页')
  return {ids,draftView,listed,unresolved,switched:visited.includes('draft')}
}

// Execute in the creator page so the editor's request token stays on-site.
export async function baijiahaoPage(action, payload) {
  let saving=false
  try {
    if(location.origin!=='https://baijiahao.baidu.com'||location.pathname!=='/builder/rc/edit')throw new Error('百家号编辑器未就绪')
    if(action==='verify'){
      const hidden='[hidden],[aria-hidden=true],script,style'
      const visible=el=>!el.closest?.(hidden)&&(!el.checkVisibility||el.checkVisibility({visibilityProperty:true}))
      const params=new URLSearchParams(location.search)
      if(params.getAll('type').length!==1||params.get('type')!=='news'||!payload.id||
        params.getAll('article_id').length!==1||params.get('article_id')!==payload.id)throw new Error('百家号未打开指定稿件')
      const template=document.createElement('template')
      template.innerHTML=payload.html
      const norm=s=>String(s??'').normalize('NFC').replace(/[\s\u200b\ufeff]+/g,'')
      const blocks=[...template.content.childNodes].map(n=>norm(n.textContent)).filter(Boolean)
      const expectedText=blocks.join('')
      const documents=[document]
      for(const doc of documents){
        for(const frame of doc.querySelectorAll('iframe')){
          const child=frame.contentDocument
          if(child?.body&&visible(frame)&&!documents.includes(child))documents.push(child)
        }
        for(const host of doc.querySelectorAll('*')){
          if(host.shadowRoot&&visible(host)&&!documents.includes(host.shadowRoot))documents.push(host.shadowRoot)
        }
      }
      const titles=documents.flatMap(doc=>[...doc.querySelectorAll('[data-testid="news-title-input"],[data-testid="news-title-input"] :is(p,span,[role=textbox]),[contenteditable],input,textarea,[role=textbox],[data-placeholder*="标题"],[class*="title" i] :is(p,span)')])
      const title=titles.find(el=>visible(el)&&!el.matches?.('[type=hidden],[type=search],[role=searchbox],[placeholder*="搜索"]')&&
        [el.value,el.innerText,el.textContent].some(value=>norm(value)===norm(payload.title)))
      if(!title){
        const field=titles.find(el=>el.matches('[data-testid="news-title-input"],[placeholder*="标题"],[aria-label*="标题"]'))
        if(!field&&document.hidden)return {ready:false,loading:true,hiddenTitle:true,pending:'后台未加载标题栏，请在百家号打开原稿后再核对'}
        const hasTitle=field&&norm(field.value??field.textContent)
        return {ready:false,loading:!hasTitle,pending:field?(hasTitle?'编辑页的标题与原稿不符':'编辑页的标题栏为空'):'尚未找到这篇草稿的标题栏'}
      }
      const candidates=documents.flatMap(doc=>[...doc.querySelectorAll('.ProseMirror,[contenteditable=""],[contenteditable=true],[data-slate-editor=true],[data-lexical-editor=true],.edui-body-container')])
      for(const doc of documents.slice(1)){
        if(doc.body)candidates.push(doc.body)
      }
      const structure='h1,h2,h3,h4,h5,h6,pre,blockquote,ul,ol'
      const codeText=el=>el.textContent.replace(/\r\n?/g,'\n').replace(/\u00a0/g,' ').trimEnd()
      const expectedCodes=Array.from(template.content.querySelectorAll('pre'),codeText)
      const elements=root=>Array.from(root.querySelectorAll(structure),el=>el.tagName+norm(el.textContent))
      const original=elements(template.content)
      const expectedImages=template.content.querySelectorAll('img').length
      // During a no-ID lookup a same-title article with the same image
      // count is insufficient. Match the position of every illustration.
      function positions(root){
        const offsets=[]
        let length=0
        function walk(node){
          if(node.nodeType===3)length+=norm(node.textContent).length
          else if(node.tagName==='IMG')offsets.push(length)
          else for(const child of node.childNodes)walk(child)
        }
        walk(root)
        return offsets.join(',')
      }
      const checkPositions=payload.strict||payload.checkPhotos
      const expectedPositions=checkPositions?positions(template.content):''
      // Equal text offsets do not tell adjacent empty cells apart. Keep the
      // image offsets relative to their own cell, including in strict lookup.
      const grids=root=>JSON.stringify(Array.from(root.querySelectorAll('table'),table=>
        Array.from(table.rows,row=>Array.from(row.cells,cell=>
          [cell.colSpan,cell.rowSpan,norm(cell.textContent),positions(cell)]))))
      const expectedTables=template.content.querySelector?.('table')?grids(template.content):undefined
      let started=false,formatWarning='',best=-1,different=false
      let shared=-1,detail=''
      // Only compare article content. Keep the live editor intact, and use
      // its real downloads (never a clone's images) to verify loading.
      function articleBody(live){
        const widgets='.cm-editor'
        const controls='button,[role=button],[role=toolbar],[role=status],.ProseMirror-widget,.code-toolbar'
        if(!live.querySelector?.(controls+',p img,'+widgets+','+hidden))return live
        const copy=template.content.ownerDocument.importNode(live,true)
        // A native code block has a language picker and a CodeMirror 6
        // widget. A viewport can contain only part of a long program.
        const editors=live.querySelectorAll(widgets)
        for(const [i,widget] of copy.querySelectorAll(widgets).entries()){
          const field=editors[i].querySelector('.cm-content')
          const doc=field?.cmTile?.root?.view?.state?.doc??field?.cmView?.rootView?.view?.state?.doc??field?.cmView?.view?.state?.doc
          if(!doc&&widget.querySelector('.cm-gap'))return null
          const lines=widget.querySelectorAll('.cm-content .cm-line')
          if(!doc&&!lines.length)continue
          const pre=copy.ownerDocument.createElement('pre')
          pre.textContent=doc?.toString()??Array.from(lines,line=>line.textContent).join('\n')
          const block=widget.parentElement
          const native=block?.tagName==='DIV'&&block!==copy&&block.children.length===2&&block.lastElementChild===widget&&
            !block.firstElementChild.querySelector('img,p,pre,code,[contenteditable=true]')&&
            /^[\w.+#-]{1,32}$/.test(norm(block.firstElementChild.textContent))
          const container=native?block:widget
          container.replaceWith(pre)
        }
        for(const item of copy.querySelectorAll(hidden))item.remove()
        // Empty captions and the read-only image action are part of the
        // editor UI. Never discard authored captions or ordinary paragraphs.
        for(const img of copy.querySelectorAll('p img')){
          const row=img.closest('p')
          const caption=row.nextElementSibling
          if(caption?.matches('p[class*="image" i][class*="caption" i]')&&
             !caption.childElementCount&&/^.?点击输入图片描述.最多\d+个?字.?$/u.test(norm(caption.textContent)))caption.remove()
          for(const control of row.querySelectorAll('span[contenteditable=false]')){
            const label=norm(control.textContent)
            if(!control.querySelector('img')&&label.length===4&&(label==='设为封面'||label.includes('编辑')&&label.includes('图')))control.remove()
          }
        }
        for(const control of copy.querySelectorAll(controls)){
          if(!control.querySelector('table,pre,h1,h2,h3,h4,h5,h6,p,[contenteditable=true]')&&
            (control.matches('button,[role=button],[role=toolbar],[role=status]')||!control.querySelector('img')))control.remove()
        }
        return copy
      }
      for(const live of new Set(candidates)){
        if(!visible(live)||live===title||live.contains?.(title)||title.contains?.(live))continue
        const body=articleBody(live)
        if(!body)continue
        // The editor appends a joiner for the final caret. Never strip a
        // joiner within an emoji, authored text or a source code block.
        const raw=norm(body.textContent)
        const text=raw===expectedText+'\u200d'?expectedText:raw
        if(payload.strict&&(!blocks.length||text!==expectedText)){
          if(blocks.length&&text&&live.matches?.('[contenteditable=true],.ProseMirror,.edui-body-container')){
            let prefix=0,suffix=0
            const limit=Math.min(text.length,expectedText.length)
            while(prefix<limit&&text[prefix]===expectedText[prefix])prefix++
            while(prefix+suffix<limit&&text.at(-suffix-1)===expectedText.at(-suffix-1))suffix++
            if(prefix+suffix>shared){
              shared=prefix+suffix
              different=text.length>=expectedText.length
              // Describe the first differing block without copying any article text into the receipt.
              let offset=0
              const index=blocks.findIndex(block=>(offset+=block.length)>prefix)
              detail=index>=0?'第 '+(index+1)+' 段起正文与原稿不符':'文末有额外内容'
            }
          }
          continue
        }
        if(blocks.length && !text.includes(blocks[0]))continue
        started=true
        let offset=0
        if(!blocks.every(block=>{const pos=text.indexOf(block,offset);offset=pos+block.length;return pos>=0}))continue
        const saved=elements(body)
        const codes=Array.from(body.querySelectorAll('pre'),codeText)
        if(codes.length!==expectedCodes.length){
          formatWarning='代码块数量不符（'+codes.length+' / '+expectedCodes.length+'）'
          continue
        }
        const changed=codes.flatMap((value,i)=>value===expectedCodes[i]?[]:[i+1])
        if(changed.length){
          formatWarning='第 '+changed.slice(0,5).join('、')+(changed.length>5?' 等':'')+' 个代码块的换行或缩进与原稿不符'
          continue
        }
        if(payload.strict&&original.length!==saved.length){
          formatWarning='正文结构数量不符（'+saved.length+' / '+original.length+'）'
          continue
        }
        if(checkPositions&&positions(body)!==expectedPositions){
          formatWarning='正文配图数量或位置不符（'+body.querySelectorAll('img').length+' / '+expectedImages+' 张）'
          continue
        }
        if(expectedTables){
          const cells=live.querySelectorAll('th,td,th [style],td [style]')
          if(grids(body)!==expectedTables||Array.from(cells).some(el=>!el.closest('button,[role=button],[role=toolbar],[role=status],'+hidden)&&
            (el.matches('td,th')||norm(el.textContent))&&
            (!visible(el)||el.style.display==='none'||el.style.visibility==='hidden'))){
            formatWarning='表格行列、单元格内容或图片位置与原稿不符'
            continue
          }
        }
        const mismatch=original.findIndex((block,i)=>block!==saved[i])
        if(mismatch!==-1){
          const name=block=>block?.match(/^(?:H[1-6]|PRE|BLOCKQUOTE|UL|OL)/)?.[0]||'普通段落'
          const before=name(original[mismatch]),after=name(saved[mismatch])
          formatWarning='第 '+(mismatch+1)+' 处格式与原稿层级不符（原稿 '+before+'，编辑器 '+after+'）'
          continue
        }
        // A lazy image in the user's tab may never load while it is in
        // the background. Identify a candidate here and validate the
        // actual downloads in the fresh tab before saving a receipt.
        if(payload.strict&&payload.existing&&!payload.checkOpenDraft)return {candidate:true}
        const images=[...live.querySelectorAll('img[src]')].filter(img=>{
          if(!payload.existing&&img.loading==='lazy')img.loading='eager'
          return visible(img)&&!img.closest?.('button,[role=button],[role=toolbar],[role=status]')&&
            /^https:\/\//i.test(img.currentSrc||img.src)&&img.complete&&img.naturalWidth>0
        })
        if(images.length===expectedImages)return payload.checkPhotos?
          {ready:true,photos:images.map(img=>new URL(img.currentSrc||img.src).pathname)}:{ready:true}
        if(images.length>expectedImages){formatWarning='正文配图数量不符（'+images.length+' / '+expectedImages+' 张）';continue}
        best=Math.max(best,images.length)
      }
      if(best>=0)return {ready:false,loading:true,pending:'正文图片已读到 '+best+'/'+expectedImages+' 张'}
      if(formatWarning)return {ready:false,formatMismatch:true,pending:formatWarning}
      if(detail)return {ready:false,different,pending:detail}
      const found=candidates.some(el=>el!==title&&norm(el.textContent))
      return {ready:false,loading:!started&&!found,pending:started?'草稿正文段落或顺序与原稿不符':found?'正文开头与原稿不符':'标题已匹配，正文编辑器尚未就绪'}
    }
    if(action!=='session'&&new URLSearchParams(location.search).has('article_id'))throw new Error('百家号当前页面已有稿件')
    async function request(path,options={}){
      const response=await fetch(path,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(45000),...options,
        redirect:options.method==='POST'?'error':'follow'})
      if(response.redirected&&saving)throw Error('百家号保存请求发生跳转')
      if(response.status===401||/\/login\b|passport\.baidu\.com/.test(response.url)){
        saving=false
        throw new Error('请先登录百家号后继续分发')
      }
      if(response.status===403)saving=false
      if(response.redirected)throw Error('百家号请求发生跳转，请检查创作中心状态')
      if(response.headers?.has?.('retry-after'))throw Error('百家号暂时限制请求，请稍后再试')
      if(response.headers?.has?.('content-range'))throw Error('百家号未返回完整结果')
      if(!response.ok||response.status===206)throw new Error('百家号请求失败（HTTP '+response.status+'）')
      const raw=(await response.text()).trim().replace(/^bjhdraft\(([\s\S]*)\);?$/,'$1')
      const result=JSON.parse(raw,(key,value,context)=>{
        if((key==='article_id'||key==='userid')&&typeof value==='number')
          return Number.isSafeInteger(value)?String(value):context?.source
        return value
      })
      const issued=saving&&result.ret?.article_id!=null
      if(/未登录|请先登录|登录失效/.test(result.errmsg||'')){
        if(issued)throw Error('百家号返回的草稿编号与登录状态冲突')
        saving=false
        throw new Error('请先登录百家号后继续分发')
      }
      // Keep saving set when a nested failure contradicts a plausible ID.
      // The caller can look up the original draft without submitting again.
      for(const item of [result,result.ret,result.data]){
        if(!item)continue
        const errors=item.errors
        if(item.error||errors&&(typeof errors!=='object'||Object.keys(errors).length)||
          [item.success,item.ok].some(value=>[false,'false',0,'0'].includes(value))||
          [item.error_code,item.err_no,item.errorCode,item===result?undefined:item.errno].some(value=>value!=null&&value!==0&&value!=='0'))
          throw Error('百家号返回的操作状态不一致')
      }
      if(result.errno!==undefined&&result.errno!==0&&result.errno!=='0'||result.errmsg!=='success'){
        if(issued)throw Error('百家号返回的草稿编号与保存状态冲突')
        saving=false
        throw new Error('百家号返回：'+String(result.errmsg||result.errno||'请求失败').slice(0,120))
      }
      return result
    }
    if(action==='session'){
      if(payload?.receiptId){
        const params=new URLSearchParams(location.search)
        if(params.getAll('type').length!==1||params.get('type')!=='news'||
          params.getAll('article_id').length!==1||params.get('article_id')!==payload.receiptId)
          throw Error('百家号未打开指定稿件')
      }
      if(payload?.title){
        const field=[...document.querySelectorAll('input[maxlength],textarea[maxlength]')].find(el=>{
          const label=[el.placeholder,el.getAttribute('aria-label'),el.dataset.testid].join(' ')
          return /标题|news-title-input/.test(label)&&!/副标题|搜索|查找|简介|摘要/.test(label)&&
            !el.disabled&&!el.readOnly&&!el.closest('[hidden],[aria-hidden=true],[inert]')&&el.getClientRects().length
        })
        if(field?.maxLength>0&&payload.title.length>field.maxLength)throw Error('百家号标题超过编辑器长度限制（'+field.maxLength+' 个字符）')
      }
      const info=await request('/builder/app/appinfo')
      const uid=info.data?.user?.userid
      if(typeof uid!=='string'||!/^[1-9]\d{0,24}$/.test(uid))throw new Error('百家号未确认创作者身份')
      if(!payload?.readOnly&&!window.__BJH__INIT__AUTH__)throw new Error('百家号已登录，但写作页没有提供草稿保存凭据')
      return {ready:true,account:String(info.data.user.userid)}
    }
    if(action==='slots'){
      const doc=document.createElement('template')
      doc.innerHTML=payload.html
      return {slots:Array.from(doc.content.querySelectorAll('img'),img=>img.getAttribute('src'))}
    }
    if(action==='upload'){
      const format=/^data:(image\/[\w.+-]+)(?:;[^;,]+)*;base64,/i.exec(payload.data)
      if(!format||payload.data.length===format[0].length)throw Error('百家号图片格式无效')
      const raw=atob(payload.data.slice(format[0].length)),bytes=new Uint8Array(raw.length)
      for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
      const blob=new Blob([bytes],{type:format[1]})
      const form=new FormData()
      form.append('media',blob,'article.'+blob.type.split('/')[1].split('+')[0])
      for(const [k,v] of Object.entries({type:'image',app_id:'1589639493090963',is_waterlog:'0',save_material:'1',no_compress:'0',article_type:'news'}))form.append(k,v)
      const uploaded=await request('/pcui/picture/uploadproxy',{method:'POST',body:form})
      if(typeof uploaded.ret?.https_url!=='string'||!/^https:\/\//.test(uploaded.ret.https_url))throw new Error('百家号未返回已上传图片的地址')
      return {url:uploaded.ret.https_url}
    }
    if(action!=='save'||!window.__BJH__INIT__AUTH__)throw new Error('百家号编辑器未就绪')
    const doc=document.createElement('template')
    doc.innerHTML=payload.html
    // A highlighter splits a program across spans, leaving some newlines
    // and indentation as whitespace-only nodes. Send a single text node
    // per program so the native editor can tokenize it without joining lines.
    for(const code of doc.content.querySelectorAll('pre > code')){
      if(code.querySelector('img'))continue
      for(const br of code.querySelectorAll('br'))br.replaceWith('\n')
      code.replaceChildren(code.textContent)
    }
    const urls=new Map(payload.assets)
    for(const img of doc.content.querySelectorAll('img')){
      const url=urls.get(img.getAttribute('src'))
      if(!url)throw new Error('百家号正文图片缺少上传回执')
      img.setAttribute('src',url)
    }
    const form=new URLSearchParams({title:payload.title,content:doc.innerHTML,type:'news',len:String(doc.innerHTML.length),isBeautify:'false'})
    saving=true
    const result=await request('/pcui/article/save?callback=bjhdraft',{method:'POST',body:form,headers:{token:window.__BJH__INIT__AUTH__}})
    const id=result.ret?.article_id
    if(typeof id!=='string'||!/^[1-9]\d{0,24}$/.test(id))throw new Error('未收到有效草稿编号')
    return {id}
  }catch(error){
    const detail=error instanceof SyntaxError||error instanceof TypeError?'百家号未返回有效响应':error.message
    return {error:(saving?'百家号未确认保存，请先核对平台草稿箱。':'')+detail}
  }
}

export async function baijiahaoDraft(message,report,checkpoint){
  const hint=message.candidateId
  if(hint!==undefined&&(typeof hint!=='string'||!/^[1-9]\d{0,24}$/.test(hint)||message.verifyOnly!==true||
    message.confirmedNoDraft||message.openOnly||message.requireDraftId||message.receiptId||message.repair)){
    throw Error('仅支持只读核对百家号草稿编号')
  }
  async function inEditor(url,work,existing){
    const visit=async tab=>{
      let writerReached=false
      for(let i=0;i<100;i++){
        const page=await chrome.tabs.get(tab.id)
        if(page.pendingUrl){await new Promise(resolve=>setTimeout(resolve,300));continue}
        if(page.url && /\/login\b|^https:\/\/passport\.baidu\.com\//.test(page.url))throw new Error(login)
        if(page.status==='complete' && page.url?.startsWith('https://baijiahao.baidu.com/') && !page.url.startsWith(editor.split('?')[0])){
          const [gate]=await draftScript({target:{tabId:tab.id},func:()=>
            [...document.querySelectorAll('a,button')].some(el=>el.getClientRects().length && /^(登录|立即登录|去登录)$/.test(el.textContent.trim()))
          },5000,'百家号写作页未响应')
          throw new Error(gate?.result?login:'百家号没有进入图文编辑器，请确认创作权限')
        }
        if(page.url && new URL(page.url).origin===new URL(editor).origin && new URL(page.url).pathname==='/builder/rc/edit'){
          writerReached=true
          // Third-party resources can keep the tab loading after the writer
          // itself is interactive. Wait on its document, not the load event.
          if(page.status!=='complete'){
            const probe=await draftScript({target:{tabId:tab.id},func:()=>location.pathname==='/builder/rc/edit' && document.readyState!=='loading'},
              5000,'百家号写作页未响应').catch(error=>{if(error.pageTimeout)throw error;return []})
            if(!probe[0]?.result){await new Promise(resolve=>setTimeout(resolve,300));continue}
          }
          const run=async(action,payload={})=>{
            if(action==='layout'){
              const [frame]=await draftScript({target:{tabId:tab.id},func:prepareToutiaoHtml,args:[payload.html,'baijiahao']},
                15000,'百家号正文转换未响应')
              if(!frame?.result)throw new Error('无法准备百家号正文')
              return frame.result
            }
            const [frame]=await draftScript({target:{tabId:tab.id},world:'MAIN',func:baijiahaoPage,args:[action,payload]},
              action==='verify'||action==='slots'?15000:60000,action==='save'?uncertain:'百家号编辑器未响应')
            if(!frame?.result||frame.result.error)throw new Error(frame?.result?.error||(action==='save'?uncertain:'百家号编辑器未响应'))
            return frame.result
          }
          const actual=new URL(page.url)
          if(actual.username||actual.password||actual.searchParams.getAll('article_id').length>1||
            actual.searchParams.get('article_id')!==new URL(url).searchParams.get('article_id'))throw new Error('百家号未打开指定稿件')
          return run
        }
        await new Promise(resolve=>setTimeout(resolve,300))
      }
      if(writerReached)throw Object.assign(Error('百家号写作页已打开，但正文文档加载超时'),{loading:true})
      throw Error('百家号未进入图文写作页，请检查是否已完成账号登录和入驻')
    }
    // Never close, navigate or write to the user's own editor.
    if(existing)return work(await visit(existing))
    return withUploadTab(url,async(tab,transfers)=>work(await visit(tab),transfers,visit))
  }
  const title=message.title.trim()
  let html=message.html
  // Older studios may prepend this exact generated paragraph for platforms
  // without a native cover. Keep author-inserted images, even with the same src.
  if(message.cover&&message.coverFirst===false){
    const prefix='<p><img alt="文章封面" src="'+message.cover+'"></p>'
    if(html.startsWith(prefix))html=html.slice(prefix.length)
  }
  const numbered=message.verifyOnly&&message.receiptId?message.numbered:/<h[1-6]\b/i.test(html)
  if(!title)throw new Error('请填写百家号文章标题')
  const address=id=>editor+'&article_id='+id
  const receiptFor=id=>({url:address(id),...(numbered?{numbered:true}:{})})
  const original=html
  let mediaDigest=message.mediaDigest
  const proof=paths=>imageDigest(JSON.stringify(paths))
  async function readBack(id,existing,strict=false,compare=false){
    // Some hidden editors never mount their title. Only restart a read
    // that has never seen the field. Preserve a slow upload or mismatch.
    const canReopen=(!existing||!strict)&&!compare&&!message.openOnly&&!message.waitForCandidate
    try{return await inspectEditor(id,existing,strict,compare,canReopen)}
    catch(error){
      if(!canReopen||!error.hiddenTitle&&!error.pageTimeout)throw error
      report(97,'重新读取百家号原草稿')
      return inspectEditor(id,undefined,strict,false,false)
    }
  }
  async function inspectEditor(id,existing,strict,compare,canReopen){
    return inEditor(address(id),async run=>{
      const account=()=>verifyDraftAccount('baijiahao',message.taskId,async()=>{
        const session=async()=>(await run('session',{readOnly:true,receiptId:id})).account
        try{return await session()}
        catch(error){
          // Only retry a transient failure of the read-only identity GET.
          // A save timeout still follows the draft lookup path.
          if(!/^百家号请求失败（HTTP (502|503|504)）$/.test(error.message))throw error
          await new Promise(resolve=>setTimeout(resolve,800))
          return session()
        }
      })
      await account()
      const expected=numbered&&(message.verifyOnly||strict)?await run('layout',{html:original}):html
      let pending='未读取到草稿内容'
      const checkOpenDraft=!!existing&&strict&&hint===id
      const limit=strict&&existing&&!checkOpenDraft?1:compare?30:85
      let different=0,loading=false,stable=0,formatMismatch=false
      for(let i=0;i<limit;i++){
        const result=await run('verify',{id,title,html:expected,strict,existing:!!existing,checkOpenDraft,checkPhotos:!!mediaDigest})
        if(result.ready&&mediaDigest&&(!Array.isArray(result.photos)||await proof(result.photos)!==mediaDigest)){
          if(compare)return false
          throw Object.assign(Error('正文图片或图片顺序与原稿不符'),{formatMismatch:true})
        }
        if(result.ready){
          await account()
          return true
        }
        if(strict&&existing&&!checkOpenDraft&&result.candidate)return true
        if(!result.hiddenTitle)canReopen=false
        if(canReopen&&i>=29)throw Object.assign(Error(result.pending),{hiddenTitle:true})
        different=result.different?different+1:0
        if(compare&&different>=5)return false
        stable=(result.different||result.formatMismatch)&&result.pending===pending?stable+1:0
        pending=result.pending||pending
        loading=result.loading===true
        formatMismatch=result.formatMismatch===true
        if(stable>=12)break
        if(i+1<limit)await new Promise(resolve=>setTimeout(resolve,400))
      }
      throw Object.assign(Error(pending),{loading,formatMismatch})
    },existing)
  }
  async function locateDraft(reason,beforeRetry=false){
    report(93,'只读核对百家号草稿箱')
    const cause=reason?.match(/HTTP \d{3}/)?.[0]
    const prefix='百家号未确认保存'+(cause?'（'+cause+'）':'')+'。'
    let ids=new Set()
    if(hint)ids.add(hint)
    let opened
    if(hint&&message.waitForCandidate){
      const tab=await waitForEditor(hint)
      if(!tab)throw Error(prefix+'尚未打开指定草稿，请在编辑页加载后核对原稿')
      opened=new Map([[hint,tab]])
    }else opened=await openEditors().catch(()=>new Map())
    for(const [id,tab] of opened){
      if(hint)break
      try{await readBack(id,tab,true);ids.add(id)}
      catch(error){if(error.message===login||error.message.includes('账号已切换'))throw error}
    }
    let listed=false,draftView=false,unresolved=false,switched=false
    if(!ids.size){
      try{({ids,listed,draftView,unresolved,switched}=await recentDrafts(title))}
      catch(error){
        if(error.message===login)throw error
        throw Error(prefix+'暂时无法读取草稿箱，请稍后核对')
      }
    }
    // A delayed save may have appeared since the user last checked.
    // Only an explicit retry without a matching entry may reach write().
    if(!ids.size){
      if(unresolved)throw Error(prefix+'找到同名草稿，但未读到编号。请打开该稿后再核对')
      if(beforeRetry)return
      const hint=listed?'当前草稿列表未找到同名稿件。':draftView||switched?'尚未读到草稿列表。':'未找到草稿筛选入口。'
      throw Error(prefix+hint+'可打开原草稿后再核对')
    }
    const ambiguous=prefix+'存在多篇同名草稿，请核对草稿箱'
    if(ids.size>3)throw Error(ambiguous)
    // Automatic discovery needs a fresh read. For an explicitly supplied
    // draft, its existing editor may be the only fully rendered copy.
    report(96,'核对百家号原稿和配图')
    let id
    for(const candidate of ids){
      let matches
      try{matches=await readBack(candidate,hint?opened.get(candidate):undefined,true,ids.size>1)}
      catch(error){
        if(error.message===login||error.message.includes('账号已切换'))throw error
        if(hint)throw Error(prefix+'指定草稿未通过核对。'+error.message)
        if(ids.size>1)throw Error(ambiguous)
        const failure=Error(prefix+'同名草稿内容尚未匹配，请核对草稿箱')
        if(error.loading||error.formatMismatch){
          failure.candidateId=candidate
          failure.message=prefix+(error.formatMismatch?error.message:'已找到同名草稿，请打开并核对')
        }
        throw failure
      }
      if(!matches)continue
      if(id)throw Error(ambiguous)
      id=candidate
    }
    if(!id)throw Error(prefix+'同名草稿正文均不匹配，请核对草稿箱')
    const receipt=receiptFor(id)
    await checkpoint?.(id,receipt)
    return receipt
  }
  if(message.verifyOnly&&!message.receiptId&&!message.requireDraftId&&!message.openOnly)return locateDraft()
  if(message.checkBeforeRetry&&message.confirmedNoDraft&&!message.verifyOnly&&!message.receiptId){
    try{
      const existing=await locateDraft(undefined,true)
      if(existing)return existing
    }catch(error){throw Object.assign(error,{needsCheck:true})}
  }
  // Older studios can retain a separate cover file after removing the generated paragraph.
  const legacyCover=message.images?.some(img=>img?.marker===message.cover)?message.cover:undefined
  const pictureOrder=message.verifyOnly?undefined:articlePicturePlan('百家号',{html,images:message.images??[],cover:legacyCover}).order
  async function write(run,transfers,visit){
    report(34,'检查百家号登录状态')
    const {account}=await run('session',{title})
    if(numbered)html=await run('layout',{html})
    // Only upload assets referenced by the body, including on older workbench clients.
    const slots=message.images?.length&&/<img\b/i.test(html)?(await run('slots',{html})).slots:[]
    if(!Array.isArray(slots)||slots.length!==pictureOrder.length||slots.some((key,i)=>pictureOrder[i]!==key))
      throw Error('百家号正文转换后图片数量或顺序已变化，已停止写入')
    const used=new Set(slots)
    const assets=[],images=(message.images||[]).filter(img=>used.has(img.marker))
    const cache=await uploadCache('baijiahao',message.taskId,account,false,{deferWrites:true})
    const upload=checkedArticleUploads(cache,'百家号',images.length,(_,url)=>url.pathname)
    async function confirmBatch(){
      if(account&&(await run('session',{title})).account!==account)throw new Error('百家号账号已切换，请确认后重试')
      await cache.flush()
    }
    const transfer=transfers(account,images.length,report,async next=>{
      run=await visit(next)
      await confirmBatch()
      return account
    })
    for(const [i,img] of images.entries()){
      report(40+Math.floor(45*i/images.length),'上传第 '+(i+1)+'/'+images.length+' 张图片')
      const label='百家号第 '+(i+1)+'/'+images.length+' 张'+(img.formula?'公式图':'图片')
      try{
        const data=await imageData(img.source,img.formula?{minSide:160,formulaWidth:1000,maxSide:3000}:{portable:true})
        const uploaded=await upload(data,i+1,async()=>{
          try{return await transfer(i,()=>run('upload',{data}))}
          catch(error){
            if(!/图片宽高|图片尺寸/.test(error.message))throw error
            report(40+Math.floor(45*i/images.length),'调整'+label+'尺寸')
            const adjusted=await imageData(data,{minSide:320,maxSide:2400,formulaWidth:img.formula?1000:0,maxBytes:5*1024*1024})
            if(adjusted===data)throw error
            return transfer(i,()=>run('upload',{data:adjusted}))
          }
        })
        assets.push([img.marker,uploaded.url])
      }catch(error){
        if(error.stopReads||error.pageTimeout||/登录|未响应|限制请求/.test(error.message))throw error
        await confirmBatch()
        if(error.message.startsWith('百家号第 '))throw error
        throw new Error(label+'上传失败。'+error.message)
      }
    }
    await confirmBatch()
    const urls=new Map(assets)
    if(slots.some(marker=>!urls.has(marker)))throw Error('百家号正文图片缺少上传回执')
    mediaDigest=slots.length?await proof(slots.map(marker=>new URL(urls.get(marker)).pathname)):undefined
    upload.assertFresh()
    await checkpoint?.beforeSave?.(mediaDigest)
    report(90,'保存百家号草稿')
    let saved
    try{saved=await run('save',{title,html,assets})}
    catch(error){if(!/百家号/.test(error.message))throw new Error(uncertain);throw error}
    if(!/^[1-9]\d{0,24}$/.test(saved.id))throw Error(uncertain)
    await checkpoint?.(saved.id,{...receiptFor(saved.id),verificationWarning:'尚未完成内容核对'})
    await cache.clear().catch(()=>{})
    return saved.id
  }
  let id=message.receiptId
  if(!message.verifyOnly)try{
    id=await inEditor(editor,write)
  }catch(error){
    if(error.message.startsWith(uncertain)){
      if(error.message.includes('暂时限制请求'))throw Object.assign(error,{needsCheck:true})
      try{return await locateDraft(error.message)}
      catch(lookupError){throw Object.assign(lookupError,{needsCheck:true})}
    }
    throw error
  }
  if(!/^[1-9]\d{0,24}$/.test(id))throw new Error('缺少有效的百家号草稿编号')
  const receipt=receiptFor(id)
  try{
    report(96,'核对百家号草稿内容')
    let existing
    if(message.verifyOnly){
      existing=message.openOnly?await waitForEditor(id):(await openEditors()).get(id)
      if(message.openOnly && !existing)throw new Error('未找到已打开的草稿编辑页')
    }
    await readBack(id,existing)
  }catch(error){return {...receipt,verificationWarning:error.message||'尚未完成内容核对'}}
  return receipt
}
