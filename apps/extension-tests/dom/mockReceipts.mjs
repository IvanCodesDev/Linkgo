// Simulated extension replies. No network requests.
export const mockReceipts=id=>({
  wechat:{mediaId:'1234567890'},
  csdn:{url:'https://editor.csdn.net/md/?articleId=1'},
  tencent:{url:'https://cloud.tencent.com/developer/article/write-new?draftId=2'},
  juejin:{url:'https://juejin.cn/editor/drafts/3'},
  '51cto':{url:'https://blog.51cto.com/blogger/publish?did=4'},
  infoq:{url:'https://xie.infoq.cn/draft/5'},
  zhihu:{url:'https://zhuanlan.zhihu.com/p/6/edit'},
  aliyun:{url:'https://developer.aliyun.com/article/new?edit=7'},
  huawei:{url:'https://huaweicloud.atomgit.com/creator/post?type=article&id=8'},
  primebot:{url:'https://dev.primebot.com/submit/article?source=learn&edit=9'},
  volcengine:{url:'https://developer.volcengine.com/articles/draft/10'},
  toutiao:{url:'https://mp.toutiao.com/profile_v4/graphic/publish?pgc_id=11'},
  baijiahao:{url:'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=12'},
  oschina:{url:'https://my.oschina.net/u/1/blog/ai-write/draft/13'},
  xiaohongshu:{mediaId:'local-'+id},
  douyin:{mediaId:'douyin-'+id},
  x:{mediaId:'x-'+id},
  weibo:{url:'https://card.weibo.com/article/v5/editor#/draft/987654321098765432'},
  bilibili:{url:'https://member.bilibili.com/platform/upload/text/edit?aid=42'},
  yuque:{url:'https://www.yuque.com/go/doc/14/edit',cataloged:true},
  feishu:{url:'https://www.feishu.cn/docx/LocalSoak15'}
})
