# 分析样例

[返回分析模块说明](../README.md)

按场景保存数据。当前 `illustration-license/` 来自 [interface-spec.md](../../../interface-spec.md) 的联调示例，是自定义的短协议，不是真实平台协议；`example.org` 地址不用于实际抓取。

| 文件 | 用途 |
| --- | --- |
| `materials.json` | 两份符合 `Material` 结构的协议原文，保留文档、段落及候选链接 ID。 |
| `input.json` | 完整材料场景的问题、历史、已有材料 ID 和本轮材料 ID。 |
| `input-missing.json` | 只提供 d1 的场景，初始没有读取失败；调用工具读取 c1 时返回失败。 |
| `input-related.json` | 初始只提供 d1，供补查成功场景使用。 |
| `related-results.json` | 各场景的本地工具结果映射：候选 ID 对应材料 ID 或读取失败，不访问网页。 |
| `expectations.json` | 必需引用、缺口预期和人工语义核对项，不要求逐字匹配答案。 |
| `mock-answer.json` | 材料齐全时的模拟模型输出。 |
| `mock-answer-missing.json` | 材料缺失时的模拟模型输出。 |

`index.ts` 将 `knownMaterialIds`、`seedMaterialIds` 解析为真正的 `AnalysisInput`。这两个字段仅属于样例格式，不是生产接口字段。`loadFixture()` 每次返回独立数据，测试修改不会影响下一次运行。

测试中的 mock 是“按预设脚本返回工具调用或固定答案的模型函数”；JSON 文件本身是 fixture。`missing` 和 `related` 的模拟模型先请求 c1，再根据场景返回缺口或完整答案，`complete` 直接回答。自动测试检查数据与程序行为，不证明真实模型会生成正确判断。真实模型验收需对照 `expectations.json` 人工检查结论与引用。


`authorization-exception/` 是新增的自定义长材料样例。`scenario.json` 保存问题、授权段落、远处的第九条例外和重复背景段落的生成参数，`mock-answer.json` 保存带准确引用的预期答案。`local-read.ts` 将重复背景展开成完整快照，使材料超过样例的 12000 字符输入预算，避免维护大段重复 JSON。

运行 `npm run analysis:fixture -- --mock local-read` 时，模拟模型先搜索“第九条”，根据实际命中 ID 读取 exception，再给出答案。离线测试另外确认例外最初未展示、补读原文被保留、原始快照未变。该脚本只能验证流程；真实模型是否主动执行正确搜索需开发者自行评测，代理不自动运行收费测试。
