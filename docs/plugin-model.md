# 插件调用系统模型

已安装插件可在 `plugin.json` 的 `ui` 里声明 `"modelChat": true`。在用户操作后，由前台页面调用：

```js
const result = await window.capTools.modelChat([
  { role: 'user', content: '用两句话概括这段说明。' }
]);
if (result.status === 'ok') {
  output.textContent = result.text;
}
```

支持已有的 Codex App Server、千问以及兼容 Chat Completions 的连接，复用宿主保存的配置和当次凭据。插件不读取连接列表、Key、历史对话或其他插件文件，不指定地址，不使用工具。请求只接收纯文本、交替的 user/assistant 消息并以 user 结束，最多四轮、4 KiB；回复为最终文本，第一版不提供流式接口。取消时返回 `{status:'cancelled'}`，连接失败或离开前台则拒绝，不自动重试。

宿主每次展示接收服务、插件身份和实际发送的内容，确认后才调用，可能产生模型费用。切换标签、停用或更换版本不会把结果交给后台插件。桌面草稿预览、脚本运行器、CLI 与定时任务不能借此调用模型；不会自动保存消息到系统历史。内置「模型对话示例」给出调用和临时历史的完整用法。
