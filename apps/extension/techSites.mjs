// Shared by the lightweight target picker, local checks and the extension.
// Keep route validation and writer logic out of initial workspace downloads.
export const techSites={
  cnblogs:{name:'博客园',origin:'https://i.cnblogs.com',home:'/posts',login:'/posts/edit',editor:'/posts/edit;postId=',account:'/api/posts/-1',imageMB:5},
  modelscope:{name:'魔搭社区',origin:'https://www.modelscope.cn',home:'/',login:'/posts/create',editor:'/posts/edit/',account:'/api/v1/users/info',titleMax:128,imageMB:5},
  aistudio:{name:'飞桨 AI Studio',origin:'https://aistudio.baidu.com',home:'/blog',login:'/blog/edit',editor:'/blog/edit/',account:'/studio/user/info',titleMax:100,imageMB:10}
}

export const preparationInterrupted='分发准备已中断，未提交草稿，请重试此平台'
