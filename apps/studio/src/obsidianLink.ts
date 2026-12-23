export function obsidianLink(vault:string,file:string){
  if(!vault||/[\\/\x00-\x1f]/.test(vault)||!/^LinkGo\/[^.\\/:*?"<>|#^[\]\x00-\x1f][^\\/:*?"<>|#^[\]\x00-\x1f]*\.md$/.test(file))
    throw Error('无效的 Obsidian 笔记地址')
  return 'obsidian://open?vault='+encodeURIComponent(vault)+'&file='+encodeURIComponent(file)
}
export function checkedObsidianLink(url:string){
  const params=new URL(url).searchParams
  if(obsidianLink(params.get('vault')||'',params.get('file')||'')!==url)throw Error('无效的 Obsidian 笔记地址')
  return url
}
