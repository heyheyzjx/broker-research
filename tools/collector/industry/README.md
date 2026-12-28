# 行业包

| 文件 | 作用 |
|---|---|
| `business-taxonomy.ts` | 融资融券等业务分类与优先级 |
| `taxonomy.ts` | 文章类别、标签与机构识别词典 |
| `selection.ts` | 入选门槛、常规公告识别与优先规则 |
| `topics.json` | 主题目录 |
| `sources.json` | 5 个虚构、停用的信源样例 |
| `prompts/` | 可选模型步骤的提示词 |
| `*.example.jsonl` | 评估用的虚构样本格式 |

在项目根目录执行 `npm run demo` 可以查看分类结果。更多配置见[定制指引](../docs/customize.md)与[信源说明](../docs/sources.md)。
