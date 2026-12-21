// Keep the local Chrome acceptance page and the offline editor tests on
// exactly the same six-level manuscript, including code, math and duplicates.
export const places=['全线','北桥','河堤','南闸','水塔','花园','学府路','天桥','体育馆','钟楼','车站']
export function cyclingMarkdown(run){
  const pic=i=>'![图'+i+' '+places[i]+'](linkgo-image/flow-'+i+')'
  return [
    '开篇 LG16F-A。雨停后，桥上最先出现的是通勤车，还是绕行的游客？我们用十组虚构的骑行数据，比较同一天不同时段的流量。所有数字仅用于测试。',
    '# 一、时钟先对齐','> 同一座桥，两个方向分别计数。\\n> 同一个小时里，缺测和零值要分开记。'.replace('\\n','\n'),
    '## 采样记录','1. 同步十个站点的时间。\n2. 记录天气变化。\n   - 阵雨开始\n   - 路面干燥\n3. 标记采样缺口。',
    '### 第一组：桥与河堤',pic(1),'**北桥**的变化出现在整点前。*河堤*的波动比较分散，不能只看最高的一根柱子。',pic(2),
    '#### 原始记录','| 站点 | 07 时 | 08 时 | 备注 |\n|:---|---:|---:|:---|\n| 北桥 | 54 | 74 | A \\| B |\n| 河堤 | 67 | 87 | 正常 |\n| 南闸 | 80 | 100 | 待复核 |',
    '##### 计算方式','令 $x_i$ 表示第 $i$ 个时段的样本，分母只统计有效时段。','$$\n\\bar{x}=\\frac{1}{n}\\sum_{i=1}^{n}x_i\n$$',
    '###### 空值边界','~~~python\ndef mean(xs):\n    values = [v for v in xs if v is not None and v >= 0]\n\n    return sum(values) / len(values) if values else None\n# $x$ 是代码注释\n~~~',pic(3),
    '## 二、路线分流','中段 LG16F-B。记录保留三位小数。把旧口径的 ~~全日合计~~ 改为 **每小时平均**，再核对样本数量。',pic(4),
    '### 检查小数与单位','行内代码 '+String.fromCharCode(96)+'a < b && b > 0'+String.fromCharCode(96)+' 只作示例。变化量用 $\\Delta x$ 表示。水位标记 H<sub>2</sub>O，面积以 m<sup>2</sup> 为单位。',
    '~~~javascript\nconst counts = [54, 74, 0, null]\nconst valid = counts.filter(x => x !== null)\nconsole.log(valid.length)\n~~~',pic(5),
    '#### 转向计数','核对 [表格说明](https://developer.mozilla.org/zh-CN/docs/Web/HTML/Reference/Elements/table) 和记录编号。英文列名与中文段落混排，保留 12.5% 和 07:30–08:00。',pic(6),
    '##### 缓坡和直道','~~~json\n{\n  "point": "天桥",\n  "valid": true,\n  "missing": null,\n  "range": [0, 60]\n}\n~~~',pic(7),
    '###### 检查清单','- [x] 已统一时间单位\n- [ ] 待复查突变时段','---','## 三、从单点回到全线',
    ...[8,9,10].flatMap(i=>['### '+places[i]+'的对照','第 '+i+' 处观测独立记录。遇到遮挡，先回看前后两个窗口，再判断是否需要将该点标为缺测。',pic(i)]),
    '#### 汇总查询','~~~sql\nSELECT site, COUNT(*) AS valid_count\nFROM samples\nWHERE count_value >= 0\nGROUP BY site\nORDER BY site;\n~~~',
    '##### 复看第一张图','同一张图再次出现在文末，核对图片去重后能否保留两个位置。',pic(1),
    '###### 本次结论','不要把缺测算成零，也不要把某一小时的峰值直接当成全天趋势。全文结束 LG16F-Z。'
  ].join('\n\n').replaceAll('LG16F-',run+'-')
}
