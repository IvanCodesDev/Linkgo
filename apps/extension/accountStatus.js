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
// Aliyun, Xiaohongshu and Volcengine can show a guest session outside
// their site. Each writer already checks its own account before editing.
// Only use a worker preflight when it shares the actual delivery session.
export const loginChecks=['juejin']

const valid=id=>typeof id==='number'?Number.isInteger(id)&&id>0:
  typeof id==='string'&&/^[a-z0-9_-]{1,128}$/i.test(id)&&!/^(?:0+|-\d+|null|undefined|true|false|guest|anonymous|nan|infinity)$/i.test(id)
const blocked=/访问受限|请求已被拦截|请求过于频繁|操作频繁|请稍后再试|人机验证|安全验证|验证码错误|too many requests|access denied|captcha/i
export function identityStatus(platform,result,details=false){
  if(!result||typeof result!=='object')return 'unknown'
  if(platform==='douyin'){
    const state=douyinSession(platform,result)
    return !details&&state==='blocked'?'unknown':state
  }
  const message=[result.Message,result.errorMsg,result.err_msg,result.message,result.msg,result.errmsg,result.status_msg].filter(v=>typeof v==='string').join(' ')
  const codes=[result.code,result.Code,result.errorCode,result.statusCode,result.status_code,result.err_no,result.errno]
    .filter(code=>typeof code==='number'||typeof code==='string').map(Number)
  if(blocked.test(message)||codes.some(code=>[403,429,451].includes(code)))return details?'blocked':'unknown'
  // Gateways may answer HTTP 200 with a service code and stale login text.
  // A failed service is evidence of neither login nor logout.
  if(codes.some(code=>code>=500&&code<600)){
    const state=Object.hasOwn(techSites,platform)&&techAccount(platform,result).state
    return state==='out'||state==='expired'?state:'unknown'
  }
  const community=['volcengine','aliyun','juejin','zhihu'].includes(platform)
  if(/(?:登录|会话|授权).{0,5}(?:过期|失效)|请重新登录|(?:session|login) (?:has )?expired/i.test(message))return 'expired'
  if(/not logged in|login required|未登[录陆]|请先登[录陆]/i.test(message)||
     platform==='aliyun'&&String(result.code)==='40001'||
     community&&[result.code,result.err_no].some(code=>Number(code)===401))return 'out'
  if(Object.hasOwn(techSites,platform)){
    const state=techAccount(platform,result).state
    return state==='blocked'&&!details?'unknown':state
  }
  const d=result.data
  if(platform==='bilibili'&&(Number(result.code)===-101||d?.isLogin===false))return 'out'
  if(platform==='weibo'&&[false,0,'0'].includes(d?.login??result.login))return 'out'
  if(platform==='oschina'&&Number(result.code)===401)return 'out'
  if(['juejin','volcengine'].includes(platform)&&result.err_no!==undefined&&![0,'0'].includes(result.err_no))return 'unknown'
  if(['juejin','volcengine'].includes(platform)&&[0,'0'].includes(d?.user_id))return 'out'
  if(result.success===false||result.error||result.errors?.length||Number(result.err_no)||Number(result.errno)||
    codes.some(code=>code>=400&&code<=499))return 'unknown'
  let id
  switch(platform){
    case 'bilibili':if(d?.isLogin===true)id=d.mid;break
    case 'zhihu':id=result.id;break
    case 'weibo':id=d?.uid||d?.user?.idstr||d?.user?.id||([true,1,'1'].includes(result.login)&&result.uid);break
    case 'oschina':return result.success===true&&valid(result.result?.userId)&&/^[1-9]\d{0,19}$/.test(result.result.userId)?'in':'unknown'
    case 'aliyun':
      if(Object.hasOwn(result,'success')&&![true,1,'true','1'].includes(result.success))return 'unknown'
      id=d?.uccId;break
    case 'juejin':
    case 'volcengine':return ['string','number'].includes(typeof d?.user_id)&&/^[1-9]\d{0,24}$/.test(d.user_id)?'in':'unknown'
    case 'xiaohongshu':
      if([result.code,result.errno,result.err_no,result.status_code].some(n=>n!=null&&![0,'0'].includes(n)))return 'unknown'
      id=d?.userId;break
    case 'baijiahao':id=d?.user?.userid;break
    case 'toutiao':id=[d?.media?.id,d?.media_id,d?.user?.id,d?.user?.user_id,d?.user_id].find(v=>v!=null&&v!==''&&v!==0&&v!=='0');break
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
      if(response.headers?.has?.('retry-after')){
        await response.body?.cancel().catch(()=>{})
        return 'blocked'
      }
      if(response.status===401){
        await response.body?.cancel().catch(()=>{})
        return 'out'
      }
      if(response.ok){
        // A partial profile can still be valid JSON. It cannot establish
        // account identity. Respect a wait header even on an HTML gateway.
        if(response.status===206||response.headers?.has?.('content-range')){
          await response.body?.cancel().catch(()=>{})
          return 'unknown'
        }
        return await read(response)
      }
      await response.body?.cancel().catch(()=>{})
      if([403,429,451].includes(response.status)||response.status===567&&new URL(url).hostname==='blog.51cto.com')return 'blocked'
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
    !el.closest('article,[role=article],[contenteditable=true],[aria-hidden=true],[hidden],[inert],.rich_media_content,.markdown-body,#content_views,#article_content,.article-info-box,.comment-box')&&
    !(platform==='x'&&el.closest('[data-testid=tweet],[data-testid=tweetText],[data-testid=UserCell]'))&&
    getComputedStyle(el).visibility==='visible'&&
    el.checkVisibility?.({checkOpacity:true,opacityProperty:true,contentVisibilityAuto:true})!==false
  const any=selector=>[...document.querySelectorAll(selector)].some(visible)
  if(platform==='csdn'&&/请进行安全验证|^Security Verification$/i.test(document.title))
    return details?'verification':'unknown'
  if(/请求已被拦截|访问受限|人机验证|安全验证|确认您是真人|just a moment|access denied|too many requests|403 forbidden|captcha/i.test(document.title)||
    any('iframe[src*="/captcha"],.geetest_panel,.verify-captcha-container,#challenge-running')||
    [...document.querySelectorAll('[role=alert],[role=dialog]')].some(el=>visible(el)&&
      /访问受限|安全验证|人机验证|确认您是真人|请求过于频繁|verify (?:that )?you(?: are|'re) (?:a )?human|too many requests/i.test(el.textContent)))return details?'blocked':'unknown'
  if(document.readyState==='loading')return 'unknown'
  if(platform==='x'){
    if(origin!=='https://x.com')return 'unknown'
    const controls=(scope,selector)=>[...scope.querySelectorAll(selector)].filter(visible)
    if(controls(document,'[role=alert],[role=dialog]').some(el=>
      /(登录|会话)(状态|信息)?已?(过期|失效)|请重新登录|session (?:has )?expired|please (?:log|sign) in again/i.test(el.textContent)))return 'expired'
    // Mobile and narrow layouts have an icon-only bottom bar. Never count
    // authors, links to a different host, or arbitrary login text in a feed.
    const path=a=>a.origin===origin?a.pathname.replace(/\/+$/,''):''
    const sidebar=controls(document,'nav,[role=navigation],header,[role=banner],[data-testid=BottomBar]').some(nav=>{
      const paths=new Set(controls(nav,'a[href]').map(path))
      return paths.has('/notifications')&&paths.has('/home')&&
        ['/messages','/i/bookmarks','/compose/post','/i/chat'].some(p=>paths.has(p))
    })
    const compose=controls(document,'a#sidebar-compose-post[href]').some(a=>path(a)==='/compose/post')&&
      controls(document,'a[href*="/notifications"]').some(a=>path(a)==='/notifications')
    const account=any('[data-testid="SideNav_AccountSwitcher_Button"],[data-testid="AppTabBar_Profile_Link"],[data-testid="SideNav_NewTweet_Button"]')||
      controls(document,'button[aria-label],[role=button][aria-label]').some(el=>/^(account menu|账号菜单|账户菜单)$/i.test(el.getAttribute('aria-label').trim()))
    const yes=account||sidebar||compose
    const no=/^\/(?:i\/flow\/)?(?:login|signin)(?:\/|$)/i.test(location.pathname)||
      any('input[autocomplete=current-password],[data-testid=loginButton]')||
      controls(document,'button,[role=button],a[href],[role=dialog] h1,[role=dialog] h2').some(el=>
        /^(sign in|log in|登录|立即登录)$/i.test(el.textContent.trim()))
    if(yes&&no)return details?'conflict':'unknown'
    return yes?'in':no?'out':'unknown'
  }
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
  let primebotSession
  if(platform==='primebot'&&origin==='https://dev.primebot.com'){
    const sessions=document.querySelectorAll('script[type="application/json"]#qyUserData')
    if(sessions.length===1&&!sessions[0].closest('article,[contenteditable=true]')){
      try{
        const value=JSON.parse(sessions[0].textContent)
        if(value===null)primebotSession='out'
        const id=value?.userId
        if(['string','number'].includes(typeof id)&&/^[1-9]\d{0,23}$/.test(id))primebotSession='in'
      }catch{/* A partial JSON block may still be hydrating. */}
    }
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
  const yes=csdnMenu||toolbar||personalPanel||tencentPanel||wechatPanel||cloudMenu||weiboMenu||weiboEditor||driveHome||baijiahaoPanel||douyinPanel||oscMenu()||matches(/^(退出登录|退出账号|注销登录|log out|sign out|草稿箱|我的草稿|我的账号|账号设置|我的消息|个人设置|我的私信)$/i)||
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
    microsoft:/^Sign in$/i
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
  const signedIn=yes||primebotSession==='in'
  const guest=no||primebotSession==='out'||platform==='primebot'&&any('header a[href*="login"],header button[data-action="login"]')
  if(signedIn&&guest)return details?'conflict':'unknown'
  return signedIn?'in':guest?'out':'unknown'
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
    if(state&&chrome.tabs.get){
      // A slow probe can finish after the user has closed this tab or
      // navigated it to a different account, even on the same origin.
      const latest=await chrome.tabs.get(tab.id).catch(()=>null)
      if(!latest||latest.discarded||latest.pendingUrl||latest.url!==tab.url||
        tab.status==='complete'&&latest.status==='loading')return
    }
    return tab.status==='loading'&&state==='out'?'loading':state
  }
  const states=await Promise.all(current.map(inspect))
  const settling=state=>state==='loading'||state==='unknown'||state==='out'&&['csdn','infoq','x','douyin'].includes(platform)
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
  aliyun:'/',xiaohongshu:'/',zhihu:'/',googledev:'/',toutiao:'/',primebot:'/',
  reddit:'/',stackoverflow:'/',dingtalk:'/i/desktop/my-space',tencentdocs:'/desktop/',
  csdn:'/', infoq:'/draftbox', douyin:'/creator-micro/home', baijiahao:'/builder/rc/content',
  wechat:'/', '51cto':'/', x:'/home', weibo:'/', huawei:'/', huaweidev:'/', yuque:'/dashboard',
  microsoft:'/', sohu:'/mpfe/v4/contentManagement/news', netease:dashboard.netease,volcengine:'/',
  oschina:'/', feishu:dashboard.feishu, tencent:dashboard.tencent
}
export const reviewPlatforms=Object.keys(reviewPaths)
const reviewing=new Map()
const creatorProfiles=['aliyun','xiaohongshu','zhihu','googledev','toutiao']

// A worker request can be treated as a guest even though the writer
// itself is signed in. Recheck only a fixed profile on its own site.
// The studio receives just the result; no account data leaves this tab.
async function creatorProfile(platform){
  const paths={
    aliyun:['https://developer.aliyun.com','/developer/api/my/user/getUser'],
    xiaohongshu:['https://creator.xiaohongshu.com','/api/galaxy/user/info'],
    zhihu:['https://www.zhihu.com','/api/v4/me'],
    googledev:['https://discuss.google.dev','/session/current.json'],
    toutiao:['https://mp.toutiao.com','/mp/agw/media/get_media_info']
  }
  if(!Object.hasOwn(paths,platform))return 'unknown'
  const [origin,path]=paths[platform]
  if(location.origin!==origin||/\/(?:login|signin|publish|write|create|editor)(?:\/|$)/i.test(location.pathname))return 'unknown'
  try{
    const response=await fetch(origin+path,{headers:{Accept:'application/json'},credentials:'same-origin',cache:'no-store',
      redirect:'error',signal:AbortSignal.timeout(3000)})
    if(response.headers.has('retry-after')||[403,429,451].includes(response.status))return 'blocked'
    if(response.status===401)return 'out'
    if(!response.ok||response.status===206||response.headers.has('content-range'))return 'unknown'
    const result=await response.json()
    const codes=[result.code,result.err_no,result.errno,result.status_code]
      .filter(v=>typeof v==='string'||typeof v==='number').map(Number)
    const hint=[result.message,result.msg,result.errmsg,result.err_msg].filter(v=>typeof v==='string').join(' ')
    if(codes.some(n=>[403,429,451].includes(n))||/访问受限|操作频繁|请求过于频繁|安全验证|人机验证|captcha|too many requests/i.test(hint))return 'blocked'
    if(codes.some(n=>n>=500&&n<600))return 'unknown'
    if(/登录已?(过期|失效)|请重新登录|(?:session|login) (?:has )?expired/i.test(hint))return 'expired'
    if(codes.includes(401)||platform==='aliyun'&&codes.includes(40001)||/未登录|请先登录|login required|not logged in/i.test(hint))return 'out'
    if(result.success===false||result.error||result.errors?.length||Number(result.err_no)||Number(result.errno)||
      codes.some(code=>code>=400&&code<500))return 'unknown'
    const data=result.data
    const valid=id=>typeof id==='number'?Number.isInteger(id)&&id>0:
      typeof id==='string'&&/^[\w-]{1,128}$/.test(id)&&!/^(?:0+|-\d+|guest|anonymous|undefined|null|false|true|nan|infinity)$/i.test(id)
    if(platform==='aliyun'&&[true,1,'true','1'].includes(result.success)&&valid(data?.uccId))return 'in'
    if(platform==='xiaohongshu'&&[result.code,result.errno,result.err_no,result.status_code]
      .every(n=>n==null||[0,'0'].includes(n))&&valid(data?.userId))return 'in'
    if(platform==='zhihu'&&valid(result.id))return 'in'
    if(platform==='googledev'&&valid(result.current_user?.id))return 'in'
    if(platform==='toutiao'&&valid([data?.media?.id,data?.media_id,data?.user?.id,data?.user?.user_id,data?.user_id]
      .find(v=>v!=null&&v!==''&&v!==0&&v!=='0')))return 'in'
  }catch{/* The landing page may still have a usable account menu. */}
  return 'unknown'
}

// Same first-party read as the OSChina writer, but only return a state.
async function oscAccount(timeout=4000){
  if(location.origin!=='https://my.oschina.net')return 'unknown'
  try{
    const response=await fetch('https://apiv1.oschina.net/oschinapi/user/myDetails',{
      credentials:'include',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(timeout)})
    if([403,429,451].includes(response.status)||response.headers.has('retry-after'))return 'blocked'
    if(response.status===401)return 'out'
    if([502,503,504].includes(response.status))return 'transient'
    if(!response.ok||response.status===206||response.headers.has('content-range'))return 'unknown'
    const data=await response.json()
    if([403,429,451].includes(Number(data.code))||/访问受限|安全验证|操作频繁|人机验证/.test(data.message))return 'blocked'
    if(Number(data.code)>=500&&Number(data.code)<600)return 'unknown'
    if(/登录过期|登录失效|请重新登录/.test(data.message))return 'expired'
    if(Number(data.code)===401||/未登录|尚未登录|请登录|请先登录/.test(data.message))return 'out'
    if(data.success===true&&!data.error&&!(Number(data.code)>=400&&Number(data.code)<500)&&
      ['string','number'].includes(typeof data.result?.userId)&&/^[1-9]\d{0,19}$/.test(data.result.userId))return 'in'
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
    if([403,429,451].includes(response.status)||response.headers.has('retry-after'))return 'blocked'
    if(response.status===401)return 'out'
    if(!response.ok||response.status===206||response.headers.has('content-range'))return 'unknown'
    const raw=(await response.text()).trim().replace(/^bjhdraft\(([\s\S]*)\);?$/,'$1')
    const result=JSON.parse(raw)
    const codes=[result.errno,result.code,result.status_code].map(Number)
    if(codes.some(code=>[403,429,451].includes(code))||/安全验证|访问受限|操作频繁/.test(result.errmsg))return 'blocked'
    if(codes.some(code=>code>=500&&code<600))return 'unknown'
    if(/登录失效|登录过期|请重新登录/.test(result.errmsg))return 'expired'
    if(/未登录|请先登录/.test(result.errmsg))return 'out'
    if(!result.error&&result.success!==false&&!codes.some(code=>code>=400&&code<500)&&[undefined,0,'0'].includes(result.errno)&&
      result.errmsg==='success'&&['string','number'].includes(typeof result.data?.user?.userid)&&/^[1-9]\d{0,19}$/.test(result.data.user.userid))return 'in'
  }catch{}
  return 'unknown'
}

// Called synchronously with an existing response by the worker, or injected
// without one on the dashboard. Keep IDs inside the context that read them.
function douyinSession(platform,profile){
  function classify(body){
    if(!body||typeof body!=='object')return 'unknown'
    const d=body.data
    const message=[body.Message,body.errorMsg,body.err_msg,body.message,body.msg,body.errmsg,body.status_msg,d?.message]
      .filter(v=>typeof v==='string').join(' ')
    const codes=[body.status_code,body.code,body.err_no,body.errno].filter(v=>typeof v==='string'||typeof v==='number').map(Number)
    if(codes.some(code=>[403,429,451].includes(code))||
      /访问受限|请求已被拦截|请求过于频繁|操作频繁|请稍后再试|人机验证|安全验证|验证码错误|too many requests|access denied|captcha/i.test(message))return 'blocked'
    if(codes.some(code=>code>=500&&code<600))return 'unknown'
    if(/(?:登录|会话|授权).{0,5}(?:过期|失效)|请重新登录|(?:session|login) (?:has )?expired/i.test(message))return 'expired'
    if(codes.includes(401)||/not logged in|login required|未登[录陆]|请先登[录陆]/i.test(message))return 'out'
    if(![0,'0'].includes(body.status_code)||body.error||body.success===false||
      [body.err_no,body.errno].some(code=>code!=null&&![0,'0'].includes(code))||codes.some(code=>code>=400&&code<500))return 'unknown'
    const valid=id=>(typeof id==='number'||typeof id==='string')&&/^[1-9]\d{0,23}$/.test(id)
    return [body.user_info,body.user,d?.user_info,d?.user,d,body].some(user=>
      [user?.uid,user?.user_id,user?.uid_str].some(valid))?'in':'unknown'
  }
  if(profile!==undefined)return classify(profile)
  if(platform!=='douyin'||location.origin!=='https://creator.douyin.com'||!/^\/creator-micro\/home\/?$/.test(location.pathname))return 'unknown'
  return fetch(location.origin+'/aweme/v1/creator/pc/user/info/',{credentials:'same-origin',redirect:'error',cache:'no-store',
    headers:{Accept:'application/json'},signal:AbortSignal.timeout(3000)}).then(async res=>{
    if([403,429,451].includes(res.status)||res.headers.has('retry-after'))return 'blocked'
    if(res.status===401)return 'out'
    if(!res.ok||res.status===206||res.headers.has('content-range'))return 'unknown'
    return classify(await res.json())
  }).catch(()=>'unknown')
}

// Some services only attach their session in the first-party dashboard.
// This runs in an isolated world and returns a state, never a profile. A
// guest response during site initialization is not a confirmed logout.
async function dashboardIdentity(platform){
  let path
  const headers={Accept:'application/json'}
  if(platform==='volcengine'&&location.origin==='https://developer.volcengine.com'&&location.pathname==='/'){
    path='/api/fe/v1/user'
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
    if(!res.ok||res.status===206||res.headers.has('content-range'))return 'unknown'
    const body=await res.json()
    const message=[body.msg,body.message,body.err_msg,body.errmsg,body.status_msg,body.data?.message].join(' ')
    if([body.code,body.status_code,body.errno,body.err_no].some(code=>[403,429,451].includes(Number(code)))||
      /人机验证|安全验证|访问受限|操作频繁|请求过于频繁|captcha|too many requests/i.test(message))return 'blocked'
    if([body.code,body.err_no,body.errno,body.status_code].some(code=>Number(code)>=500&&Number(code)<600))return 'unknown'
    if(/登录已?(?:过期|失效)|请重新登录|session expired/i.test(message))return 'expired'
    if(platform==='volcengine'&&(Number(body.code)===401||Number(body.err_no)===401))return 'out'
    if(body.error||body.success===false||Number(body.errno)||Number(body.code)>=400&&Number(body.code)<=599||
      /未登录|请先登录|登录后|login required/i.test(message))return 'unknown'
    const valid=id=>['string','number'].includes(typeof id)&&/^[1-9]\d{0,23}$/.test(id)
    const d=body.data
    if(platform==='volcengine'&&[0,'0'].includes(body.err_no)){
      if([0,'0'].includes(d?.user_id))return 'out'
      if(['string','number'].includes(typeof d?.user_id)&&/^[1-9]\d{0,24}$/.test(d.user_id))return 'in'
    }
    if(platform==='yuque'&&valid(d?.id))return 'in'
    if(platform==='sohu'&&Array.isArray(d?.data)&&d.data.some(group=>
      Array.isArray(group?.accounts)&&group.accounts.some(account=>valid(account?.id))))return 'in'
  }catch{/* The dashboard can still finish mounting its account menu. */}
  return 'unknown'
}

const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function probeTab(tabId,func,args,deadline,onDocument){
  let timer
  try{
    const result=await Promise.race([
      chrome.scripting.executeScript({target:{tabId},injectImmediately:true,func,args,
        world:func===oscAccount?'MAIN':'ISOLATED'}),
      new Promise(resolve=>{timer=setTimeout(resolve,Math.max(0,deadline-performance.now()))})
    ])
    const frame=result?.[0]
    if(frame?.documentId)onDocument?.(frame.documentId)
    return frame?.result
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
  // These client-rendered dashboards can briefly restore either the
  // signed-out landing page or yesterday's profile before resolving SSO.
  const profile=creatorProfiles.includes(platform)
  const hydrates=profile||['x','douyin','csdn','wechat','infoq','primebot'].includes(platform)
  let profileReads=0
  let documentId
  let oscReads=0,oscRetryAt=0
  let douyinReads=0,douyinRetryAt=0
  let guestSince
  function reset(){
    previous=undefined
    guestSince=undefined
    loaded=false
  }
  // A navigation to the same URL replaces the document. Don't combine
  // observations across that boundary, even if the address is unchanged.
  async function inspect(current,func,args){
    const value=await probeTab(tab.id,func,args,deadline,id=>{
      if(documentId&&id!==documentId)reset()
      documentId=id
    })
    if(!owned)return
    const latest=await chrome.tabs.get(tab.id)
    if(latest.active||latest.pinned||latest.windowId!==windowId){owned=false;return}
    if(latest.discarded||latest.pendingUrl||latest.url!==current.url||
      current.status==='complete'&&latest.status==='loading'){reset();return}
    return value
  }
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
          reset()
        }
        const state=await inspect(current,visibleAccount,[origin,platform,true])
        if(!owned)return {status:'unknown'}
        if(state===undefined){previous=undefined;await wait(450);continue}
        loaded=true
        if(state==='blocked')return {status:'unknown',reason:'blocked'}
        if(state==='verification')return {status:'unknown',reason:'verification'}
        if(state==='expired')return {status:state}
        if(profile&&profileReads<2&&(current.status==='complete'||performance.now()>deadline-11000)){
          if(guestSince!==undefined&&performance.now()-guestSince<3500){await wait(450);continue}
          profileReads++
          const result=await inspect(current,creatorProfile,[platform])
          if(!owned)return {status:'unknown'}
          if(!loaded)continue
          if(result==='blocked')return {status:'unknown',reason:'blocked'}
          if(result==='in'||result==='expired')return {status:result}
          if(result==='out'){
            if(guestSince!==undefined)return state==='in'||state==='conflict'?{status:'unknown',reason:'conflict'}:{status:'out'}
            guestSince=performance.now()
            continue
          }
          profileReads=2
        }
        if(platform==='douyin'&&state!=='in'&&douyinReads<2&&
          /^\/creator-micro\/home\/?$/.test(new URL(current.url).pathname)){
          // The initial login card can be mounted before the creator session
          // is restored. Don't settle that card while a read is still due.
          if(current.status!=='complete'&&performance.now()<deadline-11000||performance.now()<douyinRetryAt){
            await wait(450)
            continue
          }
          douyinReads++
          const account=await inspect(current,douyinSession,[platform])
          if(!owned)return {status:'unknown'}
          if(!loaded)continue
          if(account==='blocked')return {status:'unknown',reason:'blocked'}
          if(account==='in'||account==='expired')return {status:account}
          if(account==='out'&&guestSince!==undefined&&state!=='conflict')return {status:'out'}
          if(account==='out')guestSince=performance.now()
          if(douyinReads<2){
            douyinRetryAt=performance.now()+4600
            previous=undefined
            continue
          }
        }
        if(Object.hasOwn(techSites,platform)&&!attempted&&state!=='in'&&
          (current.status==='complete'||performance.now()>deadline-11000)){
          attempted=true
          const reply=await inspect(current,readTechAccount,[techSites[platform]])
          if(!owned)return {status:'unknown'}
          if(!loaded)continue
          if([403,429,451].includes(reply?.status)||reply?.retryAfter)return {status:'unknown',reason:'blocked'}
          const checked=reply?.expired?'expired':reply?.status===401?'out':identityStatus(platform,reply?.account,true)
          if(checked==='in'||checked==='expired')return {status:checked}
          if(checked==='out'&&state==='unknown')return {status:'out'}
        }
        if(platform==='volcengine'&&!attempted&&new URL(current.url).pathname==='/'&&
          (current.status==='complete'||performance.now()>deadline-11000)){
          // The public header can show a login button during an SSO handoff.
          // Confirm a guest twice in the community's own session.
          if(guestSince!==undefined&&performance.now()-guestSince<2400){await wait(450);continue}
          const account=await inspect(current,dashboardIdentity,[platform])
          if(!owned)return {status:'unknown'}
          if(!loaded)continue
          if(account==='blocked')return {status:'unknown',reason:'blocked'}
          if(account==='in'||account==='expired')return {status:account}
          if(account==='out'){
            if(guestSince!==undefined)return state==='in'?{status:'unknown',reason:'conflict'}:{status:'out'}
            guestSince=performance.now()
            continue
          }
          attempted=true
        }
        if(['baijiahao','sohu','yuque'].includes(platform)&&state==='unknown'&&!attempted&&
          (current.status==='complete'||performance.now()>deadline-11000)){
          attempted=true
          const account=platform==='baijiahao'?await inspect(current,baijiahaoAccount,[]):
            await inspect(current,dashboardIdentity,[platform])
          if(!owned)return {status:'unknown'}
          if(!loaded)continue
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
            const account=await inspect(current,oscAccount,[Math.min(4000,remaining)])
            if(!owned)return {status:'unknown'}
            if(!loaded)continue
            if(account==='blocked')return {status:'unknown',reason:'blocked'}
            if(['in','out','expired'].includes(account))return {status:account}
            oscRetryAt=account==='transient'||account===undefined?performance.now()+400:Infinity
          }
        }
        // Count stability from the first matching observation on this URL,
        // not from tab creation. A slow network must not shorten the grace period.
        if(previous!==state)firstSeen=performance.now()
        else if(state==='in'||state==='out'&&performance.now()-firstSeen>=(hydrates?5000:2600))return {status:state}
        previous=state
      }else reset()
      await wait(hydrates&&previous==='in'?1250:450)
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
  if(reviewing.size>=2)return {status:'unknown',reason:'busy'}
  const pending=inspectDashboard(platform,windowId).catch(()=>({status:'unknown'})).finally(()=>reviewing.delete(key))
  reviewing.set(key,pending)
  return pending
}
// Read only a platform's own session block, never authors in feeds. Server
// templates can contain both versions of a menu; no site script is evaluated.
function sessionBlock(platform,source){
  const key={tencent:'__NEXT_DATA__',primebot:'qyUserData'}[platform]
  if(!key&&platform!=='51cto')return
  let state
  for(const [,attrs,json] of source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)){
    if(/\ssrc\s*=/i.test(attrs))continue
    const type=attrs.match(/\stype\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase()
    if(platform==='51cto'){
      if(/\stype\s*=/i.test(attrs)&&!['application/javascript','text/javascript'].includes(type))continue
      const session=json.match(/^\s*var\s+userId\s*=\s*(["'])(\d{0,24})\1\s*;\s*var\s+uid\s*=\s*(["'])(\d{0,24})\3\s*;\s*var\s+user_id\s*=\s*(["'])(\d{0,24})\5\s*;\s*var\s+isLogin\s*=\s*([01])\s*;/)
      if(!session)continue
      if(state)return 'conflict'
      const ids=[session[2],session[4],session[6]].filter(id=>/^[1-9]\d*$/.test(id))
      state=session[7]==='1'&&ids.length?'in':session[7]==='0'&&!ids.length?'out':'unknown'
      continue
    }
    if(type!=='application/json'||attrs.match(/\sid\s*=\s*["']([^"']+)["']/i)?.[1]!==key)continue
    if(state)return 'conflict'
    state='unknown'
    try{
      const data=JSON.parse(json)
      if(platform==='primebot'){
        state=valid(data?.userId)&&/^[1-9]\d{0,23}$/.test(data.userId)?'in':data===null?'out':'unknown'
        continue
      }
      const session=data?.props?.pageProps?.session
      if(session?.isQCommunityLogined===true&&session.isLogined!==false)state='in'
      if(session?.isQCommunityLogined===false&&session.isLogined===false&&session.isQCloudLogined===false)state='out'
    }catch{/* Ignore partial or changed payloads. */}
  }
  return state
}

export function headerStatus(platform,source,details=false){
  const html=source.replace(/<!--[\s\S]*?(?:-->|$)|<(style|template|noscript|article)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,'')
  const page=html.replace(/<script\b[^>]*>[\s\S]*?(?:<\/script\s*>|$)/gi,'')
  const title=page.match(/<title\b[^>]*>([^<]*)/i)?.[1]||''
  if(platform==='csdn'&&/请进行安全验证|Security Verification/i.test(title))return details?'verification':'unknown'
  if(blocked.test(title)||/just a moment|确认您是真人|403 forbidden/i.test(title)||/id=["']challenge-running["']/i.test(page))return details?'blocked':'unknown'
  const headers=(page.match(/<(?:header|nav)\b[^>]*>[\s\S]*?<\/(?:header|nav)\s*>/gi)||[]).join(' ')
  const session=sessionBlock(platform,html)
  if(session==='conflict')return details?'conflict':'unknown'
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
    if(state==='blocked')return state
    if(['in','out','expired'].includes(state)&&!(state==='out'&&(['volcengine','douyin'].includes(platform)||Object.hasOwn(techSites,platform))))return state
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
