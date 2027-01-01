export async function openScope(page,platforms=['抖音','X']){
  await page.getByText('新建文章',{exact:true}).click()
  await page.locator('aside input[type=checkbox]:checked').first().waitFor({state:'detached'})
  await page.getByLabel('文章标题').fill('检查两个目标账号')
  await page.locator('.md-source .cm-content').click()
  await page.keyboard.insertText('临时测试正文。')
  for(const name of platforms)await page.locator('aside label.platform').getByText(name,{exact:true}).click()
  await page.locator('aside .inspect-delivery').click()
  await page.getByRole('button',{name:'检查已选账号'}).click()
  return page.locator('.account-dialog')
}
export async function states(dialog){
  await dialog.locator('.account-list[aria-busy=false]').waitFor({timeout:27000})
  return dialog.locator('.account-row').evaluateAll(rows=>Object.fromEntries(rows.map(row=>[
    row.querySelector('.account-state').previousElementSibling.textContent.trim(),
    row.querySelector('.account-state').textContent.trim()
  ])))
}
