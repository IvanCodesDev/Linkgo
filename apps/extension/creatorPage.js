// Serialized by chrome.scripting. Keep each step scoped to the native
// article form. No keyboard shortcuts, global clipboard writes or publish actions.
export async function creatorPage(platform,mode,data){
  try{
    const x=platform==='x',name=x?'X':'抖音'
    const origin=x?'https://x.com':'https://creator.douyin.com'
    const list=x?'/compose/articles':'/creator-micro/content/upload'
    const editorPath=()=>x?/^\/compose\/articles\/edit\/[1-9]\d*$/.test(location.pathname):location.pathname==='/creator-micro/content/post/article'
    const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
    const visible=el=>el&&el.isConnected&&el.getClientRects().length&&!el.closest('[hidden],[aria-hidden=true],[inert]')&&
      getComputedStyle(el).visibility!=='hidden'
    const all=(root,q)=>[...root.querySelectorAll(q)]
    const label=el=>(el.getAttribute('aria-label')||el.innerText||el.textContent||'').trim()
    const button=(re,scope=document)=>all(scope,'button,[role=button]').find(el=>visible(el)&&!el.disabled&&el.getAttribute('aria-disabled')!=='true'&&re.test(label(el)))
    const fail=message=>{throw new Error(message)}
    const login='请登录'+(x?' X ':'抖音创作者中心')+'后继续分发'
    const denied='当前 X 账号未开通 Articles 长文权限'
    const accountUI=el=>visible(el)&&!el.closest('article,[role=article],[contenteditable],[data-testid=tweet],[role=listitem]')
    // Only the site's own profile control can identify the writer. Names
    // in feed cards, a draft, hidden navigation copies and account lists
    // must never be interpreted as the active profile.
    function profile(){
      const selector=x?'a[data-testid="AppTabBar_Profile_Link"][href]':
        ':is(header,[role=banner],nav,[role=navigation]) a[href*="/user/"]'
      const ids=new Set()
      for(const a of all(document,selector)){
        if(!accountUI(a)||a.closest('[role=dialog],[role=menu],.semi-modal,li')||a.protocol!=='https:'||a.username||a.password)continue
        let hidden=false
        for(let el=a;el;el=el.parentElement){
          const style=getComputedStyle(el)
          if(style.opacity==='0'||style.display==='none'||style.visibility==='hidden'){hidden=true;break}
        }
        if(hidden)continue
        if(x&&a.origin===origin){
          const handle=a.pathname.match(/^\/(\w{1,15})\/?$/)?.[1].toLowerCase()
          if(handle&&!/^(home|login|settings|notifications|i|compose|messages|explore|search)$/.test(handle))ids.add(handle)
        }else if(!x&&a.origin==='https://www.douyin.com'&&
          (/^(个人主页|我的主页|查看主页|头像)$/.test(label(a))||a.querySelector('img[alt*="头像"]'))){
          const id=a.pathname.match(/^\/user\/([a-zA-Z0-9_-]{5,128})\/?$/)?.[1]
          if(id&&!/^(undefined|false|guest|0+)$/i.test(id))ids.add(id)
        }
      }
      if(ids.size>1)fail(name+' 检测到多个账号，请确认原账号后重试')
      return ids.values().next().value
    }
    const switched=name+' 账号已切换，请切回原账号后重试'
    const missing=name+' 暂时无法核对原账号，请在原账号下打开长文编辑器'
    let observed,locked
    let entering=mode==='new'||mode==='locate'
    let guestSince
    function guard(){
      if(location.origin!==origin)fail('编辑页站点已改变')
      const dialog=all(document,'[role=dialog],.semi-modal').filter(accountUI).map(label).join('\n')
      const notices=dialog+'\n'+all(document,'[role=alert]').filter(accountUI).map(label).join('\n')
      if(/安全验证|人机验证|确认您是真人|verify (?:that )?you(?: are|'re) (?:a )?human|captcha/i.test(notices)||
        all(document,'iframe[src*="/captcha"],.verify-captcha-container,#challenge-running').some(accountUI))fail(name+' 需要安全验证，请先在平台完成验证')
      if(/\/(?:login|signin|passport)(\/|$)/.test(location.pathname)||
        /(?:登录|会话)(?:状态|信息)?已?(?:过期|失效)|请重新登录|session (?:has )?expired|please (?:log|sign) in again/i.test(notices))fail(login)
      if(x&&(/premium|订阅|subscribe/i.test(dialog)&&/article|文章|upgrade|升级|premium/i.test(dialog)||location.pathname.startsWith('/i/premium')))fail(denied)
      const guest=all(document,'input[autocomplete=current-password],[data-testid=loginButton]').some(accountUI)||
        all(document,'button,[role=button],a[href*="/login"]').some(el=>accountUI(el)&&(x?
          /^(?:sign in|log in|登录)$/i:/^登录后使用丰富的作品体裁|^登录并使用AI/).test(label(el)))
      if(guest){
        // A list may briefly paint the guest shell even for an active
        // account. Never wait through a logout once an action was taken.
        guestSince??=Date.now()
        if(entering&&location.pathname===list&&Date.now()-guestSince<3000)return false
        fail(login)
      }
      guestSince=undefined
      const current=profile()
      if(current&&observed&&current!==observed)fail(switched)
      if(current)observed=current
      if(locked&&!current&&editorPath())fail(missing)
      // Douyin shows a non-blocking "继续编辑" banner next to "我要发文".
      // Only a blocking confirmation dialog prevents a separate new article.
      if(!x&&mode==='new'&&/上次未发布|继续编辑上次|上次编辑的内容|放弃草稿/.test(dialog))fail('抖音已有未完成的编辑，已保留原稿')
      return true
    }
    async function until(fn,timeout=55000,finalRead=false){
      const end=Date.now()+timeout
      do{
        if(!guard()){await pause(250);continue}
        const v=await fn()
        if(v)return v
        await pause(250)
      }while(Date.now()<end)
      // A background timer may resume after its deadline. Only opt in
      // for observations, never for actions such as crop or paste.
      if(finalRead){guard();return fn(true)}
    }
    if(!['x','douyin'].includes(platform))fail('不支持此编辑器')
    while(!guard())await pause(250)
    if(mode==='new'||mode==='locate'){
      if(location.pathname!==list)fail(name+' 未进入文章管理页')
      if(mode==='new'){
        const articleAction=()=>{
          if(location.pathname!==list)return
          const main=document.querySelector('main,[role=main]')
          if(!main)return
          // Global Create usually opens the short post composer. Only target
          // article controls in the Articles list and prefer an explicit label.
          const actions=all(main,'button,[role=button],a[href],[data-testid=empty_state_button_text]')
            .filter(el=>visible(el)&&!el.disabled&&el.getAttribute('aria-disabled')!=='true'&&
              !el.closest('nav,[role=navigation],aside,[role=dialog],article,[role=article],[role=listitem],a[href*="/compose/articles/edit/"]'))
          const valid=actions.filter(el=>{
            const a=el.closest('a[href]')
            if(!a)return true
            const target=new URL(a.href)
            return target.origin===origin&&/^\/compose\/articles\/(?:new|create)\/?$/.test(target.pathname)
          })
          const exact=valid.find(el=>/^\+?\s*(?:new article|write (?:an )?article|create (?:an )?article|写文章|撰写文章|创建文章|新建文章)$/i.test(label(el)))
          if(exact)return exact
          const generic=valid.filter(el=>/^(create|write|撰写|创建|新建)$/i.test(label(el)))
          // X can show Write twice: next to Show Drafts and in the empty
          // preview pane. Only resolve that pair in the Articles workspace.
          if(generic.length===2&&generic.every(el=>/^(write|撰写)$/i.test(label(el)))&&
            valid.some(el=>/^(show drafts|显示草稿|查看草稿)$/i.test(label(el)))&&
            all(main,'h1,h2,[role=heading]').some(el=>visible(el)&&/^(articles|文章|长文)$/i.test(label(el)))){
            return generic[0]
          }
          return generic.find(el=>el.matches('[data-testid=empty_state_button_text]'))||
            (generic.length===1?generic[0]:undefined)
        }
        // The Articles shell can render Write before it attaches its handler.
        // Resolve the control again after hydration, never click it twice.
        let firstSeen
        const create=await until(()=>{
          if(!x)return button(/^我要发文$/)
          const action=articleAction()
          if(!action){firstSeen=undefined;return}
          firstSeen??=Date.now()
          if(Date.now()-firstSeen>=2400&&document.readyState!=='loading')return action
        })
        if(!create){
          if(x&&/Premium|订阅/.test(document.querySelector('main')?.innerText||''))fail(denied)
          fail(name+' 未找到长文创建入口')
        }
        if(x&&create.closest('a[href]'))create.closest('a[href]').target='_self'
        entering=false
        create.click()
      }else{
        const find=()=>{
          if(!x&&/上次未发布的文章/.test(document.body.innerText)){
            const resume=all(document,'button,div,span').find(el=>visible(el)&&!el.childElementCount&&label(el)==='继续编辑')
            if(resume)return resume
          }
          const titles=all(document,'a,span,p,div,strong,h3,h4').filter(el=>visible(el)&&el.textContent.trim()===data.title)
          const rows=[...new Set(titles.map(el=>el.closest(x?'a[href*="/compose/articles/edit/"]':
            'a[href*="/post/article"],[data-draft-id],[class*="draft-item" i],[class*="draftItem" i],[class*="draft-card" i],[class*="draftCard" i]')).filter(Boolean))]
          if(rows.length>1)fail('同名长文不止一篇，请核对草稿箱')
          return rows[0]
        }
        let row=await until(find,22000)
        if(!row&&!x){
          const box=button(/^(?:本地)?草稿箱(?:[（(]\d+[）)])?$/)
          if(box){entering=false;box.click()}
          row=await until(find,7500)
        }
        if(!row)fail(name+' 未找到本次长文，请核对草稿箱')
        const action=button(/^(编辑|继续编辑|Edit)$/i,row)||row.querySelector('a[href*="/post/article"]')||row
        if(action.tagName==='A'){
          const dest=new URL(action.href)
          if(dest.origin!==origin||!(x?/^\/compose\/articles\/edit\/[1-9]\d+$/.test(dest.pathname):dest.pathname==='/creator-micro/content/post/article'))fail('草稿地址异常')
          action.target='_self'
        }
        entering=false
        action.click()
      }
      if(!await until(editorPath,30000)){
        const main=document.querySelector('main,[role=main]')?.innerText||''
        if(x&&/subscribe to (?:premium|write)|upgrade to (?:premium|write)|升级至? ?Premium|订阅.*(?:撰写|长文)/i.test(main))fail(denied)
        fail(name+(mode==='new'?' 未进入长文编辑器':' 未能打开指定长文，请核对草稿箱'))
      }
      if(!x&&mode==='new'&&new URL(location.href).searchParams.get('type')!=='new')fail('抖音未进入新文章，已保留原稿')
      return {ok:true,url:location.href}
    }
    const xTitle=':is(input,textarea):is([aria-label="Article Title" i],[name="Article Title" i],[placeholder="Add a title" i],[placeholder*="标题"],[aria-label*="标题"],[placeholder*="標題"],[aria-label*="標題"],[placeholder="タイトルを追加"],[placeholder="제목 추가"],[data-testid="articleTitle" i]),[data-testid="articleTitle" i] :is(input,textarea)'
    const xBody='[contenteditable]:not([contenteditable=false]):is([aria-label="Article body" i],[aria-label="文章正文"],[aria-label="文章內文"],[aria-placeholder="Start writing" i],[data-testid=articleBody],[data-testid=articleEditor],.public-DraftEditor-content,.DraftEditor-root *,[data-testid=articleEditor] *,[data-testid=articleBody] *,main .ProseMirror,[role=main] .ProseMirror)'
    let formIssue='未进入对应的编辑地址'
    const form=await until(()=>{
      if(!editorPath())return
      const input=all(document,x?xTitle:
        'input[placeholder*="标题"],textarea[placeholder*="标题"]').find(el=>visible(el)&&
          !el.closest('[hidden],[aria-hidden=true],[inert],[aria-disabled=true],[data-testid^=tweetTextarea]')&&!el.disabled&&!el.readOnly&&
          !/副标题|搜索|查找|副標題|搜尋|subtitle|search/i.test([el.placeholder,el.getAttribute('aria-label')].join(' ')))
      const editor=all(document,x?xBody:
        '.tiptap[contenteditable=true],.ProseMirror[contenteditable=true]').find(el=>visible(el)&&
          !el.closest('[hidden],[aria-hidden=true],[inert],.cm-editor,.CodeMirror,[data-testid^=tweetTextarea],[data-testid=articleTitle],[aria-disabled=true]')&&
          !el.contains(input||null)&&
          !/摘要|简介|副标题|搜索|summary|subtitle|description/i.test([el.getAttribute('aria-label'),el.dataset.placeholder].join(' ')))
      formIssue=input?'未找到正文输入框':editor?'未找到标题输入框':'未找到标题和正文输入框'
      return input&&editor&&{input,editor}
    })
    if(!form){
      if(x&&/subscribe to (?:premium|write)|upgrade to (?:premium|write)|升级至? ?Premium|订阅.*(?:撰写|长文)/i.test(document.querySelector('main,[role=main]')?.innerText||''))fail(denied)
      fail(name+' 长文编辑器未就绪，'+formIssue)
    }
    const {input,editor}=form
    const canonical=()=>location.origin+location.pathname+location.search
    const correctId=()=>{
      const current=new URL(location.href)
      if(!x){
        const params=current.searchParams
        if(params.getAll('type').length>1||data.url&&params.get('type')==='new')return false
        for(const keys of [['creation_id'],['draft_id','draftId','draftID'],['local_id','localId']]){
          const values=keys.flatMap(key=>params.getAll(key))
          if(values.length>1)return false
        }
      }
      if(!data.url)return true
      const prior=new URL(data.url)
      if(prior.origin!==origin||prior.pathname!==location.pathname)return false
      if(x)return true
      return ['creation_id','draft_id','draftId','local_id','localId','draftID'].every(k=>
        !prior.searchParams.has(k)||prior.searchParams.get(k)===current.searchParams.get(k))
    }
    if(!correctId())fail(name+' 草稿编号不符')
    const check=()=>{
      guard()
      if(!correctId()||!editorPath()||!input.isConnected||!editor.isConnected||input.value!==data.title)fail(name+' 编辑页或标题已改变，已停止操作')
    }
    const normalize=value=>value.replace(/[\s\u200b\ufeff]+/g,'')
    const imageSelector='img:not(.ProseMirror-separator):not([aria-hidden=true]):not([role=presentation]):not(button img):not([role=status] img)'
    const images=root=>all(root,imageSelector).filter(img=>!img.closest('[data-emoji]')&&!img.src.includes('/emoji/')&&
      (x||root!==editor||!img.closest('div[contenteditable=false]')||img.alt==='图片描述'||img.naturalWidth>=100))
    const loaded=img=>{
      const src=img.currentSrc||img.src
      if(!img.complete||!img.naturalWidth||!img.naturalHeight||!/^(https:\/\/|blob:|data:image\/)/.test(src))return false
      // A one-pixel lazy placeholder is not proof of the source image.
      return img.naturalWidth!==1||img.naturalHeight!==1||
        ![img.dataset.src,img.dataset.original].some(value=>value&&value!==src)
    }
    const controls='button,[role=button],[role=status],[aria-hidden=true],.ProseMirror-trailingBreak,[contenteditable=false]:has(img),[data-block=true]:has([aria-label="Remove media"])'
    const cleaned=node=>{
      const copy=node.cloneNode(true)
      for(const control of all(copy,controls))control.remove()
      return copy
    }
    const cleanText=node=>normalize(cleaned(node).textContent)
    function description(root){
      // A range ending before an image loses the :has(img) match on its
      // wrapper. Count the image but skip UI text using the complete tree.
      const slots=new Set(images(root)),hidden=new Set(all(root,controls)),offsets=[]
      const walker=document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT)
      let text='',ignored
      for(let node=walker.nextNode();node;node=walker.nextNode()){
        if(slots.has(node))offsets.push(text.length)
        if(ignored?.contains(node))continue
        ignored=hidden.has(node)?node:undefined
        if(node.nodeType===Node.TEXT_NODE)text+=normalize(node.data)
      }
      return {text,offsets}
    }
    const digest=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)))),b=>b.toString(16).padStart(2,'0')).join('')
    async function confirmProfile(){
      // Some full-screen composers never render a profile. Retain support
      // for these and older receipts, but never drop an existing binding.
      const current=data.owner?await until(profile,3500,true):profile()
      if(!current){
        if(data.owner)fail(missing)
        return
      }
      const owner=await digest([platform,current])
      if(data.owner&&owner!==data.owner||current!==profile()||observed&&current!==observed)fail(switched)
      locked=observed=current
      return owner
    }
    if(mode!=='plan'&&mode!=='resume')await confirmProfile()
    // Compare the converted document, independent of Draft.js / ProseMirror's
    // wrappers. Image offsets alone deliberately ignore whitespace, but code
    // indentation, line boundaries, headings and link targets must survive.
    function layout(root,emptyLines){
      const lines=[],links=[]
      let line='',level=0
      const flush=()=>{
        if(line.trim()||line.includes('\u00a0'))lines.push([level,line.replaceAll('\u00a0',' ').replaceAll('\t','    ')])
        line=''
      }
      function walk(node){
        if(node.nodeType===3){
          const parts=node.data.replace(/[\u200b\ufeff]/g,'').split(/\r\n?|\n/)
          for(const [i,part] of parts.entries()){
            if(i)flush()
            line+=part
          }
          return
        }
        if(node.nodeType!==1)return
        if(node.matches('br')){flush();return}
        const heading=node.tagName.match(/^H([1-6])$/)?.[1]||
          (node.getAttribute('role')==='heading'&&node.getAttribute('aria-level'))||
          (node.matches('.public-DraftStyleDefault-header-one')?1:node.matches('.public-DraftStyleDefault-header-two')?2:0)
        const block=heading||node.matches('div,p,li,pre,blockquote,[data-block=true]')
        if(block)flush()
        if(emptyLines&&node.matches('[data-block=true],p,.public-DraftStyleDefault-block')&&
          !node.parentElement?.closest('[data-block=true]')&&!normalize(node.textContent)&&
          !node.querySelector('img,figure,video,[contenteditable=false]')&&
          (node.querySelector('br')||node.textContent.length>0)){
          // A placeholder at an image boundary or at the end of the
          // editor is not a code spacer. Restore only expected blank rows.
          if(emptyLines===true||emptyLines[lines.length]?.[1]===' ')lines.push([0,' '])
          return
        }
        const parent=level
        if(heading)level=Number(heading)
        if(node.matches('a[href]')){
          let href=node.getAttribute('data-expanded-url')||node.getAttribute('href')
          try{href=new URL(href).href}catch{}
          links.push([lines.length,line.length,node.textContent,href])
        }
        for(const child of node.childNodes)walk(child)
        if(block)flush()
        level=parent
      }
      walk(cleaned(root))
      flush()
      return {lines,links}
    }
    // Receipts saved before 0.5.38 contain only the original text/offset hash.
    const signature=async(root,desc,legacy=false)=>{
      const body=await digest(desc)
      return legacy?body:'v2:'+body+':'+await digest(layout(root))
    }
    // X adds a stock search anchor to literal code such as "$x$". Only
    // accept that exact decoration if removing it restores the original
    // signature. Changed URLs, missing links and code whitespace still fail.
    async function matchesLayout(actual,expectedHash,source){
      if(await digest(actual)===expectedHash)return true
      if(!x&&source){
        // Douyin inserts spaces around marked runs on reload. Only allow
        // extra spaces at a source markup boundary, never inside code.
        if(await digest(layout(source))!==expectedHash||actual.links.length)return false
        const copy=source.cloneNode(true)
        const sep='\uE000'
        if(copy.textContent.includes(sep))return false
        for(const mark of all(copy,'strong,em,b,i,s,del,sub,sup,span,code')){
          if(mark.closest('pre')||mark.parentElement?.childNodes.length===1)continue
          mark.before(sep)
          mark.after(sep)
        }
        const want=layout(copy)
        if(want.links.length)return false
        // Keep empty paragraphs only where the source has an empty
        // code line. Other empty blocks are image slots or a trailing caret.
        const withEmpty=editor.cloneNode(true)
        for(const p of all(withEmpty,'p')){
          if(!normalize(p.textContent)&&!p.querySelector('img')&&!p.closest(controls))p.textContent='\u00a0'
        }
        const equal=(line,value)=>{
          const chunks=line.split(sep)
          let i=0
          for(const [j,chunk] of chunks.entries()){
            if(!chunk)continue
            while(j&&i&&value[i]===' '&&!value.startsWith(chunk,i))i++
            if(!value.startsWith(chunk,i))return false
            i+=chunk.length
          }
          return i===value.length
        }
        const rows=layout(withEmpty).lines
        let i=0
        for(const [h,s] of want.lines){
          if(s.trim())while(i<rows.length&&!rows[i][1].trim())i++
          if(rows[i]?.[0]!==h||!equal(s,rows[i][1]))return false
          i++
        }
        return rows.slice(i).every(([,s])=>!s.trim())
      }
      if(!x)return false
      // X reserves H1 for its article title. The editor may serialize both
      // body levels one rank lower. Only a whole-document match is valid.
      const variants=[actual]
      if(editor.querySelector('[data-block=true],.public-DraftStyleDefault-block,p br')){
        const withBlanks=layout(editor,source?layout(source).lines:true)
        if(withBlanks.lines.length>actual.lines.length)variants.push(withBlanks)
      }
      for(const item of variants){
        const links=item.links.filter(([, ,text,href])=>
          !/^\$[a-zA-Z]{1,10}$/.test(text)||href!=='https://x.com/search?q='+encodeURIComponent(text))
        const shifted=item.lines.every(([h])=>!h||h===2||h===3)&&item.lines.some(([h])=>h===3)
        for(const list of links.length<item.links.length?[item.links,links]:[item.links]){
          if(await digest({lines:item.lines,links:list})===expectedHash)return true
          if(shifted&&await digest({lines:item.lines.map(([h,s])=>[h?h-1:0,s]),links:list})===expectedHash)return true
        }
      }
      return false
    }
    const coverControl=()=>x?button(/^(add photos or video|add (?:a )?cover(?: image| photo)?|添加照片或视频|添加封面图片|添加封面)$/i):
      all(document,'div,span,button').find(el=>!el.children.length&&visible(el)&&label(el)==='点击上传封面图')
    let coverState=''
    const coverLoaded=()=>{
      if(!x){
        // The upload label stays put. Only the second control changes when
        // the native editor has accepted the cover and its thumbnail.
        // After cropping, some versions replace the upload label altogether.
        // Look for the accepted control and its thumbnail in the same row.
        const edits=all(document,'button,span,div,[role=button],[aria-label]').filter(el=>
          !editor.contains(el)&&!el.contains(editor)&&!el.closest('nav,[role=dialog],.semi-modal,[hidden],[aria-hidden=true]')&&
          (normalize(el.textContent)==='编辑封面'||el.getAttribute('aria-label')==='编辑封面')&&visible(el))
        coverState=edits.length?'未读到封面缩略图':'未读到编辑封面控件'
        for(const edit of edits){
          let row=edit
          for(let depth=0;row&&depth<6;depth++,row=row.parentElement){
            if(row.contains(editor)||row===document.body||row.matches('main,form,[role=main]'))break
            const usable=el=>visible(el)&&!el.closest('nav,[role=dialog],.semi-modal,[hidden],[aria-hidden=true]')
            const thumbs=all(row,'img').filter(usable)
            // The crop widget can keep the decoded original as a hidden
            // sibling of its visible edit action, painting the crop separately.
            // Never use a hidden image outside this specific thumbnail group.
            const originals=all(row,'img').filter(img=>!img.closest('nav,[role=dialog],.semi-modal,[hidden],aside'))
            if(depth<=2&&/^(?:点击上传封面图)?编辑封面$/.test(normalize(row.textContent))){
              for(const original of originals){
                if(original.loading==='lazy')original.loading='eager'
                if(original.complete&&original.naturalWidth>=100&&original.naturalHeight>=70&&
                  (original.currentSrc||original.getAttribute('src')))return true
              }
            }
            for(const img of thumbs)if(img.loading==='lazy')img.loading='eager'
            if(depth===0&&edit.scrollIntoView&&(edit.getBoundingClientRect().top>innerHeight||edit.getBoundingClientRect().bottom<0))edit.scrollIntoView({block:'nearest',behavior:'instant'})
            if(thumbs.length)coverState='封面图未就绪，宽度 '+thumbs.map(img=>img.naturalWidth).join('/')
            else if(all(row,'canvas').length)coverState='封面画布尚未确认'
            else if(originals.length)coverState='封面预览尚未就绪'
            else if(row.querySelector('svg image'))coverState='封面矢量预览未确认'
            if(thumbs.some(img=>loaded(img)&&img.naturalWidth>=100)||
              [row,...all(row,'div,span,figure,p,button,label,section')].some(el=>usable(el)&&/url\(["']?(?:blob:|https:\/\/|data:image\/)/.test(getComputedStyle(el).backgroundImage)))return true
          }
        }
        return false
      }
      // The new Articles form labels the image itself and only says "Remove".
      const covers=all(document,'main img, [role=main] img')
      if(covers.some(img=>!editor.contains(img)&&!img.closest('nav,aside,a,[role=dialog]')&&
        /^(article cover image|文章封面图?)$/i.test(img.alt||img.getAttribute('aria-label')||'')&&
        visible(img)&&loaded(img)&&img.naturalWidth>=100))return true
      if(!button(/^(remove photo|remove cover image|移除照片|删除照片|移除封面|删除封面)$/i))return false
      const nodes=all(document,'main img[src*="pbs.twimg.com/media/"],[data-testid="articleCoverImage"] img,[data-testid="coverImage"] img,[data-testid="articleHeaderImage"] img')
      if(nodes.some(img=>!editor.contains(img)&&loaded(img)&&img.naturalWidth>=100))return true
      return all(document,'main [style*="background-image"]').some(el=>
        !editor.contains(el)&&visible(el)&&el.style.backgroundImage.includes('pbs.twimg.com/media/'))
    }
    // Lazy media is mounted only while the editor's own scroll area is near
    // the image. Work in the inactive tab and check the actual decoded files.
    const mediaBlocks=()=>x?all(editor,'[aria-label="Remove media"],[aria-label="移除媒体"],[aria-label="删除媒体"]'):
      all(editor,'[id^=dy-editor-image-des]')
    let scrollIndex=0
    const loadMedia=()=>{
      const pics=images(editor)
      const blocks=mediaBlocks()
      for(const img of pics)img.loading='eager'
      const pending=all(editor,imageSelector).filter(img=>!loaded(img)&&!img.closest('[data-emoji]'))
      for(const img of pending)if(img.loading==='lazy')img.loading='eager'
      // An image can be fully unmounted on reload. Keep each missing
      // slot in view long enough for the native lazy loader to observe it.
      const anchors=pending.length?pending:blocks.length>pics.length?blocks:[]
      if(anchors.length){
        const anchor=anchors[Math.floor(scrollIndex++/3)%anchors.length]
        anchor.scrollIntoView?.({block:'center',behavior:'instant'})
        if(!x)window.dispatchEvent(new Event('resize'))
      }
      return pics
    }
    const emptyBody=()=>!cleanText(editor)&&!images(editor).length&&!mediaBlocks().length&&
      !editor.querySelector('figure,video,audio,iframe,table,pre,[data-upload-id],[data-type=image],img:not(.ProseMirror-separator):not([role=presentation])')
    const blank=()=>{
      if(input.value.trim()||!emptyBody())return false
      if(!data.requireBlank)return true
      // Never infer a destination from a generic "Untitled" list item. The
      // exact selected draft must still be empty after the editor hydrates.
      if(!x||!data.url||!correctId()||coverLoaded()||!coverControl()||mediaBlocks().length)return false
      return all(document,'a[href]').some(a=>visible(a)&&a.origin===origin&&a.pathname===location.pathname&&
        /^(Untitled\b|无标题|未命名)/i.test(label(a)))
    }
    // Neither editor has a table or a disclosure block. Materialize their
    // contents in reading order before the plain-text offsets are recorded.
    function expandBlocks(root){
      const doc=root.ownerDocument
      function paragraphs(parent){
        const blocks=[]
        let p
        for(const node of [...parent.childNodes]){
          if(node.nodeType===1&&node.matches('p,div,ul,ol,blockquote,pre,hr,h1,h2,table')){
            blocks.push(node)
            p=null
          }else{
            if(!p){
              if(node.nodeType===3&&!node.textContent.trim())continue
              p=doc.createElement('p')
              blocks.push(p)
            }
            p.append(node)
          }
        }
        return blocks
      }
      for(const block of all(root,'details,table').reverse()){
        if(block.tagName==='DETAILS'){
          for(const title of all(block,':scope > summary')){
            const p=doc.createElement('p'),strong=doc.createElement('strong')
            strong.append(...title.childNodes)
            p.append(strong)
            title.replaceWith(p)
          }
          block.replaceWith(...paragraphs(block))
          continue
        }
        const rows=[]
        const occupied=[]
        for(const [index,tr] of [...block.rows].entries()){
          const row=[]
          let column=0,previous=-1
          for(const cell of tr.cells){
            while(occupied[column]>index)column++
            const blocks=paragraphs(cell)
            if(!blocks.length)blocks.push(doc.createElement('p'))
            if(cell.tagName==='TH')for(const p of blocks){
              if(p.tagName!=='P')continue
              const strong=doc.createElement('strong')
              strong.append(...p.childNodes)
              p.append(strong)
            }
            // A cell may itself contain a paragraph per line. Join only
            // adjacent text boundaries, never emit a separator on its own.
            const first=blocks[0],last=row.at(-1)
            if(column&&first.tagName==='P'){
              const divider=' ｜ '.repeat(previous<0?column:column-previous)
              if(last?.tagName==='P'){
                last.append(divider,...first.childNodes)
                blocks.shift()
              }else first.prepend(divider)
            }
            row.push(...blocks)
            previous=column
            const width=Math.min(64,cell.colSpan)
            for(let j=0;j<width;j++){
              occupied[column++]=cell.rowSpan?index+cell.rowSpan:block.rows.length
            }
          }
          rows.push(...row)
        }
        block.replaceWith(...rows)
      }
    }
    // Both uploaders insert block media. Split a mixed paragraph before
    // building the plan, so the next text run cannot jump ahead of the photo.
    function separatePhotos(root){
      for(const image of images(root)){
        const p=image.closest('p')
        if(!p||p.closest('pre')||!p.textContent.trim())continue
        const range=root.ownerDocument.createRange()
        range.selectNodeContents(p)
        range.setEndBefore(image)
        const before=p.cloneNode(false)
        before.append(range.extractContents())
        const slot=p.cloneNode(false)
        slot.append(image)
        if(before.textContent.trim()||before.querySelector('img,br'))p.before(before)
        p.before(slot)
        if(!p.textContent.trim()&&!p.querySelector('img,br'))p.remove()
      }
    }
    function prepare(legacy=false,keepLinks=false,classic=legacy){
      // Markdown renderers append a newline after the closing paragraph.
      const root=new DOMParser().parseFromString(x?data.html:data.html.trim(),'text/html').body
      const placement=data.coverPlacement||(data.cover?(coverControl()?'native':'firstImage'):undefined)
      if(placement==='firstImage'&&!data.coverFirst){
        const img=root.ownerDocument.createElement('img')
        img.setAttribute('src',data.cover)
        const p=root.ownerDocument.createElement('p')
        p.append(img)
        root.prepend(p)
      }
      // Preserve the actual hierarchy in editable text when only two
      // heading styles are available. Leave simple two-level posts alone.
      if(root.querySelector('h3,h4,h5,h6')){
        const path=[]
        for(const node of all(root,'h1,h2,h3,h4,h5,h6')){
          const depth=Number(node.tagName[1])
          path.length=Math.min(depth,path.length)
          while(path.length<depth-1)path.push(1)
          path[depth-1]=(path[depth-1]||0)+1
          node.prepend(path.join('.')+' ')
          if(depth>2){
            const h=root.ownerDocument.createElement('h2')
            h.append(...node.childNodes)
            node.replaceWith(h)
          }
        }
      }
      if(!classic)expandBlocks(root)
      else for(const table of all(root,'table')){
        const rows=all(table,'tr').map(tr=>{
          const p=root.ownerDocument.createElement('p')
          for(const [i,cell] of [...tr.cells].entries()){
            if(i)p.append(' ｜ ')
            const cellText=root.ownerDocument.createElement(cell.tagName==='TH'?'strong':'span')
            cellText.append(...cell.childNodes)
            p.append(cellText)
          }
          return p
        })
        table.replaceWith(...rows)
      }
      for(const pre of all(root,'pre')){
        const lines=pre.textContent.replace(/\r\n?/g,'\n').split('\n').map(line=>{
          const p=root.ownerDocument.createElement('p'),code=root.ownerDocument.createElement('code')
          code.textContent=line.replace(/^[ \t]+/,s=>s.replaceAll('\t','    ').replaceAll(' ','\u00a0'))||'\u00a0'
          p.append(code)
          return p
        })
        pre.replaceWith(...lines)
      }
      if(!x&&!legacy){
        // A soft break inside a quote collapses on Douyin. Split it into
        // two paragraphs while retaining inline styling on either side.
        if(!keepLinks)for(const br of all(root,'p br').reverse()){
          const p=br.closest('p')
          if(!p||p.closest('pre'))continue
          const tail=root.ownerDocument.createRange()
          tail.selectNodeContents(p)
          tail.setStartAfter(br)
          const next=p.cloneNode(false)
          next.append(tail.extractContents())
          br.remove()
          p.after(next)
        }
        // Douyin can drop lists, rules and nested quotes at paste time.
        // Keep every item as editable paragraphs, including task glyphs.
        for(const quote of all(root,'blockquote').reverse()){
          const paragraphs=[]
          let paragraph
          for(const child of [...quote.childNodes]){
            if(child.nodeType===1&&child.matches('p,h1,h2,ol,ul,hr')){
              paragraphs.push(child)
              paragraph=null
            }else{
              if(!paragraph){
                if(child.nodeType===3&&!child.textContent.trim())continue
                paragraph=root.ownerDocument.createElement('p')
                paragraphs.push(paragraph)
              }
              paragraph.append(child)
            }
          }
          for(const p of paragraphs){
            if(p.tagName!=='P'||p.querySelector('code,em[data-quote]'))continue
            const em=root.ownerDocument.createElement('em')
            em.setAttribute('data-quote','')
            em.append(...p.childNodes)
            p.append(em)
          }
          quote.replaceWith(...paragraphs)
        }
        for(const em of all(root,'em[data-quote]'))em.removeAttribute('data-quote')
      }
      if(!legacy){
        // X combines nested lists into a single sequence. Keep ordinary
        // lists native and convert only trees that would lose structure.
        const trees=x?all(root,'ol,ul').filter(list=>list.querySelector('li ol,li ul')&&!list.closest('li')):[]
        for(const list of all(root,'ol,ul').reverse()){
          if(x&&!trees.some(tree=>tree.contains(list)))continue
          const rows=[]
          let number=list.tagName==='OL'?list.start:1
          let indent=''
          for(let parent=list.parentElement;parent;parent=parent.parentElement){
            if(parent.tagName==='LI')indent+='\u00a0\u00a0'
          }
          for(const item of [...list.children]){
            if(!item.matches('li'))continue
            const task=item.querySelector(':scope > .md-check:first-child, :scope > p:first-child > .md-check:first-child')
            const prefix=indent+(task?'':list.matches('ol')?number+'. ':'• ')
            number++
            let row,first=true
            const paragraph=()=>{
              row=root.ownerDocument.createElement('p')
              row.append(first?prefix:indent+'\u00a0\u00a0')
              rows.push(row)
              first=false
            }
            for(const child of [...item.childNodes]){
              if(child.nodeType===1&&child.matches('p,h1,h2,hr')){
                if(child.tagName==='P'&&!child.hasAttribute('data-list-line')){
                  paragraph()
                  row.append(...child.childNodes)
                }else rows.push(child)
                row=null
              }else{
                if(!row){
                  if(child.nodeType===3&&!child.textContent.trim())continue
                  paragraph()
                }
                row.append(child)
              }
            }
          }
          for(const row of rows)row.setAttribute('data-list-line','')
          list.replaceWith(...rows)
        }
        for(const row of all(root,'[data-list-line]'))row.removeAttribute('data-list-line')
      }
      if(!x&&!legacy){
        // Douyin rejects link marks, inserting an unsupported-material
        // warning into the document. Keep the address as editable text.
        if(!keepLinks)for(const link of all(root,'a[href]')){
          const href=link.getAttribute('href').trim()
          const suffix=/^https?:\/\//i.test(href)&&href!==link.textContent.trim()?'（'+href+'）':''
          link.replaceWith(...link.childNodes,suffix)
        }
        for(const rule of all(root,'hr')){
          const p=document.createElement('p')
          p.textContent='——'
          rule.replaceWith(p)
        }
        for(const task of all(root,'.md-check'))task.replaceWith(task.textContent)
      }
      if(!classic)separatePhotos(root)
      return {root,placement}
    }
    function pasteMarkup(root){
      if(x)return root.innerHTML
      // Guard leading spaces from the importer's paragraph trim.
      const copy=root.cloneNode(true)
      for(const p of all(copy,'p')){
        if(!/^\u00a0/.test(p.textContent))continue
        const first=p.firstElementChild
        if(first?.matches('code')&&first===p.firstChild)first.prepend('\u200b')
        else p.prepend('\u200b')
      }
      return copy.innerHTML
    }
    if(mode==='plan'||mode==='write'||mode==='resume'){
      if(mode!=='write')await pause(2200)
      if(mode==='resume'){
        if(!x||input.value)await until(()=>input.value===data.title&&cleanText(editor),6500)
        if(!await until(()=>{
          const pics=loadMedia()
          return pics.length>=mediaBlocks().length&&pics.every(loaded)
        },x?30000:Math.min(90000,30000+mediaBlocks().length*3500))){
          fail(name+' 草稿中的配图仍在加载，已停止填写（已读到 '+images(editor).filter(loaded).length+'/'+mediaBlocks().length+' 张）')
        }
      }
      const resuming=mode==='resume'||data.resume
      const owner=await confirmProfile()
      guard()
      if(!correctId())fail(name+' 草稿编号不符')
      if(!resuming&&!blank()||!input.isConnected||!editor.isConnected||!editorPath())fail(name+' 编辑器已有内容或页面已变化，未覆盖原稿')
      let {root,placement}=prepare()
      let expected=description(root)
      let hash=await signature(root,expected)
      if(resuming&&data.hash&&data.hash!==hash){
        // A pre-upgrade draft must match its original layout on resume.
        for(const old of [false,true]){
          const priorRoot=prepare(old,false,true).root
          const prior=description(priorRoot)
          const priorHash=await signature(priorRoot,prior)
          if(data.hash===priorHash||data.hash===await digest(prior)){
            root=priorRoot
            expected=prior
            hash=priorHash
            break
          }
        }
      }
      if(!expected.text)fail(name+' 长文缺少正文文字')
      if(input.maxLength>0&&data.title.length>input.maxLength)fail(name+' 标题超过编辑器长度限制')
      if(!x&&Array.from(root.textContent).length>20000)fail('抖音正文超过 20000 字')
      const plan={hash,url:canonical(),offsets:expected.offsets,pictures:images(root).map(img=>img.getAttribute('src')),coverPlacement:placement}
      if(owner)plan.owner=owner
      if(mode==='plan')return plan
      if(mode==='resume'&&data.hash&&!data.hash.startsWith('v2:'))plan.legacyHash=await digest(expected)
      if(!x&&mode==='resume'&&!data.recovery&&data.hash?.startsWith('v2:')&&hash!==data.hash&&data.url&&input.value===data.title){
        const original=prepare(false,true).root
        const old=description(original)
        const notice='该文本类型暂不支持，请替换素材'
        const links=all(original,'a[href]')
        const current=layout(editor)
        const before=layout(original)
        const folded=original.cloneNode(true)
        for(const br of all(folded,'p br')){
          const next=br.nextSibling
          if(next?.nodeType===3)next.data=next.data.replace(/^\s+/,'')
          br.replaceWith(' ')
        }
        const normalizeLines=lines=>lines.map(([h,s])=>[h,s.replaceAll(notice,'').trimEnd()]).filter(([,s])=>s)
        const cleanList=lines=>normalizeLines(lines).map(([h,s])=>[h,s.replace(/(\S) +(?=\S)/g,'$1')])
        const sameLines=lines=>JSON.stringify(cleanList(current.lines))===JSON.stringify(cleanList(lines))
        const unchanged=()=>!images(editor).length&&!mediaBlocks().length&&
          editor.textContent.includes(notice)&&cleanText(editor).replaceAll(notice,'')===old.text&&
          JSON.stringify(layout(editor))===JSON.stringify(current)
        if(links.length&&await signature(original,old)===data.hash&&unchanged()&&
          current.lines.every(([,line])=>!line.includes(notice)||line.split(notice).length<=links.length+1)&&
          (sameLines(before.lines)||sameLines(layout(folded).lines))&&
          current.links.every(entry=>before.links.some(expected=>JSON.stringify(entry)===JSON.stringify(expected)))){
          const api=editor.editor
          if(api?.view?.dom!==editor||typeof api.commands?.setContent!=='function')fail('抖音外链需转换为纯文本，未修改原稿')
          check()
          const body=root.cloneNode(true)
          for(const img of images(body))img.remove()
          api.commands.setContent(pasteMarkup(body),true)
          if(!await until(()=>cleanText(editor)===expected.text,4000))fail('抖音未确认外链转换，已停止填写')
          check()
          plan.legacyHash=data.hash
        }else{
          fail('抖音旧稿内容或排版有变化，已停止填写')
        }
      }
      if(hash!==data.hash&&(!plan.legacyHash||plan.legacyHash!==data.hash))fail('写入前稿件发生变化')
      if(resuming){
        const actual=description(editor)
        const inserted=actual.offsets.length
        const sameTitle=input.value===data.title
        const canFillEmpty=x&&data.url&&emptyBody()&&(!input.value||sameTitle)&&(!data.requireBlank||blank())
        if(!canFillEmpty&&(!sameTitle||actual.text!==expected.text||inserted>expected.offsets.length||
          actual.offsets.some((n,i)=>n!==expected.offsets[expected.offsets.length-inserted+i])))fail('原稿内容或图片位置有变化，已停止填写')
        if(!canFillEmpty&&!await matchesLayout(layout(editor),await digest(layout(root)),root)){
          fail('原稿排版或链接有变化，已停止填写')
        }
        if(mode==='resume'&&data.recovery){
          // The first photo in this tab may be the previously unanswered
          // upload. All older positions and CDN paths must still match.
          const {count,order}=data.recovery
          const pics=images(editor)
          if(!owner||!data.owner||!data.url||!order||hash!==data.hash||!actual.text||
            !Number.isInteger(count)||count<1||count>=expected.offsets.length||
            ![count,count+1].includes(inserted)||pics.length!==inserted||
            !pics.every(pic=>loaded(pic)&&(pic.currentSrc||pic.src).startsWith('https://'))||
            await photoOrder(pics.slice(-count),true)!==order)
            fail(name+' 原稿配图数量、地址或顺序有变化，已停止补图，请核对草稿箱')
          plan.recovered=true
        }
        if(mode==='resume')return {...plan,hasText:!!actual.text,inserted,hasCover:coverLoaded()}
        if(!canFillEmpty)fail('已保留编辑器原有内容')
      }else if(!blank())fail('写入前稿件发生变化')
      const set=(el,value)=>{
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value)
        el.dispatchEvent(new Event('input',{bubbles:true}))
        el.dispatchEvent(new Event('change',{bubbles:true}))
      }
      guard()
      set(input,data.title)
      await pause(300)
      check()
      if(!emptyBody())fail(name+' 正文已变化，已停止填写')
      for(const img of images(root))img.remove()
      const transfer=new DataTransfer()
      const markup=pasteMarkup(root)
      transfer.setData('text/html',markup)
      if(x)transfer.setData('text/plain',[...root.children].map(el=>el.textContent).join('\n\n'))
      editor.focus()
      check()
      if(!emptyBody())fail(name+' 正文已变化，已停止填写')
      const event=new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true})
      const view=!x&&(editor.editor?.view||editor.pmViewDesc?.view)
      const native=view?.dom===editor&&typeof view.pasteHTML==='function'
      const declined=native?view.pasteHTML(markup,event)===false:editor.dispatchEvent(event)
      if(!await until(()=>cleanText(editor)===expected.text,4500)){
        check()
        // Only retry an explicitly declined paste on the same empty document.
        // A pending upload can leave the DOM text empty for several seconds.
        const doc=view?.state?.doc
        if(!x&&declined&&!event.defaultPrevented&&emptyBody()&&view?.dom===editor&&editor.editor?.view===view&&
          doc?.childCount===1&&doc.firstChild?.type.name==='paragraph'&&doc.firstChild.content?.size===0&&
          typeof editor.editor.commands?.setContent==='function')editor.editor.commands.setContent(markup,true)
        if(!await until(()=>cleanText(editor)===expected.text,3500)){
          const current=cleanText(editor)
          let at=0
          while(at<expected.text.length&&current[at]===expected.text[at])at++
          fail(name+' 未完整接收长文正文（第 '+(at+1)+' 字起不同，已接收 '+current.length+'/'+expected.text.length+' 字），尚未插图')
        }
      }
      check()
      return {ok:true,url:canonical()}
    }
    if(mode==='cover'||mode==='picture'){
      check()
      if(!/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(data.file))fail('配图格式不受支持')
      const type=data.file.slice(5,data.file.indexOf(';'))
      const encoded=data.file.slice(data.file.indexOf(',')+1)
      let bytes
      if(typeof Uint8Array.fromBase64==='function')bytes=Uint8Array.fromBase64(encoded)
      else{
        const raw=atob(encoded)
        bytes=new Uint8Array(raw.length)
        for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)
      }
      if(!bytes.length)fail('配图内容为空')
      const blob=new Blob([bytes],{type})
      let source=blob
      if(!x&&mode==='cover'){
        const bitmap=await createImageBitmap(blob)
        try{
          const canvas=document.createElement('canvas')
          canvas.width=1080
          canvas.height=1440
          const ctx=canvas.getContext('2d')
          const ratio=Math.min(canvas.width/bitmap.width,canvas.height/bitmap.height)
          const w=bitmap.width*ratio,h=bitmap.height*ratio
          ctx.fillStyle='white'
          ctx.fillRect(0,0,canvas.width,canvas.height)
          ctx.drawImage(bitmap,(canvas.width-w)/2,(canvas.height-h)/2,w,h)
          source=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'))
          if(!source)fail('抖音封面转换失败')
        }finally{bitmap.close()}
      }
      const file=new File([source],(mode==='cover'?'cover':'picture-'+(data.index+1))+'.'+(!x&&source.type==='image/jpeg'?'jpg':source.type.split('/')[1]),{type:source.type})
      const transfer=new DataTransfer()
      transfer.items.add(file)
      const choose=control=>{
        let picker
        if(control.matches('input[type=file]'))picker=control
        else{
          // Only intercept the input created synchronously by this one image
          // control. A native system chooser must not steal the user's focus.
          const click=HTMLInputElement.prototype.click
          HTMLInputElement.prototype.click=function(){
            if(this.type==='file'&&(!this.accept||/image|png|jpe?g/i.test(this.accept))){picker=this;return}
            return click.call(this)
          }
          try{control.click()}finally{HTMLInputElement.prototype.click=click}
          picker??=control.closest('label,[class*=upload i]')?.querySelector('input[type=file]')
          if(x)picker??=document.querySelector('input[type=file][data-testid=fileInput][accept*=image]')
        }
        if(!picker)return false
        picker.value=''
        picker.files=transfer.files
        if(x)picker.dispatchEvent(new Event('input',{bubbles:true}))
        picker.dispatchEvent(new Event('change',{bubbles:true}))
        return true
      }
      if(mode==='cover'){
        const control=coverControl()
        if(!x&&control){
          control.scrollIntoView?.({block:'center',behavior:'instant'})
          await pause(600)
          check()
        }
        if(!control||!choose(control))fail(name+' 未找到独立封面上传控件')
        let stable=0,appliedAt=0,cropOpened=0,readySince=0
        const done=await until(final=>{
          check()
          const cropHeader=x&&document.getElementById('modal-header')
          const editingMedia=cropHeader&&/edit media|编辑媒体|编辑图片|编辑照片/i.test(label(cropHeader))
          // The editor may show “编辑封面” on the saved thumbnail as well.
          // Resolve the crop footer via its own replace action, never a
          // page-level save control or an unrelated preview image.
          const replace=!x&&button(/^\+?\s*替换封面$/)
          let footer=replace?.parentElement
          while(footer&&footer!==document.body&&!footer.contains(editor)&&!button(/^完成$/,footer))footer=footer.parentElement
          if(footer===document.body||footer?.contains(editor))footer=null
          const dialog=footer||(editingMedia?cropHeader.closest('[role=dialog]')||document:
            all(document,'[role=dialog],.semi-modal,[class*=modal i],[class*=crop i]').find(el=>
              visible(el)&&!el.contains(editor)&&!el.closest('[hidden],[aria-hidden=true]')&&
              /裁剪|编辑封面|编辑图片|edit media|crop/i.test(el.innerText||'')&&
              (x||el.matches('[role=dialog],.semi-modal')||button(/^(应用|确定|完成|确认|保存裁剪|保存)$/,el))))
          // Douyin mounts the confirm control before the crop upload
          // finishes. A second confirmation cancels the in-flight upload.
          if(dialog&&!cropOpened)cropOpened=Date.now()
          const busyCrop=!x&&dialog&&all(dialog,footer?'[aria-busy=true],[role=progressbar]':'[aria-busy=true],[role=progressbar],img').some(el=>
            visible(el)&&(el.tagName!=='IMG'||!el.complete||!el.naturalWidth))
          if(!final&&dialog&&!appliedAt&&(x||!busyCrop&&Date.now()-cropOpened>=10500)){
            const apply=footer?button(/^完成$/,footer):x?button(/^(apply|应用|套用)$/i,dialog):
              button(/^(应用|确定|完成|确认|保存裁剪|保存)$/i,dialog)||all(dialog,'span,div').find(el=>!el.childElementCount&&visible(el)&&/^(确定|完成|确认|保存裁剪)$/.test(label(el)))
            if(apply&&!apply.disabled){appliedAt=Date.now();apply.click()}
          }
          const warning=all(document,'[role=alert],[class*=toast i],[class*=message i]').find(el=>visible(el)&&
            /(?:封面|图片|文件).{0,15}(?:过小|失败|不符合|不支持|不能|不低于|不小于|不得)/.test(label(el))&&label(el).length<85)
          if(warning)fail(name+' '+label(warning))
          if(dialog)coverState=appliedAt?'裁剪窗口尚未关闭':'裁剪操作未完成'
          stable=!dialog&&coverLoaded()?stable+1:0
          if(stable===1)readySince=Date.now()
          return stable>=5||stable>=2&&Date.now()-readySince>=1000
        },x?45000:75000,true)
        if(!done)fail(name+' 未确认独立封面'+(coverState?'（'+coverState+'）':'')+'，请核对草稿箱')
        return {ok:true}
      }
      const before=description(editor)
      if(before.offsets.length!==data.inserted)fail(name+' 现有配图数量发生变化，已停止插图')
      if(!Number.isSafeInteger(data.offset)||data.offset<0||data.offset>before.text.length)fail(name+' 无法确定配图位置')
      // Insertion proceeds from the end. Check the whole remaining suffix,
      // including on resume, before dispatching another native paste.
      if(data.offsets&&(data.offsets[data.index]!==data.offset||data.offsets.length!==data.inserted+data.index+1||
        before.offsets.some((n,i)=>n!==data.offsets[data.index+1+i])||
        await digest({text:before.text,offsets:data.offsets})!==data.hash.split(':')[1]))fail(name+' 正文或图片位置已改变，已停止插图')
      const unchanged=()=>{
        check()
        const now=description(editor)
        if(now.text!==before.text||now.offsets.length!==before.offsets.length||
          now.offsets.some((n,i)=>n!==before.offsets[i]))fail(name+' 正文或图片位置已改变，已停止插图')
      }
      const nextPhoto=before.offsets[0]===data.offset?images(editor)[0]:undefined
      editor.focus()
      const walker=document.createTreeWalker(editor,NodeFilter.SHOW_TEXT)
      const range=document.createRange()
      range.selectNodeContents(editor)
      range.collapse(false)
      let left=data.offset
      // Equal text offsets are common for galleries. Use the next photo as
      // the anchor, even when no text follows it. Draft.js normally inserts
      // after the previous paragraph, except at the start of the document.
      if(x&&data.offset===0){
        range.setStart(editor,0)
        range.collapse(true)
      }else if(nextPhoto&&!x){
        const block=nextPhoto.closest('[data-block=true],figure,[data-type=image],[contenteditable=false]')
        range.setStartBefore(block&&block!==editor&&editor.contains(block)?block:nextPhoto)
        range.collapse(true)
        left=0
      }else while(walker.nextNode()){
        const node=walker.currentNode
        if(node.parentElement.closest(controls))continue
        const length=normalize(node.data).length
        // Draft.js inserts a media block *after* the selected paragraph.
        // At a boundary keep the cursor on the preceding paragraph on X.
        if(!length||left>length||!x&&left===length){left-=length;continue}
        let index=0
        while(left&&index<node.length)left-=normalize(node.data[index++]).length
        const block=node.parentElement.closest('p,li,h1,h2,[data-block=true]')
        const previous=block?.previousElementSibling
        if(!index&&previous&&!cleanText(previous)&&!images(previous).length&&previous.matches('p,[data-block=true]'))range.setStart(previous,0)
        else range.setStart(node,index)
        range.collapse(true)
        break
      }
      if(left!==0)fail(name+' 无法确定配图位置')
      const select=()=>{
        const selection=window.getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
      }
      if(!x){
        const anchor=range.startContainer
        const el=anchor.nodeType===Node.TEXT_NODE?anchor.parentElement:anchor
        el.scrollIntoView?.({block:'center',behavior:'instant'})
      }
      select()
      if(x){
        document.dispatchEvent(new Event('selectionchange'))
        editor.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}))
        editor.dispatchEvent(new KeyboardEvent('keyup',{bubbles:true,key:'End'}))
      }
      await pause(350)
      unchanged()
      const toolbar=!x&&all(document,'[aria-label],[title],[data-tooltip]').find(el=>visible(el)&&
        /^(插入图片|图片|添加图片)$/.test(el.getAttribute('aria-label')||el.title||el.getAttribute('data-tooltip')||'')&&!editor.contains(el))
      if(!toolbar||!choose(toolbar)){
        const paste=new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true})
        const unhandled=editor.dispatchEvent(paste)
        if(unhandled&&!x&&!data.inserted){
          // A paste handler can start an async upload without cancelling
          // the event. Never send a second file if it has started.
          const started=()=>images(editor).length||mediaBlocks().length||
            all(editor,'[role=progressbar],[aria-busy=true],[role=alert],[role=status]').some(visible)
          if(!await until(started,1250)&&!started()&&!editor.editor?.isDestroyed){
            unchanged()
            const rect=range.getBoundingClientRect()
            editor.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer,clientX:rect.left,clientY:rect.top}))
          }
        }
      }
      // Completed blocks may retain invisible live regions and progress bars.
      // Keep visible pending text authoritative, including text inside widgets.
      const activeStatus=el=>{
        if(!visible(el)||el.closest('pre,code,[aria-hidden=true],[hidden]'))return false
        for(let node=el;node&&node!==editor;node=node.parentElement){
          const style=getComputedStyle(node)
          if(style.visibility==='hidden'||style.display==='none'||style.opacity==='0')return false
        }
        return true
      }
      const statusText=el=>{
        const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
        let text=''
        while(walker.nextNode()){
          const node=walker.currentNode
          if(activeStatus(node.parentElement))text+=node.data
        }
        return text
      }
      let stable=0,lastRemote='',remoteSince=0,detail=''
      if(!await until(()=>{
        check()
        const pics=loadMedia()
        if(pics.length>data.inserted+1)fail('编辑器插入了多余的图片')
        const uploadStatus=x?'':all(editor,'[role=status],[role=alert],[aria-live],[contenteditable=false]')
          .filter(activeStatus).map(statusText).join(' ')
        const busy=all(editor,'[role=progressbar],[aria-busy=true]').some(activeStatus)||
          (x?/uploading|saving|上传中|正在保存/i.test(document.getElementById('detail-header')?.innerText||''):
            /上传中/.test(uploadStatus))
        if(/图片尺寸不符合要求|图片上传失败/.test(uploadStatus))fail('抖音未接受第 '+(data.index+1)+' 处图片，请核对图片尺寸')
        // A completed upload can leave an indeterminate progress overlay.
        // Only a stable set of decoded remote URLs can outlive that overlay.
        // The independent reopen still verifies every image and offset.
        const remote=!x&&pics.length===data.inserted+1&&pics.every(img=>loaded(img)&&/^https:\/\//.test(img.currentSrc||img.src))?
          JSON.stringify(pics.map(img=>img.currentSrc||img.src)):''
        if(remote!==lastRemote){lastRemote=remote;remoteSince=Date.now();stable=0}
        const settled=remote&&Date.now()-remoteSince>=5000&&!/上传中/.test(uploadStatus)
        detail=x?'':pics.length!==data.inserted+1?'，图数未对齐':!pics.every(loaded)?'，图片未解码':
          busy&&!settled?'，上传仍在处理':mediaBlocks().length<pics.length?'，编辑器未生成图位':'，等待图片稳定'
        stable=(!busy||settled)&&pics.length===data.inserted+1&&pics.every(loaded)&&
          (x||mediaBlocks().length>=pics.length)?stable+1:0
        return stable>=4||stable>=2&&!!remote&&Date.now()-remoteSince>=750
      },48000,true))fail(name+' 第 '+(data.index+1)+' 处图片未上传完成（已读到 '+images(editor).filter(loaded).length+' 张，图位 '+mediaBlocks().length+' 个'+detail+'）')
      const after=description(editor),firstOffset=after.offsets[0]
      if(firstOffset!==data.offset)fail(name+' 第 '+(data.index+1)+' 处图片位置不符（'+firstOffset+'/'+data.offset+'）')
      if(after.text!==before.text||before.offsets.some((n,i)=>after.offsets[i+1]!==n)||
        nextPhoto&&images(editor)[0]===nextPhoto)fail(name+' 正文或配图顺序发生变化，已停止插图')
      const photoProof=data.index===0?await photoOrder(images(editor)):undefined
      const batchOrder=data.trackBatch&&data.index>0?await photoOrder(images(editor),true):undefined
      check()
      return {ok:true,url:canonical(),...(photoProof?{photoOrder:photoProof}:{}),...(batchOrder?{batchOrder}:{})}
    }
    if(mode!=='save'&&mode!=='verify')fail('未知的长文操作')
    async function decode(img){
      if(document.hidden&&typeof createImageBitmap==='function'){
        try{
          const bitmap=await createImageBitmap(img,{resizeWidth:1,resizeHeight:1})
          bitmap.close()
          return
        }catch{/* Some cross-origin images only support decode. */}
      }
      if(typeof img.decode==='function')await img.decode()
    }
    // Text offsets cannot detect a swap between two valid photo blocks.
    // Use a set and an order digest only when stable CDN paths are available.
    // URL signatures, decoded images and temporary blob URLs stay in this tab.
    async function photoOrder(pics,partial=false){
      if(pics.length<(partial?1:2))return
      const sources=pics.map(img=>img.currentSrc||img.src)
      if(!sources.every(src=>src.startsWith('https://')))return
      const keys=sources.map(src=>{
        const url=new URL(src)
        return url.origin+url.pathname
      })
      if(!partial&&new Set(keys).size<2)return
      const sign=paths=>digest([data.hash,paths])
      return (await Promise.all([sign([...keys].sort()),sign(keys)])).join('.')
    }
    let reason='标题未载入',order
    const readyCheck=async()=>{
      if(input.value!==data.title)return false
      const pics=loadMedia()
      const count=pics.filter(loaded).length
      if(count!==data.count||pics.length!==data.count){
        reason=!pics.length&&!mediaBlocks().length&&data.count?'正文未读到配图位置（0/'+data.count+'）':
          '图片未完整载入（'+count+'/'+data.count+'，已读到 '+mediaBlocks().length+' 个图位）'
        return false
      }
      if(data.coverPlacement==='native'&&!coverLoaded()){reason='封面尚未载入'+(coverState?'（'+coverState+'）':'');return false}
      const hash=await signature(editor,description(editor),!data.hash?.startsWith('v2:'))
      const sameBody=hash.startsWith('v2:')&&hash.split(':')[1]===data.hash?.split(':')[1]
      if(hash!==data.hash&&!(sameBody&&await matchesLayout(layout(editor),data.hash.split(':')[2],data.html?prepare().root:null))){
        reason=sameBody?'标题层级、换行、缩进或链接不符':'正文或图片位置不符'
        return false
      }
      if(pics.length){
        const urls=pics.map(img=>[img.src,img.currentSrc])
        let timer
        try{
          await Promise.race([Promise.all(pics.map(decode)),new Promise((_,reject)=>{timer=setTimeout(reject,4000)})])
        }catch{reason='图片解码失败';return false}
        finally{clearTimeout(timer)}
        const observed=await photoOrder(pics)
        const unchanged=await signature(editor,description(editor),!data.hash?.startsWith('v2:'))===hash
        const current=images(editor)
        if(!unchanged||current.length!==pics.length||current.some((img,i)=>img!==pics[i]||!loaded(img)||
          img.src!==urls[i][0]||img.currentSrc!==urls[i][1])){
          reason='核对配图时正文发生变化'
          return false
        }
        const expected=order||data.photoOrder
        if(expected&&observed&&observed!==expected&&observed.split('.')[0]===expected.split('.')[0])
          fail(name+' 配图顺序与原稿不符，请核对草稿箱')
        order=observed
      }
      return true
    }
    const ready=await until(readyCheck,45000,true)
    if(!ready&&data.html&&reason==='标题层级、换行、缩进或链接不符'){
      const original=layout(prepare().root)
      const actual=layout(editor)
      if(await digest(original)===data.hash.split(':')[2]){
        const textDiff=original.lines.findIndex(([,line],i)=>actual.lines[i]?.[1]!==line)
        const first=textDiff>=0?textDiff:original.lines.findIndex(([level],i)=>actual.lines[i]?.[0]!==level)
        if(first>=0){
          const describe=([level,value='']=[])=>'H'+(level||0)+' · '+value.length+' 字 · 缩进 '+(value.length-value.trimStart().length)
          const ranks=[...new Set(actual.lines.map(([h])=>h).filter(Boolean))]
          const mismatch=original.lines.findIndex(([,s],i)=>actual.lines[i]?.[1]!==s)
          reason+='（第 '+(first+1)+' 行，'+describe(original.lines[first])+' → '+describe(actual.lines[first])+'，行数 '+actual.lines.length+'/'+original.lines.length+'，标题 '+ranks.join('/')+'，文字差异行 '+(mismatch+1)+'，链接 '+actual.links.length+'/'+original.links.length+'）'
        }else reason+='（行数 '+actual.lines.length+'/'+original.lines.length+'，链接 '+actual.links.length+'/'+original.links.length+'）'
      }
    }
    if(!ready)fail(name+' '+reason+'，请核对草稿箱')
    check()
    if(mode==='verify'){
      if(x&&data.requireSaved){
        const status=all(document,'main span,main [role=status],[role=main] span,[role=main] [role=status]')
          .filter(el=>visible(el)&&!editor.contains(el)&&!el.closest('nav,aside,[role=dialog]'))
        if(!status.some(el=>/^(saved|已保存)$/i.test(label(el)))||status.some(el=>/^(saving[.…]*|正在保存[.…]*)$/i.test(label(el))))
          fail('X 尚未确认自动保存，请核对草稿箱')
      }
      return {ok:true,url:canonical()}
    }
    // Autosave may remount the editor or restore an older body while the
    // controls settle. Do not click a stale button or accept that snapshot.
    const recheck=async()=>{
      check()
      if(!await readyCheck())fail(name+' 保存前'+reason+'，请核对草稿箱')
      check()
      return canonical()
    }
    let url
    if(x){
      // X Articles autosaves. Never click Publish or the post composer.
      await pause(3200)
      check()
      if(!await until(()=>!all(document,'[role=status],[role=progressbar]').some(el=>visible(el)&&/saving|正在保存|上传中/i.test(label(el))),15000))fail('X 仍在保存长文')
      url=await recheck()
    }else{
      await pause(6000)
      const save=await until(()=>button(/^(暂存离开|存草稿|保存草稿)$/),12000)
      if(!save)fail('抖音暂存按钮不可用')
      url=await recheck()
      if(!visible(save)||save.disabled||save.getAttribute('aria-disabled')==='true'||!/^(暂存离开|存草稿|保存草稿)$/.test(label(save)))
        fail('抖音暂存按钮已改变，请核对草稿箱')
      save.click()
      if(!await until(()=>!editor.isConnected||!editorPath()||all(document,'[role=alert],[class*=toast i]').some(el=>/暂存成功|已保存至草稿箱/.test(label(el))),18000))fail('抖音未确认暂存')
      await pause(1800)
    }
    return {ok:true,url,...(order?{photoOrder:order}:{})}
  }catch(error){return {error:error.message||'长文编辑器没有确认操作'}}
}
