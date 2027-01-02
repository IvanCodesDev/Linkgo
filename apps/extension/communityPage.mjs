// Except for the detached measurement, runs only in the editor tab created
// for this operation. Never submit a form, post or publish a question.
export async function postPage(platform,action,input){
  const reddit=platform==='reddit'
  const name=reddit?'Reddit':'Stack Overflow'
  const trim=s=>s.replace(/[\u200b\ufeff]/g,'').trim()
  const textOnly=s=>trim(s).replace(/\s+/g,' ')
  // The studio only measures a detached copy. Never read editor state or
  // return any Markdown, signed URLs or HTML in the measurement.
  if(action==='measure'){
    const result=project()
    if(result.error)return result
    return {picturePlan:result.picturePlan,markdownSize:result.md.trim().length,
      textSize:textOnly(result.template.content.textContent).length}
  }
  const path=reddit?'/submit':'/questions/ask'
  const origin=reddit?'https://www.reddit.com':'https://stackoverflow.com'
  const profile=reddit&&location.pathname.match(/^\/user\/([\w-]+)\/submit\/?$/i)?.[1]
  const community=reddit&&location.pathname.match(/^\/r\/([\w]+)\/submit\/?$/i)?.[1]?.toLowerCase()
  const startPage=location.href
  const atDestination=reddit&&!location.search&&!location.hash&&(input.community?community===input.community:!!input.handle&&profile?.toLowerCase()===input.handle)
  if(location.origin!==origin||!profile&&!community&&location.pathname.replace(/\/$/,'')!==path){
    return /\/(?:users\/)?login/.test(location.pathname)?{login:true}:{waiting:true}
  }
  if(/blocked|access denied|just a moment|安全验证|人机验证/i.test(document.title))return {error:name+' 需要在浏览器中完成验证'}
  const roots=[document]
  function scanRoots(){
    if(!reddit)return
    roots.length=1
    for(const root of roots)for(const el of root.querySelectorAll('*'))if(el.shadowRoot)roots.push(el.shadowRoot)
  }
  scanRoots()
  // closest() stops at a shadow boundary. A stale composer can remain
  // mounted under a hidden host or in an inert, offscreen drawer.
  const ancestors=el=>{
    const path=[]
    for(;el;el=el.assignedSlot||el.parentElement||el.getRootNode().host)path.push(el)
    return path
  }
  const visible=el=>el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden'&&
    !ancestors(el).some(node=>node.matches('[inert],[hidden],[aria-hidden=true]'))
  const unsafeAction=el=>ancestors(el).some(node=>{
    if(node.matches('a[href],button[type=submit],button[type=reset],[formaction],[disabled],[aria-disabled=true]')||
      node.type==='submit'&&node.form)return true
    if(!node.matches('button,[role=button]'))return false
    if(/(?:^|[-_ ])(?:publish|submit|delete|discard|remove)(?:$|[-_ ])/i.test(node.id+' '+(node.getAttribute('data-testid')||'')))return true
    return [node.getAttribute('aria-label'),node.getAttribute('title'),node.innerText||node.textContent].some(value=>
      /^(?:post(?: now)?|publish|submit|delete|remove|discard|删除|丢弃|发布|提交)(?:$|\s|帖子|草稿)/i.test((value||'').trim()))
  })
  const all=selector=>roots.flatMap(root=>[...root.querySelectorAll(selector)].filter(visible))
  const first=selector=>all(selector)[0]
  const label=el=>(el.getAttribute('aria-label')||el.innerText||el.textContent||'').trim()
  const button=re=>all('button,[role=button]').find(el=>re.test(label(el)))
  if(reddit&&first('#shreddit-forbidden-title'))return {error:profile?'Reddit 个人资料发帖页不可用，请选择具体社区':'Reddit 社区不可用，请检查社区名和发帖权限'}
  // The community picker sometimes offers suggestions only. The account
  // drawer exposes an explicit link to the signed-in user's own profile.
  // Never guess a subreddit, contact another user or click a post action.
  function profiles(){
    const accounts=new Set()
    if(!reddit)return accounts
    for(const link of all('a[href]')){
      if(!/^(?:查看个人资料|查看个人主页|view profile|view your profile)$/i.test(label(link))||
        link.origin!==origin||link.username||link.password||link.search||link.hash||
        ancestors(link).some(el=>el.matches('[contenteditable=true],article,[role=textbox]')))continue
      const user=link.pathname.match(/^\/user\/([\w-]{1,32})\/?$/i)?.[1]
      if(user)accounts.add(user.toLowerCase())
    }
    return accounts
  }
  if(action==='ownProfile'){
    if(!reddit||input.read||community||profile)return {error:'不能更改当前草稿的位置'}
    const accounts=profiles()
    if(!accounts.size)return {waiting:true,stage:'本人资料链接'}
    if(accounts.size!==1)return {error:'Reddit 个人资料不唯一'}
    return {handle:[...accounts][0]}
  }
  if(action==='outcome'&&reddit){
    const failure=first('#submit-operation-errors')
    if(failure&&label(failure)){
      if(/选择一个社区|select a community/i.test(label(failure)))return {error:'Reddit 需要先选择发帖位置'}
      return {error:'Reddit 未接受草稿保存，请在原帖子页查看提示'}
    }
    return {waiting:true}
  }
  // A public question form can be visible before sign-in. Never use an
  // anonymous form or an account-verification interstitial for autosave.
  const needsLogin=()=>first('header a[href*="/users/login"],nav a[href*="/users/login"]')||
    button(/^(?:log in|sign in|登录)$/i)||reddit&&first('header a[href^="/login"],nav a[href^="/login"]')
  if(needsLogin())return {login:true}
  const accounts=profiles()
  if(accounts.size>1||input.handle&&accounts.size&&!accounts.has(input.handle))return {error:'Reddit 当前账号已变化，请核对个人资料'}
  function inputs(){
    const titles=reddit?all('input,textarea,[contenteditable=true]').filter(el=>
      [el.getAttribute('aria-label'),el.placeholder,el.name,el.id,el.getAttribute('data-testid')].some(v=>v&&/^(?:标题|title|post[-_ ]?title(?:[-_ ]?(?:input|field))?)$/i.test(v))):
      all('#post-title-input,#title,input[name=title]')
    const bodies=reddit?all('[contenteditable=true],textarea').filter(el=>!titles.includes(el)&&
      (el.matches('[data-lexical-editor],.ProseMirror,[name=body],[name=text]')||/body|正文/i.test([el.getAttribute('aria-label'),el.placeholder,el.getAttribute('data-placeholder')].join(' ')))):
      all('#editor-container-question [contenteditable=true],#wmd-input,.js-post-body-field [contenteditable=true],textarea[name=post-text]')
    return {titles,bodies}
  }
  const {titles,bodies}=inputs()
  if(titles.length>1||bodies.length>1){
    if(action==='fill'||action==='save')return {error:name+' 有多个编辑器，已停止写入'}
    return {waiting:true,stage:'唯一的编辑器'}
  }
  const title=titles[0],body=bodies[0]
  if(!title||!body){
    if(button(/^(?:log in|sign in|登录)$/i)||first('a[href*="/users/login"]'))return {login:true}
    return {waiting:true,stage:!title?'标题框':'正文框'}
  }
  const field=el=>el.matches('input,textarea')
  const locked=el=>!el.isConnected||el.disabled||el.readOnly||el.matches(':disabled')||
    !field(el)&&!el.matches('[contenteditable=true]')||ancestors(el).some(node=>node.matches('[aria-disabled=true],[aria-readonly=true]'))
  if(['chosen','fill','save'].includes(action)&&(locked(title)||locked(body)))return {error:name+' 当前编辑器不可写，请检查草稿'}
  const value=el=>field(el)?el.value:el.innerText??el.textContent??''
  const bodyBlank=()=>!trim(value(body))&&!body.querySelector('img,video,figure,table,hr,[contenteditable=false]')&&
    (markdown||!body.querySelector('pre'))&&
    !first('#ask-question-container .s-tag,#tageditor-replacing-tagnames .post-tag')&&
    (reddit||!trim(document.querySelector('input#tagnames,input[name=tagnames]')?.value||''))
  const blank=()=>!trim(value(title))&&bodyBlank()&&!button(/^(?:restore draft|discard draft|放弃草稿|恢复草稿)$/i)
  const occupied={error:name+' 编辑器已有内容，请先处理原草稿（'+(trim(value(title))?'标题':trim(value(body))?'正文':body.querySelector('pre')?'代码':'标签或嵌入内容')+'）'}
  const mode=document.querySelector('input[id^="mode-toggle-markdown-"]')
  const isMarkdown=()=>field(body)||!reddit&&!!(mode?.checked||document.querySelector('input[id^=mode-toggle-preview-]:checked')||
    body.closest('.js-markdown-editor,.s-code-block,.stacks-editor__editor--markdown,.cm-content')||
    body.querySelector('pre>code:only-child')&&body.childElementCount===1&&body.closest('[data-mode=markdown]'))
  const markdown=isMarkdown()
  const raw=()=>field(body)?body.value:body.innerText??body.textContent
  // Rich editors represent a line break either as a text newline or as
  // BR. Reading only the first CODE child can hide a lost line or suffix.
  const literal=el=>{
    if(!el.querySelector('br'))return el.textContent
    const copy=el.cloneNode(true)
    for(const br of copy.querySelectorAll('br'))br.replaceWith('\n')
    return copy.textContent
  }
  const cells=(root,detail=true)=>Array.from(root.querySelectorAll('table'),table=>
    Array.from(table.rows,row=>Array.from(row.cells,cell=>detail?
      [cell.rowSpan,cell.colSpan,textOnly(cell.textContent)]:[cell.rowSpan,cell.colSpan])))
  // A link can slide to a second identical label without changing either
  // the flat text or the sequence of URLs. Ignore inline styling, visual
  // line breaks and spaces inserted by the editor when locating the link.
  function richSpans(container){
    if(!container.querySelector('a[href],code'))return {}
    const walker=document.createTreeWalker(container,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT)
    const ranges=[],inlineCode=[]
    const size=s=>s.replace(/[\s\u200b\ufeff]/g,'').length
    let offset=0
    for(let node=walker.nextNode();node;node=walker.nextNode()){
      if(node.nodeType===3)offset+=size(node.data)
      else if(node.tagName==='A'&&node.hasAttribute('href'))ranges.push([offset,offset+size(node.textContent)])
      else if(node.tagName==='CODE'&&!node.closest('pre')){
        const text=literal(node).replace(/\r\n?/g,'\n').replace(/\xa0/g,' ').replace(/[\u200b\ufeff]/g,'')
        if(text)inlineCode.push([offset,text])
      }
    }
    return {...(ranges.length?{linkRanges:ranges}:{}),...(inlineCode.length?{inlineCode}:{})}
  }
  // Template textContent and a mounted editor's innerText disagree at
  // paragraph boundaries. Compare actual word breaks across inline styling
  // and keep the separate checks for code blocks and table cells.
  function words(container){
    const walker=document.createTreeWalker(container,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT)
    const chunks=[]
    for(let node=walker.nextNode();node;node=walker.nextNode()){
      if(node.nodeType===3){
        if(!node.parentElement?.closest('table,pre'))chunks.push(node.data)
      }else if(/^(?:BR|DIV|H[1-6]|P|LI|TABLE|PRE|BLOCKQUOTE|HR)$/.test(node.tagName))chunks.push(' ')
    }
    return chunks.join('').replace(/[\u200b\ufeff]/g,'').match(/[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}_]+/gu)?.join(' ')
  }
  const proof=()=>{
    const source=raw().replace(/\r\n?/g,'\n')
    return {title:trim(value(title)),text:textOnly(source),links:[...body.querySelectorAll('a[href]')].map(a=>a.href),
      ...(markdown?{source}:richSpans(body)),code:markdown?[]:[...body.querySelectorAll('pre')].map(literal)}
  }
  if(action==='ready')return input.read||blank()?{ready:true}:occupied
  if(action==='choose'){
    if(!reddit||input.read||community||profile||!blank())return occupied
    const account=first('#expand-user-drawer-button')
    if(!account)return {waiting:true,stage:'账号菜单'}
    if(unsafeAction(account))return {error:'未识别账号菜单'}
    account.click()
    return {choosing:true}
  }
  if(action==='chosen'){
    if(!reddit||!input.handle||input.read)return {error:'无法核对帖子草稿位置'}
    if(!profile&&!community)return {waiting:true,stage:'发帖位置'}
    if(!atDestination)return {error:'Reddit 编辑页与选择的位置不符'}
    return blank()?{ready:true}:occupied
  }
  if(action==='mode'){
    if(reddit||(input.read?trim(value(title))!==input.title:!blank()))return occupied
    // In the rich editor a code block includes a language selector. Paste
    // source in the native Markdown editor to keep those labels out of it.
    if(markdown||!mode)return {ready:true}
    if(mode.type!=='radio'||mode.disabled)return {error:'无法切换到 Markdown 提问模式'}
    mode.click()
    return {switched:true}
  }
  if(action==='list'){
    if(reddit&&input.read&&trim(value(title))===input.title&&proof().text)return {loaded:true}
    if(!reddit||!input.read||!blank())return {waiting:true}
    const drawer=button(/^(?:drafts?|草稿(?:箱)?)(?:\s*[\(（]?\d+[\)）]?)?$/i)
    if(!drawer)return {waiting:true,stage:'草稿列表'}
    if(unsafeAction(drawer))return {error:'未识别草稿列表入口'}
    drawer.click()
    return {listed:true}
  }
  // Only read the real drafts overlay. Draft titles are user-controlled and
  // may be identical to a navigation, delete or submit label. Traverse slots
  // and shadow hosts as well as ordinary ancestors when checking controls.
  const drawerOf=el=>ancestors(el).find(node=>node.matches('dialog[open],[role=dialog],[aria-modal=true],faceplate-modal')&&
    !node.matches('[hidden],[aria-hidden=true]'))
  if(action==='empty'){
    if(!reddit||!input.read||!blank())return {error:'Reddit 已有编辑内容，已停止补存'}
    const heading=all('h1,h2,h3,h4,[role=heading],span,div,p').find(el=>el.childElementCount<3&&drawerOf(el)&&
      /^(?:保存草稿，准备就绪后即可发布|save drafts? (?:and |to )?publish when (?:you are |you're )?ready|save (?:a )?draft(?:s)?(?:,| today).*publish.*ready)/i.test(label(el)))
    const overlay=heading&&drawerOf(heading)
    const counts=all('span,div,h2,h3,[role=heading]').filter(el=>el.childElementCount<=6&&drawerOf(el)&&(!overlay||drawerOf(el)===overlay))
      .map(el=>label(el).replace(/\s/g,'').match(/^(?:草稿|Drafts?)?(\d{1,2})\/20$/i)?.[1]).filter(Boolean)
    if(counts.some(value=>Number(value)>0))return {error:'Reddit 草稿箱中已有内容，已停止补存'}
    if(heading&&counts.includes('0'))return {empty:true}
    return {waiting:true,stage:'空草稿箱'}
  }
  if(action==='select'){
    if(!reddit||!input.read||!blank())return {waiting:true}
    const rows=all('button,a,[role=button],h2,h3,span,div,p').filter(el=>el.childElementCount<=1&&label(el)===input.title&&
      drawerOf(el)&&!ancestors(el).some(node=>node.matches('header,nav,[contenteditable=true],[hidden],[aria-hidden=true]')))
    const matches=rows.filter(el=>!rows.some(other=>other!==el&&ancestors(other).includes(el)))
    if(matches.length>1)return {error:'Reddit 有多份同名草稿，请在草稿列表中核对'}
    if(!matches.length)return {waiting:true,stage:'同名草稿'}
    const item=matches[0]
    for(const control of ancestors(item)){
      if(control.matches('a[href]')&&(control.origin!==origin||control.username||control.password||control.hash||
        !/^\/(?:(?:r|user)\/[\w-]+\/)?submit\/?$/i.test(control.pathname)||
        control.search&&!/^\?draft=[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(control.search)))return {waiting:true}
      if(control.matches('button[type=submit],button[type=reset],[formaction],[disabled],[aria-disabled=true],#inner-submit-post-button,#inner-save-draft-button'))return {waiting:true}
      if(control.matches('button,[role=button],a[href]')&&(
        control.type==='submit'&&control.form||
        /^(?:post(?: now)?|publish|submit|save draft|close|cancel|delete|remove|discard|删除|丢弃|发布|保存草稿|关闭|取消)$/i.test(label(control))||
        /delete|remove|discard|submit|publish|post now|删除|丢弃|发布/i.test(control.getAttribute('aria-label')||'')))return {waiting:true}
    }
    item.click()
    return {selected:true}
  }
  if(action==='inspect'){
    const result=proof()
    if(!result.title||!result.text)return {waiting:true,stage:'草稿正文'}
    if(input.source&&!markdown)return {waiting:true,stage:'Markdown 编辑模式'}
    // Compare the *projected* table, including the public-link labels
    // or local image placeholders. Old requests without this plan may
    // establish only the grid when the original contains pictures.
    if(reddit&&!markdown&&input.compareTables)result.tableSnapshot=cells(body)
    else if(!markdown&&(input.tablePlan||input.tableSource)){
      let detailed=true,wanted=input.tablePlan
      if(!wanted){
        const expected=document.createElement('template')
        expected.innerHTML=input.tableSource
        detailed=!expected.content.querySelector('table img')
        wanted=cells(expected.content,detailed)
      }
      if(wanted.length){
        const actual=cells(body,detailed)
        const changed=wanted.findIndex((rows,i)=>JSON.stringify(rows)!==JSON.stringify(actual[i]))
        result.tables=changed===-1&&wanted.length===actual.length?detailed?'cells':'grid':'changed'
        if(changed!==-1)result.changedTable=changed+1
      }
    }
    return {...result,markdown,...(community?{address:location.href,community}:{}),...(profile?{profile:profile.toLowerCase()}:{}),
      ...(accounts.size?{owner:[...accounts][0]}:{})}
  }
  if(action==='save'){
    const current=proof()
    if(!atDestination||input.read||current.title!==input.title||current.text!==input.text||
      current.source!==input.source||JSON.stringify(current.code)!==JSON.stringify(input.code)||
      input.filledTables&&JSON.stringify(cells(body))!==JSON.stringify(input.filledTables)||
      JSON.stringify(current.linkRanges)!==JSON.stringify(input.linkRanges)||
      JSON.stringify(current.inlineCode)!==JSON.stringify(input.inlineCode)||
      JSON.stringify(current.links)!==JSON.stringify(input.links))return {error:'帖子内容已变化，已停止保存'}
    const draftLabel=/^(?:save draft|保存草稿)$/i
    const known=all('button#inner-save-draft-button')
    const candidates=known.length?known:all('button,[role=button]').filter(el=>draftLabel.test(label(el)))
    if(candidates.length>1)return {error:'保存草稿按钮不唯一，已停止保存'}
    const save=candidates[0]
    if(!save||save.disabled||save.getAttribute('aria-disabled')==='true')return {waiting:true,stage:'保存草稿按钮'}
    if(!draftLabel.test(label(save))||unsafeAction(save))return {error:'未识别保存草稿按钮'}
    save.click()
    return {saved:true}
  }
  if(action!=='fill'||input.read||!blank())return occupied
  if(reddit&&!atDestination)return {error:'Reddit 编辑页与选择的位置不符'}
  if(!reddit&&mode&&!markdown)return {error:'未切换到 Markdown 提问模式，请检查提问页'}
  const projected=project()
  if(projected.error)return projected
  const {md,template,picturePlan}=projected
  const expected=markdown?textOnly(md):textOnly(template.content.textContent)
  if(!expected)return {error:'请填写正文'}
  const limit=reddit?40000:30000
  if(!reddit&&md.trim().length<220)return {error:'Stack Overflow 提问正文需至少 220 个字符',started:false}
  if((markdown?md.trim():expected).length>limit)return {error:name+' 正文超过 '+limit+' 字符，请缩短后重试'}
  // Title and focus events can remount the composer, restore an old
  // question, expire the session or display a second shadow editor.
  function currentEditor(){
    if(location.href!==startPage||locked(title)||locked(body)||isMarkdown()!==markdown||
       mode!==document.querySelector('input[id^="mode-toggle-markdown-"]'))return false
    scanRoots()
    const current=inputs()
    if(current.titles.length!==1||current.titles[0]!==title||current.bodies.length!==1||current.bodies[0]!==body||needsLogin())return false
    const now=profiles()
    return now.size<=1&&(!input.handle||!now.size||now.has(input.handle))
  }
  const readyForBody=()=>trim(value(title))===input.title&&bodyBlank()&&!button(/^(?:restore draft|discard draft|放弃草稿|恢复草稿)$/i)
  function insert(el,text,html){
    el.focus()
    if(!currentEditor()||!(el===title?blank():readyForBody()))return false
    if(field(el)){
      const proto=el.matches('input')?HTMLInputElement.prototype:HTMLTextAreaElement.prototype
      Object.getOwnPropertyDescriptor(proto,'value').set.call(el,text)
      el.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true,inputType:'insertText',data:text}))
      el.dispatchEvent(new Event('change',{bubbles:true}))
    }else{
      const transfer=new DataTransfer()
      transfer.setData('text/plain',text)
      if(html)transfer.setData('text/html',html)
      el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,composed:true,clipboardData:transfer}))
    }
    return true
  }
  if(title.maxLength>0&&input.title.length>title.maxLength)return {error:'标题超出编辑器长度限制'}
  if(!insert(title,input.title))return {error:name+' 编辑器已变化，未填写标题'}
  await new Promise(resolve=>setTimeout(resolve,450))
  if(!currentEditor()||!readyForBody()||!insert(body,md,markdown?undefined:template.innerHTML))
    return {error:'标题尚未写入或正文已变化',started:true}
  await new Promise(resolve=>setTimeout(resolve,950))
  if(!currentEditor()||trim(value(title))!==input.title)return {error:name+' 写入后编辑器已变化，请核对原草稿',started:true}
  const result=proof()
  // Compare with what was sent *before* recording a readback digest.
  // Otherwise a lossy paste can agree perfectly with its own later copy.
  const clean=s=>s.replace(/\r\n?/g,'\n').replace(/\n$/,'')
  if(markdown&&clean(result.source).replace(/^\n+|\n+$/g,'')!==clean(md).replace(/^\n+|\n+$/g,''))
    return {error:'写入后 Markdown 正文或代码缩进有变化',started:true}
  if(!markdown){
    // Keep these snapshots only for the current save and reopen. They
    // are never part of a checkpoint, persisted receipt or UI report.
    result.filledTables=cells(body)
    if(input.recordPlan&&template.content.querySelector('table'))result.tablePlan=cells(template.content)
    const code=[...template.content.querySelectorAll('pre')].map(el=>clean(literal(el)))
    if(code.length!==result.code.length||code.some((s,i)=>s!==clean(result.code[i])))
      return {error:'写入后代码块或缩进有变化',started:true}
    // Template fragments have a different base URI from the mounted
    // editor. Compare relative anchors on the same document URL.
    const hrefs=[...template.content.querySelectorAll('a[href]')].map(el=>{
      try{return new URL(el.getAttribute('href'),document.baseURI).href}catch{return el.href}
    })
    if(hrefs.length!==result.links.length||hrefs.some((href,i)=>href!==result.links[i]))
      return {error:'写入后链接数量或地址有变化',started:true}
    const spans=richSpans(template.content)
    if(JSON.stringify(spans.inlineCode)!==JSON.stringify(result.inlineCode))
      return {error:'写入后行内代码的内容或位置有变化',started:true}
    if(JSON.stringify(spans.linkRanges)!==JSON.stringify(result.linkRanges))
      return {error:'写入后链接位置有变化，请核对对应的文字',started:true}
  }
  if(result.title!==input.title||result.text.replace(/\s/g,'')!==expected.replace(/\s/g,''))
    return {error:'写入后'+(result.text?'正文不符':'正文为空')+'（'+(markdown?'Markdown':'富文本')+'，'+result.text.length+'/'+expected.length+'）',started:true}
  if(!markdown&&words(template.content)!==words(body))return {error:'写入后单词之间的空格有变化',started:true}
  return {...result,filled:true,...(picturePlan?{picturePlan}:{})}

  // executeScript serializes postPage without module scope. Keep the shared
  // projection here so both paths use the same edits and link boundaries.
  function project(){
    const template=document.createElement('template')
    template.innerHTML=input.html
    if(template.content.querySelector('script,style,iframe,object,svg,form,input,button,video,audio'))return {error:'请移除帖子中不支持的嵌入内容'}
    // The workbench passes ranges from its Markdown parser. Validate each
    // range against the corresponding rendered image before touching a field.
    // Angle brackets contain parentheses but do not protect Markdown table
    // separators or literal entities. DOM links keep the original address.
    const mdHref=url=>url.replaceAll('|','%7C').replace(/&(?=(?:[a-z]\w{1,31}|#\d{1,7}|#x[\da-f]{1,6});)/gi,'&amp;')
    const parts=[],edits=[],captions=new Map()
    let picturePlan='',offset=0,index=0,htmlFloor=0
    const pictures=template.content.querySelectorAll('img')
    const byMarker=new Map(input.images.map(item=>[item.marker,item]))
    const ranges=input.postPictures||[]
    const mismatch={error:'无法保留配图位置，请检查 Markdown 图片语法'}
    if(pictures.length!==ranges.length)return mismatch
    for(const image of pictures){
      const marker=image.getAttribute('src')
      const record=byMarker.get(marker)
      if(!record)return {error:'帖子配图位置不符'}
      const src=record.source
      const range=ranges[index]
      const alt='配图 '+(++index)
      const note='〔待补'+alt+'〕'
      const link=document.createElement('a')
      link.textContent=alt
      if(src)link.href=src
      // Do not leave a clickable signed original around a private thumbnail,
      // or a nested link around an already converted image.
      const wrapper=image.closest('a')
      const onlyImage=wrapper&&!wrapper.textContent.trim()&&wrapper.querySelectorAll('img').length===1
      const {from,to}=range?.wrapper||range||{}
      // HTML table headers and footers can appear in a different order
      // in the source. Allow a permutation only among consecutive HTML
      // images. Every edit is still checked for overlap in source order.
      if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<(range?.html?htmlFloor:offset)||
        to<=from||to>input.markdown.length||!input.markdown.slice(from,to).includes(marker))return mismatch
      if(range.html){
        const tag=document.createElement('template')
        tag.innerHTML=input.markdown.slice(from,to)
        const node=tag.content.firstChild
        if(range.wrapper||node?.nodeName!=='IMG'||node.nextSibling||node.getAttribute('src')!==marker)return mismatch
      }else{
        // A marker anywhere in a text selection is not an image range.
        // In particular, never replace an HTML cell as a Markdown link.
        if(range.wrapper&&(!Number.isSafeInteger(range.to)||range.from!==from+1||range.to>=to||
          input.markdown[from]!=='['||input.markdown[range.to]!==']'))return mismatch
        const token=input.markdown.slice(range.from,range.to)
        const destination=/\]\(\s*(?:<([^<>\s]+)>|([^<>()\s]+))(?:\s+(?:"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|\((?:[^()\\]|\\[\s\S])*\)))?\s*\)$/.exec(token)
        if(!token.startsWith('![')||!destination||(destination[1]??destination[2])!==marker)return mismatch
      }
      const mdLink=range.html?link.outerHTML:'['+alt+'](<'+mdHref(src||'')+'>)'
      const target=range.wrapper?.href
      const original=target&&target!==src?document.createElement('a'):null
      if(original){
        original.textContent='原图链接'
        original.href=target
      }
      const mixed=wrapper&&!range.wrapper
      let outcome=src?'l':'p'
      if(mixed){
        // A link mixed with text, or an HTML cell with an enclosing link,
        // must not acquire a second, nested anchor or expose a private URL.
        if(!input.publicLinks?.includes(wrapper.getAttribute('href')))return {error:'第 '+index+' 张图带有受限链接，请取消图片外层链接后重试'}
        edits.push({from,to,text:src?alt:note})
        image.replaceWith(document.createTextNode(src?alt:note))
        if(src&&wrapper.href!==link.href){
          // The Markdown parser knows where the outer link ends. Preserve
          // its full caption and append the image link as a sibling. For
          // opaque HTML without this boundary, report just the number.
          const end=range.linkEnd
          if(end===undefined)outcome='t'
          else{
            if(!Number.isSafeInteger(end)||end<=to||end>input.markdown.length||range.html)return mismatch
            const caption=captions.get(wrapper)||{end,links:[]}
            if(caption.end!==end)return mismatch
            link.textContent='查看'+alt
            caption.links.push(' ',link)
            captions.set(wrapper,caption)
            edits.push({from:end,to:end,text:' ['+link.textContent+'](<'+mdHref(src)+'>)'})
          }
        }
      }else{
        edits.push({from,to,text:(src?mdLink:note)+(original?' [原图链接](<'+mdHref(target)+'>)':'')})
        const replacement=src?link:document.createTextNode(note)
        const node=onlyImage?wrapper:image
        if(original)node.replaceWith(replacement,' ',original)
        else node.replaceWith(replacement)
      }
      if(input.recordPlan)picturePlan+=outcome
      offset=Math.max(offset,to)
      if(!range.html)htmlFloor=offset
    }
    for(const [wrapper,caption] of captions)wrapper.after(...caption.links)
    offset=0
    for(const change of edits.sort((a,b)=>a.from-b.from||a.to-b.to)){
      if(change.from<offset)return mismatch
      parts.push(input.markdown.slice(offset,change.from),change.text)
      offset=change.to
    }
    const md=parts.join('')+input.markdown.slice(offset)
    if([...md.matchAll(/linkgoasset[a-f0-9]{32}/g)].some(([marker])=>byMarker.has(marker)))return mismatch
    return {md,template,picturePlan}
  }
}
