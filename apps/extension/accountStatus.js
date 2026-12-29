import {notionStatus} from './notionDraft.js'
import {techSites} from './techSites.mjs'
import {readTechAccount,techAccount} from './techAccount.js'
import {editTab} from './draftTabs.js'

// Only fixed, read-only routes. Never accept a caller-provided URL, open an
// editor, or send an account identifier or response body back to Studio.
const sites={
  ...Object.fromEntries(Object.entries(techSites).map(([key,site])=>[key,[new URL(site.origin).hostname,site.account]])),
  juejin:['juejin.cn','https://api.juejin.cn/user_api/v1/user/get'],
  aliyun:['developer.aliyun.com','/developer/api/my/user/getUser'],
  volcengine:['developer.volcengine.com','/api/fe/v1/user'],
  xiaohongshu:['creator.xiaohongshu.com','/api/galaxy/user/info'],
  baijiahao:['baijiahao.baidu.com','/builder/app/appinfo'],
  toutiao:['mp.toutiao.com','/mp/agw/media/get_media_info'],
  yuque:['www.yuque.com','/api/mine'],
  googledev:['discuss.google.dev','/session/current.json'],
  sohu:['mp.sohu.com','/mpbp/bp/account/list'],
  wechat:['mp.weixin.qq.com'],csdn:['mp.csdn.net'],tencent:['cloud.tencent.com'],
  '51cto':['blog.51cto.com'],infoq:['xie.infoq.cn'],zhihu:['www.zhihu.com','/api/v4/me'],
  douyin:['creator.douyin.com','/aweme/v1/creator/pc/user/info/'],x:['x.com'],weibo:['weibo.com','/ajax/config'],
  huawei:['huaweicloud.atomgit.com'],huaweidev:['developer.huawei.com'],
  reddit:['www.reddit.com'],stackoverflow:['stackoverflow.com'],
  dingtalk:['alidocs.dingtalk.com'],tencentdocs:['docs.qq.com'],
  microsoft:['techcommunity.microsoft.com'],primebot:['dev.primebot.com'],
  bilibili:['member.bilibili.com','https://api.bilibili.com/x/web-interface/nav?build=0&mobi_app=web'],
  netease:['mp.163.com'],oschina:['my.oschina.net','https://apiv1.oschina.net/oschinapi/user/myDetails'],
  feishu:['my.feishu.cn']
}
export const accountPlatforms=[...Object.keys(sites),'notion']
// Volcengine's extension-origin request can see a guest session. Only
// its first-party writer can decide whether distribution needs login.
export const loginChecks=['juejin','aliyun','xiaohongshu']

const valid=id=>typeof id==='number'?id>0:typeof id==='string'&&/^[a-z0-9_-]+$/i.test(id)&&!/^(?:0+|-1|null|undefined|false)$/i.test(id)
const blocked=/访问受限|请求已被拦截|请求过于频繁|操作频繁|请稍后再试|人机验证|安全验证|验证码错误|too many requests|access denied|captcha/i
export function identityStatus(platform,result,details=false){
  if(!result||typeof result!=='object')return 'unknown'
  const message=[result.Message,result.errorMsg,result.err_msg,result.message,result.msg,result.errmsg,result.status_msg].filter(v=>typeof v==='string').join(' ')
  if(blocked.test(message)||[result.code,result.err_no,result.errno,result.status_code].some(code=>[403,429,451].includes(Number(code))))return details?'blocked':'unknown'
  if(/(?:登录|会话|授权).{0,5}(?:过期|失效)|请重新登录|(?:session|login) (?:has )?expired/i.test(message))return 'expired'
  if(/not logged in|login required|未登[录陆]|请先登[录陆]/i.test(message)||
     platform==='aliyun'&&String(result.code)==='40001'||
     platform==='volcengine'&&[result.code,result.err_no].includes(401))return 'out'
  if(Object.hasOwn(techSites,platform)){
    const state=techAccount(platform,result).state
    return state==='blocked'&&!details?'unknown':state
  }
  const d=result.data
  if(platform==='bilibili'&&(Number(result.code)===-101||d?.isLogin===false))return 'out'
  if(platform==='weibo'&&[false,0,'0'].includes(d?.login??result.login))return 'out'
  if(platform==='oschina'&&Number(result.code)===401)return 'out'
  if(['juejin','volcengine'].includes(platform)&&String(d?.user_id)==='0')return 'out'
  if(result.success===false||result.error||Number(result.err_no)||Number(result.errno)||
    Number(result.code)>=400&&Number(result.code)<=599)return 'unknown'
  let id
  switch(platform){
    case 'bilibili':if(d?.isLogin===true)id=d.mid;break
    case 'zhihu':id=result.id;break
    case 'weibo':id=d?.uid||d?.user?.idstr||d?.user?.id||([true,1,'1'].includes(result.login)&&result.uid);break
    case 'oschina':return result.success===true&&/^[1-9]\d{0,19}$/.test(result.result?.userId)?'in':'unknown'
    case 'douyin':{
      if(![0,'0'].includes(result.status_code))return 'unknown'
      const user=result.user_info??result.user??d?.user_info??d?.user??d??result
      return [user?.uid,user?.user_id,user?.uid_str].some(id=>/^[1-9]\d{0,23}$/.test(id))?'in':'unknown'
    }
    case 'aliyun':id=d?.uccId;break
    case 'volcengine':return /^[1-9]\d{0,24}$/.test(d?.user_id)?'in':'unknown'
    case 'juejin':id=d?.user_id;break
    case 'xiaohongshu':id=d?.userId;break
    case 'baijiahao':id=d?.user?.userid;break
    case 'toutiao':id=d?.media?.id||d?.media_id||d?.user?.id||d?.user?.user_id||d?.user_id;break
    case 'yuque':id=d?.id;break
    case 'googledev':id=result.current_user?.id;break
    case 'sohu':return Array.isArray(d?.data)&&d.data.some(g=>Array.isArray(g?.accounts)&&g.accounts.some(a=>valid(a?.id)))?'in':'unknown'
  }
  return valid(id)?'in':'unknown'
}

// Only the opt-in scan retries transient failures. Never retry an explicit
// denial, a rate limit, a redirect or an ambiguous sign-in response.
async function readAccount(url,headers,read,retry,timeout=3500){
  for(let attempt=0;;attempt++){
    try{
      const response=await fetch(url,{headers,credentials:'include',cache:'no-store',redirect:'error',
        signal:AbortSignal.timeout(attempt?timeout/2:timeout)})
      if(response.status===401)return 'out'
      if(response.ok){
        // A partial profile can still be valid JSON. It cannot establish
        // account identity. Respect a wait header even on an HTML gateway.
        if(response.status===206||response.headers?.has?.('content-range')||response.headers?.has?.('retry-after')){
          await response.body?.cancel().catch(()=>{})
          return response.headers?.has?.('retry-after')?'blocked':'unknown'
        }
        return await read(response)
      }
      await response.body?.cancel().catch(()=>{})
      if([403,429,451].includes(response.status)||response.status===567&&new URL(url).hostname==='blog.51cto.com')return 'blocked'
      if(response.headers.has('retry-after'))return 'blocked'
      if(!retry||attempt||![502,503,504].includes(response.status))return 'unknown'
    }catch(error){
      if(error?.name!=='TimeoutError')return 'unknown'
      if(!retry||attempt)return 'timeout'
    }
    await new Promise(resolve=>setTimeout(resolve,200))
  }
}

export async function checkIdentity(platform,retry=false){
  if(!Object.hasOwn(sites,platform))return 'unknown'
  const [host,path]=sites[platform]
  if(!path)return 'unknown'
  try{
    const url=new URL(path,'https://'+host)
    const headers={Accept:'application/json'}
    if(platform==='weibo')headers['X-Requested-With']='XMLHttpRequest'
    if(platform==='sohu'){
      url.searchParams.set('_',String(Date.now()))
      headers['X-Requested-With']='XMLHttpRequest'
    }
    return await readAccount(url.href,headers,async response=>{
      // The Baijiahao writer also receives this fixed callback wrapper.
      // Strip only that wrapper and parse the payload strictly as JSON.
      if(platform==='baijiahao'){
        const raw=(await response.text()).trim().replace(/^bjhdraft\(([\s\S]*)\);?$/,'$1')
        return identityStatus(platform,JSON.parse(raw),true)
      }
      if(Object.hasOwn(techSites,platform)&&typeof response.text==='function'){
        // Match the isolated tab's exact numeric IDs in readTechAccount.
        const profile=JSON.parse(await response.text(),(key,value,context)=>
          typeof value==='number'&&/^(?:id|Id|userId|UserId|blogId)$/.test(key)&&context?.source?
            (/^[1-9]\d{0,23}$/.test(context.source)?context.source:null):value)
        return identityStatus(platform,profile,true)
      }
      return identityStatus(platform,await response.json(),true)
    },retry)
  }catch{return 'unknown'}
}

// Runs in an isolated world on an already open, matching tab only. Do not
// rely on article text (which may itself contain login instructions).
export function visibleAccount(origin,platform,details=false){
  if(location.origin!==origin||!document.body)return 'unknown'
  const visible=el=>el.getClientRects().length&&
    !el.closest('article,[role=article],[contenteditable=true],[aria-hidden=true],[hidden],.rich_media_content,.markdown-body,#content_views,#article_content,.article-info-box,.comment-box')&&
    getComputedStyle(el).visibility==='visible'
  const any=selector=>[...document.querySelectorAll(selector)].some(visible)
  if(platform==='csdn'&&/请进行安全验证|^Security Verification$/i.test(document.title))
    return details?'verification':'unknown'
  if(/请求已被拦截|访问受限|人机验证|安全验证|确认您是真人|just a moment|access denied|too many requests|403 forbidden|captcha/i.test(document.title)||
    any('iframe[src*="/captcha"],.geetest_panel,.verify-captcha-container,#challenge-running')||
    [...document.querySelectorAll('[role=alert],[role=dialog]')].some(el=>visible(el)&&
      /访问受限|安全验证|人机验证|确认您是真人|请求过于频繁/.test(el.textContent)))return details?'blocked':'unknown'
  if(document.readyState==='loading')return 'unknown'
  if(['reddit','stackoverflow','dingtalk','tencentdocs'].includes(platform)){
    const control=re=>[...document.querySelectorAll('button,a,[role=button]')].some(el=>visible(el)&&re.test(el.textContent.trim()))
    const logged={
      reddit:()=>any('header a[href^="/user/"],#expand-user-drawer-button,shreddit-user-drawer,reddit-user-drawer')&&!control(/^(Log in|登录)$/i)||any('button#inner-save-draft-button,shreddit-post-composer'),
      stackoverflow:()=>any('#ask-question-container #post-title-input')||
        [...document.querySelectorAll('header a.my-profile,.s-topbar a[href*="/users/"],[aria-label="Topbar" i] a[href*="/users/"]')]
          .some(link=>visible(link)&&link.origin===origin&&/^\/users\/[1-9]\d*(?:\/|$)/.test(link.pathname)),
      dingtalk:()=>location.pathname.startsWith('/i/desktop')&&control(/^上传$/)&&/我的文档/.test(document.body.innerText||''),
      tencentdocs:()=>location.pathname.startsWith('/desktop')&&any('a[href*="/desktop/mydoc"]')&&control(/^上传$/)
    }[platform]()
    const out=control(/^(Log in|Sign in|立即登录|登录|登录腾讯文档|登录钉钉)$/i)||/^\/(?:users\/)?login(?:\/|$)/.test(location.pathname)
    return logged&&out?'unknown':logged?'in':out?'out':'unknown'
  }
  const markers={
    cnblogs:'cnb-md-editor,.navbar a[href*="signout"],a[href*="/logout"],cnb-post-list',
    modelscope:'header a[href*="/my/"],[class*="header" i] [class*="userAvatar" i],a[href="/my/learn"]',
    aistudio:'.a-s-blog-edit-toolbar-content,.a-s-blog-edit-wrap,[class*="header" i] a[href*="/usercenter"]',
    x:'[data-testid="SideNav_AccountSwitcher_Button"],[data-testid="AppTabBar_Profile_Link"],[data-testid="SideNav_NewTweet_Button"],button[aria-label="Account menu" i],button[aria-label="账号菜单"],button[aria-label="账户菜单"]',
    wechat:'.weui-desktop-account,.weui-desktop-account__info,.weui-desktop-account__nickname',
    csdn:'.toolbar-btn-user .hasAvatar,#csdn-toolbar .hasAvatar,.toolbar-btn-user a[href*="blog.csdn.net/"] img,#csdn-toolbar img[src*="avatar.csdnimg.cn/"],.toolbar-btn-user img[src*="avatar.csdnimg.cn/"],#csdn-toolbar .toolbar-btn-user .toolbar-btn-user-avatar,#csdn-toolbar .toolbar-btn-user img[data-src*="avatar.csdnimg.cn/"]',
    tencent:'.com-header-user img,.com-header-avatar img',
    zhihu:'.AppHeader-profile .Avatar,.AppHeader-userInfo .Avatar,.AppHeader-profile img,.AppHeader-messages,.AppHeader-notifications',
    googledev:'#current-user button,.header-dropdown-toggle.current-user',
    feishu:'.suite-nav-user-avatar,.suite-user-avatar',
    yuque:'.user-menu .avatar,.yuque-navbar-user',
    bilibili:'.user-con .avatar,.header-avatar-wrap .bili-avatar',
    douyin:'[class*="userInfo"] [class*="avatar"],[class*="creatorHeader"] [class*="avatar"] img',
    infoq:'.header-user-avatar,.header-user-info img,[class*="header"] [class*="avatar"] img',
    weibo:'[role=navigation] a[href^="/u/"] img,[class*="woo-header"] a[href^="/u/"]',
    microsoft:'[data-testid="user-menu-button"],button[aria-label="My profile"],.lia-user-navigation .lia-user-avatar,[data-testid="user-dropdown"],[data-testid="user-navigation"],header [aria-label*="user menu" i],header a[href*="/settings/"]',
    huawei:'header [class*="user" i] [class*="avatar" i] img,.user-dropdown img,header a[href*="/notifications"]',
    huaweidev:'.user-center .user-avatar img,.account-info .user-name,header a[href*="/consumer/cn/console/"] img',
    oschina:'.user-bar .user-avatar,.user-info .log-out,header a[href*="/action/user/logout"]',
    '51cto':'.user-nav a[href*="logout"],.user-menu a[href*="logout"],.nav-contant .user .user-alert .login-out,.nav-contant .user .loginout',
    xiaohongshu:'.user .user-avatar,.header .user-name',
    juejin:'.main-header .user-info .avatar,.main-header .user-dropdown'
  }
  const controls='header,nav,aside,[role=banner],[role=navigation],[role=dialog],.header,.navbar,.topbar,.user-menu,.login-panel,#csdn-toolbar,.toolbar-btn-user,.com-header,[class*="sidebar" i],[class*="header" i],[class*="menu" i],[class*="navbar" i],[class*="sider" i],.weui-desktop-layout__side'
  const labels=new Set()
  // In several SPAs account menus are plain divs. Read only short UI labels
  // and exclude post bodies and editor text even when they use heading tags.
  for(const el of document.querySelectorAll(':is('+controls+') :is(button,a,span,div,li,[role=button],[role=menuitem])')){
    const aria=el.getAttribute('aria-label')
    const short=el.childElementCount<=2&&el.textContent.length<=32
    if((!short&&!aria)||!visible(el))continue
    if(short)labels.add(el.textContent.replace(/[\s\uE000-\uF8FF]+/g,' ').trim())
    if(aria&&aria.length<=32)labels.add(aria.trim())
  }
  const matches=re=>[...labels].some(t=>re.test(t))
  const profile=any('header img[src*="avatar" i],#csdn-toolbar img[src*="avatar" i],[class*="header" i] [class*="avatar" i] img,[class*="header" i] img[class*="avatar" i],[role=banner] [class*="avatar" i]')
  const toolbar=profile&&matches(/^(私信|消息|通知|我的主页|个人主页|我的空间|我的创作|我的收藏|个人中心|创作者中心|消息中心|Notifications|My profile)$/i)
  const panels={
    csdn:[/^\/(?:new|mp_blog|console)(?:\/|$)/,['内容管理','数据中心','我的文章','创作收益','粉丝管理','收益管理','博客设置']],
    wechat:[/^\/cgi-bin\//,['内容管理','草稿箱','发表记录','用户管理','素材库','新的创作']],
    douyin:[/^\/creator-micro\//,['作品管理','内容管理','互动管理','粉丝管理','数据中心','发布作品','数据分析']],
    baijiahao:[/^\/builder\/rc\//,['内容管理','作品管理','数据分析','收益管理','账号设置','粉丝管理','我的收益']],
    netease:[/^\/subscribe_v4\//,['内容管理','数据统计','收益管理','账号管理','我的收益','发文管理','数据分析','作品管理','粉丝管理']],
    sohu:[/^\/mpfe\//,['内容管理','数据分析','收益管理','账号管理','我的收益','粉丝管理','账号设置','我的作品']],
    '51cto':[/^\/creative-center\//,['文章管理','数据中心','收益管理','我的文章','创作中心','内容管理']],
    weibo:[/^\//,['我的主页','我的收藏','我的关注','我的粉丝','我的赞','我的消息']],
    yuque:[/^\/dashboard(?:\/|$)/,['我的知识库','我的小记','我的收藏','我的团队','我的空间']],
    huawei:[/^\//,['个人中心','我的主页','我的创作','我的收藏','我的消息','我的博客']],
    huaweidev:[/^\/consumer\//,['我的博客','我的文章','我的主页','我的收藏','我的消息','我的评论']],
    microsoft:[/^\//,['My Settings','My Profile','My Messages','My Subscriptions','My Notifications']],
    bilibili:[/^\/platform\//,['稿件管理','内容管理','数据中心','收益管理','粉丝管理','互动管理']],
    feishu:[/^\/drive\/home/,['我的文件夹','我的空间','共享空间','最近访问','云盘','上传']]
  }
  const panel=panels[platform]
  const personalPanel=panel&&(platform!=='csdn'||origin==='https://mp.csdn.net')&&
    panel[0].test(location.pathname)&&panel[1].filter(label=>labels.has(label)).length>=2
  // Tencent Cloud also shows author links throughout the feed. Only the
  // personal dashboard has both the creator entry and "个人中心".
  const tencentPanel=platform==='tencent'&&
    [...document.querySelectorAll('a[href*="/developer/creator"]')].some(el=>visible(el)&&
      el.origin===origin&&/^\/developer\/creator\/?$/.test(el.pathname)&&el.textContent.trim()==='创作中心')&&
    [...document.querySelectorAll('a[href*="/developer/user/"]')].some(el=>visible(el)&&
      el.origin===origin&&/^\/developer\/user\/\d+\/?$/.test(el.pathname)&&el.textContent.trim()==='个人中心')
  const wechatPanel=platform==='wechat'&&location.pathname.startsWith('/cgi-bin/')&&
    any('.weui-desktop-layout,.weui-desktop-menu,.weui-desktop-head,.weui-desktop-layout__side')&&
    /内容管理|草稿箱|新的创作|发表记录|用户管理|账号详情|公众号设置/.test(document.body.innerText||'')
  // The AtomGit header pairs a creator link with a button containing a
  // named avatar. The public feed also has a creator link and author images.
  const cloudMenu=platform==='huawei'&&[...document.querySelectorAll('a[href]')].some(link=>{
    if(link.origin!==origin||!/^\/creator\/?$/.test(link.pathname)||!visible(link))return false
    const bar=link.closest('header,nav,[role=banner]')||link.parentElement
    if(!bar||bar===document.body)return false
    return [...bar.querySelectorAll('button img[alt],[role=button] img[alt]')].some(img=>
      visible(img)&&img.alt.trim()&&!/^(avatar|logo|头像|登录|注册)$/i.test(img.alt.trim()))
  })
  // X also renders an icon-only rail with no profile test id. Require a
  // combination of private destinations in the same navigation region.
  const xSidebar=platform==='x'&&origin==='https://x.com'&&(
    any('a#sidebar-compose-post[href$="/compose/post"]')&&any('a[href="/notifications"],a[href="https://x.com/notifications"]')||
    [...document.querySelectorAll('nav,[role=navigation],header,[role=banner]')].some(nav=>{
      const paths=new Set([...nav.querySelectorAll('a[href]')].filter(a=>a.origin===origin&&visible(a)).map(a=>a.pathname))
      return paths.has('/notifications')&&paths.has('/home')&&
        ['/messages','/i/bookmarks','/compose/post','/i/chat'].some(path=>paths.has(path))
    }))
  const weiboMenu=platform==='weibo'&&origin==='https://weibo.com'&&
    any('a[href="/at/weibo"],a[href="https://weibo.com/at/weibo"]')&&
    any('a img[alt="profile" i]')&&any('button[title="发微博"],[aria-label="发微博"],[title="设置"],[aria-label="设置"]')
  // OSChina mounts the personal menu only on hover. In its closed state
  // the notification link and round avatar sit together after search.
  function oscMenu(){
    if(platform!=='oschina'||origin!=='https://my.oschina.net')return false
    const personal=[...document.querySelectorAll('a[href]')].some(link=>link.origin===origin&&
      /^\/u\/\d+\/?$/.test(link.pathname)&&link.textContent.trim()==='个人中心'&&visible(link))
    if(personal&&[...document.querySelectorAll('a,button')].some(el=>el.textContent.trim()==='退出登录'&&visible(el)))return true
    if(location.pathname!=='/')return false
    const search=[...document.querySelectorAll('input[placeholder*="搜索"],input[type=search]')].find(visible)
    if(!search)return false
    // The avatar can be a CSS background and the bell an empty anchor
    // with an icon font. Scope both to the first nav group after search.
    const items=[...document.querySelectorAll('a,button,[role=button],img,[class*="avatar" i],[class*="portrait" i],[style*="background"]')]
    const rect=search.getBoundingClientRect()
    const afterSearch=items.filter(el=>{
      if(!(search.compareDocumentPosition(el)&4)||!visible(el))return false
      const r=el.getBoundingClientRect()
      return r.left>=rect.left&&r.top<rect.bottom&&r.bottom>rect.top
    })
    const bell=afterSearch.find(el=>el.matches('a,button,[role=button]')&&/^\d*\+?$/.test(el.textContent.trim()))
    if(!bell)return false
    return afterSearch.some(el=>{
      if(!(bell.compareDocumentPosition(el)&4)||bell.contains(el))return false
      const r=el.getBoundingClientRect()
      if(r.width<20||r.width>72||Math.abs(r.width-r.height)>4)return false
      const style=getComputedStyle(el)
      return (parseFloat(style.borderTopLeftRadius)>=10||/avatar|portrait/i.test(el.className))&&
        (!!el.querySelector('img[src]')||el.matches('img[src]')||style.backgroundImage.startsWith('url('))
    })
  }
  // The landing page of Feishu and the Sohu portal render some controls
  // as plain text inside grouped divs. Match exact labels in combination.
  const hasTexts=(...texts)=>{
    const needed=new Set(texts)
    const walker=document.createTreeWalker(document.body,4 /* SHOW_TEXT */)
    while(walker.nextNode()){
      const text=walker.currentNode.nodeValue.trim()
      if(!needed.has(text))continue
      const el=walker.currentNode.parentElement
      if(!el||el.closest('script,style,template,noscript,tr,[role=row],[data-obj-token],[data-node-token]')||!visible(el))continue
      needed.delete(text)
      if(!needed.size)return true
    }
    return false
  }
  const driveHome=platform==='feishu'&&/^\/drive\/home\/?$/.test(location.pathname)&&
    hasTexts('我的文档库','上传','上传本地文件','新建文档开始协作')
  // These dashboard filters can be plain text with no semantic menu.
  // Limit them to the management routes so article text cannot qualify.
  const baijiahaoPanel=platform==='baijiahao'&&/^\/builder\/rc\/content\/?$/.test(location.pathname)&&
    hasTexts('已发布','待发布','未通过','已撤回','草稿')
  // The new Douyin navigation is a role=menu tree outside header/aside.
  // Require the creator controls together, not a generic "发布" button.
  const douyinPanel=platform==='douyin'&&/^\/creator-micro\/home\/?$/.test(location.pathname)&&(
    ['content','data-center','cash'].every(key=>any('#douyin-creator-master-menu-nav-'+key))&&
      hasTexts('内容管理','数据中心','收入变现')||
    hasTexts('作品管理','互动管理','数据中心')||hasTexts('内容管理','互动管理','数据中心'))
  const sohuGuest=platform==='sohu'&&location.pathname==='/'&&hasTexts('登录','登录/注册','平台公告')
  const csdnMenu=platform==='csdn'&&any('#csdn-toolbar .toolbar-btn-user')&&
    any('#csdn-toolbar a[href*="msg.csdn.net"],#csdn-toolbar .toolbar-btn-msg')&&
    any('#csdn-toolbar .toolbar-btn-user img[src],#csdn-toolbar .toolbar-btn-user a[href^="https://blog.csdn.net/"]')
  // The Weibo article editor already carries the same signed-in config
  // used by columnPage. Read it only if the author has this page open.
  const weiboEditor=platform==='weibo'&&origin==='https://card.weibo.com'&&location.pathname==='/article/v5/editor'&&
    [...document.scripts].some(script=>{
      if(script.src||script.closest('article,[contenteditable=true]'))return false
      const config=script.textContent.match(/config\s*:\s*JSON\.parse\('((?:\\.|[^'\\])*)'\)/)?.[1]
      if(!config)return false
      try{return /^[1-9]\d{0,23}$/.test(JSON.parse(config.replace(/\\"/g,'"')).uid)}catch{return false}
    })
  const yes=csdnMenu||toolbar||personalPanel||tencentPanel||wechatPanel||cloudMenu||xSidebar||weiboMenu||weiboEditor||driveHome||baijiahaoPanel||douyinPanel||oscMenu()||matches(/^(退出登录|退出账号|注销登录|log out|sign out|草稿箱|我的草稿|我的账号|账号设置|我的消息|个人设置|我的私信)$/i)||
    any('header a[href*="/logout"],nav a[href*="/logout"],header .user-avatar img,header .user-info .avatar')||
    !!(markers[platform]&&any(markers[platform]))||
    platform==='feishu'&&location.pathname.startsWith('/drive/home')&&any('[class*="avatar" i] img')&&
      [...document.querySelectorAll('button,[role=button]')].some(el=>visible(el)&&el.textContent.trim()==='上传')||
    platform==='infoq'&&/^\/draftbox\/?$/.test(location.pathname)&&
      [...document.querySelectorAll('a,button,span,div,h1,h2,h3')].some(el=>el.childElementCount<4&&
        /^(草稿箱\s*[(（]\s*\d+\s*[）)]|暂无草稿|草稿箱为空|暂时没有草稿|还没有草稿)$/.test(el.textContent.trim())&&visible(el))
  const loginLabels={
    wechat:/^(扫码登录|扫描二维码登录|使用微信扫一扫|登录公众号|账号登录|微信扫码登录|公众号登录)$/,
    weibo:/^(登录\s*[/或]\s*注册|扫码登录|登录微博|账号登录)$/,
    sohu:/^(登录\s*[/或]\s*注册|登录搜狐号|扫码登录|验证码登录|账号登录|密码登录)$/,
    netease:/^(登录网易号|扫码登录|验证码登录|账号登录|密码登录)$/,
    microsoft:/^Sign in$/i,
    x:/^(Sign in|Log in|登录)$/i
  }
  const signIn=loginLabels[platform]&&[...document.querySelectorAll('h1,h2,h3,button,span,a,[role=button],.login-box div,.login-form div')].some(el=>
    el.childElementCount<=1&&el.textContent.length<32&&loginLabels[platform].test(el.textContent.trim())&&visible(el))
  const loginPair=['huaweidev','huawei','sohu','oschina','weibo','netease'].includes(platform)&&
    [...document.querySelectorAll('a,button,[role=button]')].some(el=>{
      if(!/^登[录陆]$/.test(el.textContent.trim())||!visible(el))return false
      const box=el.closest('ul,header,nav,[role=banner]')||el.parentElement
      return box&&[...box.querySelectorAll('a,button,[role=button]')].some(other=>other.textContent.trim()==='注册'&&visible(other))
    })
  const no=matches(/^(登录|立即登录|登录\s*[/或]\s*注册|登录帐号|sign in|log in)$/i)||signIn||loginPair||sohuGuest||
    any('input[autocomplete=current-password],.login__qrcode,#loginForm,.login__panel,.login__type__container,.login__account,[data-testid=loginButton]')||
    platform==='wechat'&&location.pathname==='/'&&[...document.querySelectorAll('h1,h2,h3,button,span,div')].some(el=>
      !el.childElementCount&&/^(扫码登录|扫描二维码登录|使用微信扫一扫|登录公众号|账号登录)$/.test(el.textContent.trim())&&visible(el))||
    /\/(?:login|signin|newlogin)(?:\/|$)/i.test(location.pathname)||
    platform==='douyin'&&[...document.querySelectorAll('button,[role=button]')].some(el=>visible(el)&&/^登录后使用丰富的作品体裁|^登录并使用AI/.test(el.textContent.trim()))
  if([...document.querySelectorAll('[role=alert],[role=dialog]')].some(el=>
    visible(el)&&/(登录|会话)(状态|信息)?已?(过期|失效)|请重新登录/.test(el.textContent)))return 'expired'
  if(yes&&no)return details?'conflict':'unknown'
  return yes?'in':no?'out':'unknown'
}

function siteOrigins(platform){
  const [host]=sites[platform]
  const origins=['https://'+host]
  if(platform==='csdn')return [...origins,'https://www.csdn.net','https://blog.csdn.net','https://editor.csdn.net']
  const alternate={tencent:'developer.cloud.tencent.com',zhihu:'zhuanlan.zhihu.com',weibo:'card.weibo.com'}
  if(alternate[platform])origins.push('https://'+alternate[platform])
  return origins
}

async function tabStatus(platform,openTabs){
  const origins=siteOrigins(platform)
  const tabs=openTabs??await chrome.tabs.query({url:origins.map(origin=>origin+'/*')})
  const current=tabs.filter(t=>!t.discarded&&['complete','loading'].includes(t.status)&&t.id!=null&&!t.pendingUrl&&
    !(platform==='csdn'&&/^https:\/\/editor\.csdn\.net\/?(?:[?#]|$)/.test(t.url)))
    .sort((a,b)=>(b.lastAccessed||0)-(a.lastAccessed||0)).slice(0,3)
  if(!current.length)return
  // A frozen tab must not consume the entire scan budget for its siblings.
  const inspect=async tab=>{
    const origin=origins.find(o=>tab.url?.startsWith(o+'/'))
    if(!origin)return
    const state=await probeTab(tab.id,visibleAccount,[origin,platform,true],performance.now()+600)
    return tab.status==='loading'&&state==='out'?'loading':state
  }
  const states=await Promise.all(current.map(inspect))
  const settling=state=>state==='loading'||state==='unknown'||state==='out'&&['csdn','infoq','x'].includes(platform)
  if(states.some(settling)&&!states.some(s=>s==='verification'||s==='blocked')){
    // Give the site one render pass. Never navigate or reload the user's page.
    await wait(states.includes('out')?500:350)
    await Promise.all(current.map(async(tab,i)=>{
      if(settling(states[i]))states[i]=await inspect(tab)
    }))
  }
  const known=new Set(states.filter(s=>['in','out','expired'].includes(s)))
  if(known.size>1||states.includes('conflict'))return 'conflict'
  if(known.size)return [...known][0]
  if(states.includes('verification'))return 'verification'
  if(states.includes('blocked'))return 'blocked'
  return states.includes('unknown')?'unrecognized':'unknown'
}

// When the user switched directly to an existing site, re-read visible UI
// without issuing another network scan or exposing tab URLs to Studio.
export async function openAccountStates(ids){
  const wanted=accountPlatforms.filter(id=>id!=='notion'&&Array.isArray(ids)&&ids.includes(id))
  if(!wanted.length)return {}
  const tabs=await chrome.tabs.query({url:wanted.flatMap(id=>siteOrigins(id).map(o=>o+'/*'))})
  const updates={}
  await Promise.all(wanted.map(async id=>{
    const matching=tabs.filter(t=>siteOrigins(id).some(origin=>t.url?.startsWith(origin+'/')))
    if(!matching.length)return
    const state=await tabStatus(id,matching)
    if(['in','out','expired'].includes(state))updates[id]=state
  }))
  return updates
}

// For sites without a dedicated JSON route, a server-rendered sign-in
// panel or account menu can still be inspected without creating a tab.
// A JS shell, challenge, redirect or a plain HTTP 200 proves nothing.
const dashboard={tencent:'/developer',feishu:'/drive/home/',infoq:'/draftbox',
  bilibili:'/platform/home',netease:'/subscribe_v4/index.html'}

// A separate user action, never part of a quick scan or a delivery. These
// landing pages load the account menu client-side. No composer or sign-in URL.
const reviewPaths={
  ...Object.fromEntries(Object.entries(techSites).map(([key,site])=>[key,site.home])),
  reddit:'/',stackoverflow:'/',dingtalk:'/i/desktop/my-space',tencentdocs:'/desktop/',
  csdn:'/', infoq:'/draftbox', douyin:'/creator-micro/home', baijiahao:'/builder/rc/content',
  wechat:'/', '51cto':'/', x:'/home', weibo:'/', huawei:'/', huaweidev:'/', yuque:'/dashboard',
  microsoft:'/', sohu:'/mpfe/v4/contentManagement/news', netease:dashboard.netease,volcengine:'/',
  oschina:'/', feishu:dashboard.feishu, tencent:dashboard.tencent
}
export const reviewPlatforms=Object.keys(reviewPaths)
const reviewing=new Map()

// Same first-party read as the OSChina writer, but only return a state.
async function oscAccount(timeout=4000){
  if(location.origin!=='https://my.oschina.net')return 'unknown'
  try{
    const response=await fetch('https://apiv1.oschina.net/oschinapi/user/myDetails',{
      credentials:'include',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(timeout)})
    if(response.status===401)return 'out'
    if([502,503,504].includes(response.status)&&!response.headers.has('retry-after'))return 'transient'
    if(!response.ok)return 'unknown'
    const data=await response.json()
    if([403,429].includes(Number(data.code))||/访问受限|安全验证|操作频繁|人机验证/.test(data.message))return 'unknown'
    if(/登录过期|登录失效|请重新登录/.test(data.message))return 'expired'
    if(data.success&&/^[1-9]\d{0,19}$/.test(data.result?.userId))return 'in'
    if(Number(data.code)===401||/未登录|尚未登录|请登录|请先登录/.test(data.message))return 'out'
  }catch(error){
    if(error?.name==='TimeoutError')return 'transient'
  }
  return 'unknown'
}

// Read the same fixed, first-party endpoint as the Baijiahao writer, in
// the dashboard's own context. Keep the account payload inside the tab.
async function baijiahaoAccount(){
  if(location.origin!=='https://baijiahao.baidu.com'||!location.pathname.startsWith('/builder/rc/'))return 'unknown'
  try{
    const response=await fetch('/builder/app/appinfo',{credentials:'same-origin',redirect:'error',
      cache:'no-store',signal:AbortSignal.timeout(3000)})
    if(response.status===401)return 'out'
    if(!response.ok)return 'unknown'
    const raw=(await response.text()).trim().replace(/^bjhdraft\(([\s\S]*)\);?$/,'$1')
    const result=JSON.parse(raw)
    if([403,429].includes(Number(result.errno))||/安全验证|访问受限|操作频繁/.test(result.errmsg))return 'unknown'
    if(/登录失效|登录过期|请重新登录/.test(result.errmsg))return 'expired'
    if(/未登录|请先登录/.test(result.errmsg))return 'out'
    if(Number(result.errno??0)===0&&result.errmsg==='success'&&/^[1-9]\d{0,19}$/.test(result.data?.user?.userid))return 'in'
  }catch{}
  return 'unknown'
}

// Some services only attach their session in the first-party dashboard.
// This runs in an isolated world and returns a state, never a profile. A
// guest response during site initialization is not a confirmed logout.
async function dashboardIdentity(platform){
  let path
  const headers={Accept:'application/json'}
  if(platform==='volcengine'&&location.origin==='https://developer.volcengine.com'&&location.pathname==='/'){
    path='/api/fe/v1/user'
  }else if(platform==='douyin'&&location.origin==='https://creator.douyin.com'&&/^\/creator-micro\/home\/?$/.test(location.pathname)){
    path='/aweme/v1/creator/pc/user/info/'
  }else if(platform==='yuque'&&location.origin==='https://www.yuque.com'&&/^\/dashboard(?:\/|$)/.test(location.pathname)){
    path='/api/mine'
  }else if(platform==='sohu'&&location.origin==='https://mp.sohu.com'&&location.pathname.startsWith('/mpfe/')){
    path='/mpbp/bp/account/list?_='+Date.now()
    headers['X-Requested-With']='XMLHttpRequest'
  }else return 'unknown'
  try{
    const res=await fetch(location.origin+path,{credentials:'same-origin',redirect:'error',cache:'no-store',
      headers,signal:AbortSignal.timeout(3000)})
    if([403,429,451].includes(res.status)||res.headers.has('retry-after'))return 'blocked'
    if(platform==='volcengine'&&res.status===401)return 'out'
    if(!res.ok)return 'unknown'
    const body=await res.json()
    const message=[body.msg,body.message,body.errmsg,body.status_msg,body.data?.message].join(' ')
    if([body.code,body.status_code,body.errno].some(code=>[403,429,451].includes(Number(code)))||
      /人机验证|安全验证|访问受限|操作频繁|请求过于频繁|captcha|too many requests/i.test(message))return 'blocked'
    if(/登录过期|登录失效|请重新登录|session expired/i.test(message))return 'expired'
    if(platform==='volcengine'&&(Number(body.code)===401||Number(body.err_no)===401))return 'out'
    if(body.error||body.success===false||Number(body.errno)||Number(body.code)>=400&&Number(body.code)<=599||
      /未登录|请先登录|登录后|login required/i.test(message))return 'unknown'
    const valid=id=>/^[1-9]\d{0,23}$/.test(id)
    const d=body.data
    if(platform==='volcengine'&&[0,'0'].includes(body.err_no)){
      if(String(d?.user_id)==='0')return 'out'
      if(/^[1-9]\d{0,24}$/.test(d?.user_id))return 'in'
    }
    if(platform==='douyin'&&[0,'0'].includes(body.status_code)){
      const user=body.user_info??body.user??d?.user_info??d?.user??d??body
      if([user?.uid,user?.user_id,user?.uid_str].some(valid))return 'in'
    }
    if(platform==='yuque'&&valid(d?.id))return 'in'
    if(platform==='sohu'&&Array.isArray(d?.data)&&d.data.some(group=>
      Array.isArray(group?.accounts)&&group.accounts.some(account=>valid(account?.id))))return 'in'
  }catch{/* The dashboard can still finish mounting its account menu. */}
  return 'unknown'
}

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function probeTab(tabId,func,args,deadline){
  let timer
  try{
    const result=await Promise.race([
      chrome.scripting.executeScript({target:{tabId},injectImmediately:true,func,args,
        world:func===oscAccount?'MAIN':'ISOLATED'}),
      new Promise(resolve=>{timer=setTimeout(resolve,Math.max(0,deadline-performance.now()))})
    ])
    return result?.[0]?.result
  }catch{
    // A server redirect or SPA reload can replace the document mid-read.
    return undefined
  }finally{clearTimeout(timer)}
}
async function inspectDashboard(platform,windowId){
  const origin='https://'+sites[platform][0]
  const url=origin+reviewPaths[platform]
  const tab=await editTab(()=>chrome.tabs.create({url,windowId,active:false}))
  let owned=true
  const selected=event=>{if(event.tabId===tab.id)owned=false}
  chrome.tabs.onActivated.addListener(selected)
  const deadline=performance.now()+15000
  let previous,previousDocument,firstSeen,loaded=false,attempted=false
  let oscReads=0,oscRetryAt=0
  let guestSince
  try{
    while(owned&&performance.now()<deadline){
      const current=await chrome.tabs.get(tab.id)
      if(current.active||current.pinned||current.windowId!==windowId){
        owned=false
        return {status:'unknown'}
      }
      // Images and analytics can keep the tab "loading" long after the
      // account menu is interactive. Inspect only a committed first-party URL.
      if(!current.pendingUrl&&current.url!=='about:blank'&&(current.url||current.status==='complete')){
        if(!current.url||new URL(current.url).origin!==origin)return {status:'unknown',reason:'redirect'}
        if(current.url!==previousDocument){
          previousDocument=current.url
          previous=undefined
          guestSince=undefined
          loaded=false
        }
        const state=await probeTab(tab.id,visibleAccount,[origin,platform,true],deadline)
        if(!owned)return {status:'unknown'}
        if(state!==undefined)loaded=true
        if(state==='blocked')return {status:'unknown',reason:'blocked'}
        if(state==='verification')return {status:'unknown',reason:'verification'}
        if(Object.hasOwn(techSites,platform)&&!attempted&&state!=='in'&&
          (current.status==='complete'||performance.now()>deadline-11000)){
          attempted=true
          const reply=await probeTab(tab.id,readTechAccount,[techSites[platform]],deadline)
          if(!owned)return {status:'unknown'}
          if([403,429,451].includes(reply?.status))return {status:'unknown',reason:'blocked'}
          const checked=reply?.expired?'expired':reply?.status===401?'out':identityStatus(platform,reply?.account,true)
          if(checked==='in'||checked==='expired')return {status:checked}
          if(checked==='out'&&state==='unknown')return {status:'out'}
        }
        if(platform==='volcengine'&&!attempted&&new URL(current.url).pathname==='/'&&
          (current.status==='complete'||performance.now()>deadline-11000)){
          // The public header can show a login button during an SSO handoff.
          // Confirm a guest twice in the community's own session.
          if(guestSince!==undefined&&performance.now()-guestSince<2400){await wait(450);continue}
          const account=await probeTab(tab.id,dashboardIdentity,[platform],deadline)
          if(!owned)return {status:'unknown'}
          if(account==='blocked')return {status:'unknown',reason:'blocked'}
          if(account==='in'||account==='expired')return {status:account}
          if(account==='out'){
            if(guestSince!==undefined)return state==='in'?{status:'unknown',reason:'conflict'}:{status:'out'}
            guestSince=performance.now()
            continue
          }
          attempted=true
        }
        if(['baijiahao','douyin','sohu','yuque'].includes(platform)&&state==='unknown'&&!attempted&&
          (current.status==='complete'||performance.now()>deadline-11000)){
          attempted=true
          const account=platform==='baijiahao'?await probeTab(tab.id,baijiahaoAccount,[],deadline):
            await probeTab(tab.id,dashboardIdentity,[platform],deadline)
          if(!owned)return {status:'unknown'}
          if(account==='blocked')return {status:'unknown',reason:'blocked'}
          if(['in','out','expired'].includes(account))return {status:account}
        }
        if(platform==='oschina'&&state&&state!=='expired'&&oscReads<2&&performance.now()>=oscRetryAt&&
          (current.status==='complete'||performance.now()>deadline-11000)){
          // Re-inspect the dashboard before a second read: a navigation,
          // challenge or a user selecting this tab must stop the retry.
          const remaining=Math.floor(deadline-performance.now())
          if(remaining>500){
            oscReads++
            const account=await probeTab(tab.id,oscAccount,[Math.min(4000,remaining)],deadline)
            if(!owned)return {status:'unknown'}
            if(['in','out','expired'].includes(account))return {status:account}
            oscRetryAt=account==='transient'||account===undefined?performance.now()+400:Infinity
          }
        }
        // Count stability from the first matching observation on this URL,
        // not from tab creation. A slow network must not shorten the grace period.
        if(state==='expired')return {status:state}
        if(previous!==state)firstSeen=performance.now()
        else if(state==='in'||state==='out'&&performance.now()-firstSeen>=2600)return {status:state}
        previous=state
      }else previous=undefined
      await wait(450)
    }
    return {status:'unknown',reason:previous==='conflict'?'conflict':loaded?'unrecognized':'timeout'}
  }finally{
    try{
      if(owned)await editTab(async()=>{
        const current=await chrome.tabs.get(tab.id)
        if(owned&&!current.active&&!current.pinned&&current.windowId===windowId)await chrome.tabs.remove(tab.id)
      })
    }catch{}finally{chrome.tabs.onActivated.removeListener(selected)}
  }
}

export async function reviewAccount(platform,windowId){
  if(!reviewPlatforms.includes(platform)||!Number.isInteger(windowId)||windowId<0)return {status:'unknown'}
  const key=windowId+'-'+platform
  if(reviewing.has(key))return reviewing.get(key)
  if(reviewing.size>=2)return {status:'unknown'}
  const pending=inspectDashboard(platform,windowId).catch(()=>({status:'unknown'})).finally(()=>reviewing.delete(key))
  reviewing.set(key,pending)
  return pending
}
// Read only a platform's own session block, never authors in feeds. Server
// templates can contain both versions of a menu; no site script is evaluated.
function sessionBlock(platform,source){
  if(platform==='51cto'){
    const session=source.match(/<script>\s*var userId="(\d*)";\s*var uid="(\d*)";\s*var user_id="(\d*)";\s*var isLogin=([01]);/)
    if(!session)return
    const ids=session.slice(1,4).filter(id=>/^[1-9]\d*$/.test(id))
    if(session[4]==='1'&&ids.length)return 'in'
    if(session[4]==='0'&&!ids.length)return 'out'
    return 'unknown'
  }
  const key={tencent:'__NEXT_DATA__',primebot:'qyUserData'}[platform]
  if(!key)return
  for(const [,attrs,json] of source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)){
    if(attrs.match(/\sid=["']([^"']+)["']/i)?.[1]!==key||!/\stype=["']application\/json["']/i.test(attrs))continue
    try{
      const data=JSON.parse(json)
      if(platform==='primebot')return valid(data?.userId)?'in':data===null?'out':'unknown'
      const session=data?.props?.pageProps?.session
      if(session?.isQCommunityLogined===true&&session.isLogined!==false)return 'in'
      if(session?.isQCommunityLogined===false&&session.isLogined===false&&session.isQCloudLogined===false)return 'out'
    }catch{/* Ignore partial or changed payloads. */}
  }
}

export function headerStatus(platform,source,details=false){
  const html=source.replace(/<!--[\s\S]*?(?:-->|$)|<(style|template|noscript|article)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,'')
  const page=html.replace(/<script\b[^>]*>[\s\S]*?(?:<\/script\s*>|$)/gi,'')
  const title=page.match(/<title\b[^>]*>([^<]*)/i)?.[1]||''
  if(platform==='csdn'&&/请进行安全验证|Security Verification/i.test(title))return details?'verification':'unknown'
  if(blocked.test(title)||/just a moment|确认您是真人|403 forbidden/i.test(title)||/id=["']challenge-running["']/i.test(page))return details?'blocked':'unknown'
  const headers=(page.match(/<(?:header|nav)\b[^>]*>[\s\S]*?<\/(?:header|nav)\s*>/gi)||[]).join(' ')
  const session=sessionBlock(platform,html)
  const stackUser=platform==='stackoverflow'&&/<nav\b[^>]*aria-label=["']Topbar["']/i.test(headers)&&
    /<a\b[^>]*\shref=["'](?:https:\/\/stackoverflow\.com)?\/users\/[1-9]\d*(?:\/|["'])/i.test(headers)&&
    /<a\b[^>]*\shref=["']https:\/\/stackexchange\.com\/users\/inbox\b/i.test(headers)
  const yes=stackUser||session==='in'||/<(?:a|button)\b[^>]*>\s*(?:退出登录|退出账号|log out|sign out)\s*<\//i.test(headers)||
    platform==='wechat'&&/class=["'][^"']*weui-desktop-account__nickname\b/.test(page)
  const no=session==='out'||/<(?:a|button)\b[^>]*>\s*(?:登录|立即登录|登录\s*\/\s*注册|sign in|log in)\s*<\//i.test(headers)||
    platform==='wechat'&&/(?:class=["'][^"']*login__(?:qrcode|panel|type__container)\b|id=["']loginForm["'])/.test(page)
  if(yes&&no)return details?'conflict':'unknown'
  if(yes||no)return yes?'in':'out'
  // These shells render the account menu only after the site starts. A
  // successful response by itself never means the user is signed in.
  const mount={csdn:'appMain',infoq:'app',x:'react-root'}[platform]
  if(details&&mount&&[...page.matchAll(/<div\b[^>]*\sid=["']([^"']+)["']/gi)].some(match=>match[1]===mount))return 'dynamic'
  return 'unknown'
}

async function readDashboard(platform,response){
  const reader=response.body?.getReader()
  if(!reader)return 'unknown'
  try{
    if(!/^text\/html\b/i.test(response.headers.get('content-type')||''))return 'unknown'
    const decoder=new TextDecoder()
    let source=''
    // 51CTO puts its account flags after the feed, beyond the first 256 KiB.
    const limit=platform==='51cto'||platform==='tencent'?524288:262144
    while(source.length<limit){
      const {done,value}=await reader.read()
      if(done)break
      source+=decoder.decode(value.subarray(0,limit-source.length),{stream:true})
    }
    return headerStatus(platform,source,true)
  }finally{reader.cancel().catch(()=>{})}
}

const checking=new Map()
async function inspectAccount(platform){
  if(platform==='notion')return notionStatus()
  if(typeof platform!=='string'||!Object.hasOwn(sites,platform))return 'unknown'
  if(checking.has(platform))return checking.get(platform)
  const pending=checkIdentity(platform,true).then(async state=>{
    if(['in','out','expired'].includes(state)&&!(state==='out'&&(platform==='volcengine'||Object.hasOwn(techSites,platform))))return state
    let timer
    try{
      const [host,path]=sites[platform]
      const tab=await Promise.race([tabStatus(platform),new Promise(resolve=>{
        timer=setTimeout(()=>resolve('unknown'),1800)
      })])
      if(tab&&tab!=='unrecognized'&&tab!=='unknown')return tab
      if(platform==='volcengine'&&state==='out')return 'unknown'
      if(path)return state
      if(tab==='unknown')return 'unknown'
      const timeout=platform==='51cto'||platform==='tencent'?5000:3500
      const dashboardState=await readAccount('https://'+host+(dashboard[platform]||'/'),{},response=>readDashboard(platform,response),true,timeout)
      // An open app with an incomplete menu can show a public welcome page.
      return tab&&dashboardState==='out'?'unknown':dashboardState
    }catch{return 'unknown'}finally{clearTimeout(timer)}
  }).finally(()=>checking.delete(platform))
  checking.set(platform,pending)
  return pending
}

export async function accountStatus(platform,details=false){
  const state=await inspectAccount(platform)
  if(['in','out','expired','verification'].includes(state))return state
  return details&&['dynamic','blocked','conflict','timeout'].includes(state)?state:'unknown'
}
