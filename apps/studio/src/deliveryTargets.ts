import type {Target} from './tasks'

export const targets={
  yuque:{name:'语雀',login:'https://www.yuque.com/login',editor:'https://www.yuque.com'},
  feishu:{name:'飞书',login:'/_linkgo/feishu/start',editor:'https://www.feishu.cn'},
  weibo:{name:'微博',login:'https://weibo.com/newlogin?openLoginLayer=1',editor:'https://card.weibo.com'},
  bilibili:{name:'哔哩哔哩',login:'https://passport.bilibili.com/login?gourl=https%3A%2F%2Fmember.bilibili.com%2Fplatform%2Fupload%2Ftext',editor:'https://member.bilibili.com'},
  oschina:{name:'开源中国',login:'https://www.oschina.net/home/login?goto_page=https%3A%2F%2Fmy.oschina.net%2F',editor:'https://my.oschina.net'},
  douyin:{name:'抖音',login:'https://creator.douyin.com/',editor:'https://creator.douyin.com'},
  x:{name:'X',login:'https://x.com/i/flow/login',editor:'https://x.com'},
  baijiahao:{name:'百家号',login:'https://baijiahao.baidu.com/builder/theme/bjh/login',editor:'https://baijiahao.baidu.com'},
  toutiao:{name:'头条号',login:'https://mp.toutiao.com/auth/page/login',editor:'https://mp.toutiao.com'},
  volcengine:{name:'火山引擎开发者社区',login:'https://developer.volcengine.com/signin/login?redirectURI=%2Farticles%2Fdraft',editor:'https://developer.volcengine.com'},
  primebot:{name:'启元机器人开发者社区',login:'https://dev.primebot.com/api/auth/atomgit/authorize?callback=https%3A%2F%2Fdev.primebot.com%2Fsubmit%2Farticle%3Fsource%3Dlearn',editor:'https://dev.primebot.com'},
  huawei:{name:'华为云开发者社区',login:'https://huaweicloud.atomgit.com/login',editor:'https://huaweicloud.atomgit.com'},
  aliyun:{name:'阿里云开发者社区',login:'https://account.aliyun.com/login/login.htm?oauth_callback=https%3A%2F%2Fdeveloper.aliyun.com%2F',editor:'https://developer.aliyun.com'},
  wechat:{name:'微信公众号',login:'https://mp.weixin.qq.com/',editor:'https://mp.weixin.qq.com'},
  csdn:{name:'CSDN',login:'https://passport.csdn.net/login',editor:'https://editor.csdn.net'},
  juejin:{name:'掘金',login:'https://juejin.cn/login',editor:'https://juejin.cn'},
  tencent:{name:'腾讯云开发者社区',login:'https://cloud.tencent.com/login',editor:'https://cloud.tencent.com'},
  '51cto':{name:'51CTO',login:'https://home.51cto.com/index?reback=https%3A%2F%2Fblog.51cto.com%2F',editor:'https://blog.51cto.com'},
  infoq:{name:'InfoQ',login:'https://account.geekbang.org/infoq/login?redirect=https%3A%2F%2Fxie.infoq.cn%2F',editor:'https://xie.infoq.cn'},
  zhihu:{name:'知乎',login:'https://www.zhihu.com/signin',editor:'https://zhuanlan.zhihu.com'},
  xiaohongshu:{name:'小红书',login:'https://creator.xiaohongshu.com/login',editor:'https://creator.xiaohongshu.com'},
}
export function isTarget(id:string):id is Target{return Object.hasOwn(targets,id)}
