export const titles = {editor:'创作工作台',library:'我的文章',content:'内容确认',targets:'目标设置',task:'任务详情',history:'历史记录',cleanup:'历史清理',import:'导入文章'}
export function readRoute() {
  const [name,id] = location.hash.replace(/^#\/?/,'').split('/')
  const page = Object.hasOwn(titles,name) ? name as keyof typeof titles : 'editor'
  return {page,id}
}
export type Route = ReturnType<typeof readRoute>
