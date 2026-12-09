const body = `### 问题类型
- [ ] 协议链接识别或正文读取失败
- [ ] 分析结论或引用有误
- [ ] 页面、扩展或授权操作异常
- [ ] 功能建议或其他反馈

### 使用环境
网页工作台 / 扩展侧边栏；浏览器及版本：

### 涉及的公开协议链接（如有）

### 复现步骤
1.
2.

### 预期结果与实际结果

### 补充说明或截图（可选）
`;

export const defaultFeedbackUrl = 'https://github.com/Bocchi7/ToScan/issues/new?' +
  new URLSearchParams({ title: '[反馈] ', body }).toString();
