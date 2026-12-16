# 飞书 / Lark：对话通道、出站通知和连接器

- 「设置与帮助 → 对话通道」管理和 Cap Tools 对话的入口。桌面对话可用；飞书 / Lark 双向对话**未开放**，没有消息接收、会话绑定或自动回复。
- 「设置与帮助 → 对话通道 → 配置群通知」管理单向 Webhook，只能向指定群发通知。
- 「插件管理 → 连接器 → 飞书 / Lark」管理官方 Lark CLI，通过应用机器人发送群消息。CLI 认证不会开启外部对话通道。

两种发送方式均需逐次确认；不开放个人身份、文档或邮件操作，也不能被插件、模型、定时任务或 Cap Tools CLI 自动调用。原有凭证、授权和配置没有迁移或重置，不会因为更换入口而额外发送消息。参考 [OpenClaw 的通道与工具区分](https://docs.openclaw.ai/plugins/reference/feishu)，本项目只拆分入口，不引入 Gateway。

## 用群机器人发送（不安装 CLI）

1. 在测试群的群设置中添加「自定义机器人」。将群名称、官方 v2 Webhook 地址和可选的签名密钥填入工作台。若已开启飞书侧签名、关键词或 IP 限制，仍须满足相应限制。
2. 「保存机器人」只保存本地配置，不向该群发送或验证。可选择在系统密钥存储支持时加密记住；未勾选时关闭应用即清除。工作台不会回显 Webhook 地址或密钥。
3. 在群通知设置填写正文，点击「审核并发送」。检查确认弹窗的目标群和完整正文，再确定发送。此名称是本机备注；选中的真实群由 Webhook 决定。
4. 收到明确的平台成功回执才显示成功。网络中断或超时可能发生在消息已抵达之后，先核对群聊，不直接重发。单次至多 1,200 字，不支持卡片、附件或提及成员标签。

协议参考：[飞书：自定义机器人使用指南](https://open.feishu.cn/document/ukTMukTMukTM/ucTM5YjL3ETO24yNxkjN)、[Lark：Custom bot usage guide](https://open.larksuite.com/document/uAjLw4CM/ukTMukTMukTM/bot-v3/use-custom-bots-in-a-group)。

## 用官方 Lark CLI 的应用机器人发送

1. 点击「安装官方 Lark CLI」才下载。首版固定官方 [v1.0.100](https://github.com/larksuite/cli/releases/tag/v1.0.100)，逐平台校验 [发布包 SHA-256](https://github.com/larksuite/cli/releases/expanded_assets/v1.0.100)，仅取可执行文件到 Cap Tools 资料目录。不运行 npm 安装脚本，不修改 PATH，不全局安装，也不安装 Skills。
2. 选择飞书（中国大陆）或 Lark（国际版），点击「开始机器人认证」。工作台以隔离配置目录调用官方 `config init --new`。当 CLI 返回合法的官方授权链接时，选择「打开官方认证页面」，由你在浏览器完成应用创建／认证。工作台不抢先打开页面，不索取飞书密码、App Secret 或用户 OAuth 权限。CLI 自己管理其应用凭证。
3. 如已有机器人应用，先按官方文档在终端完成已有 CLI 的配置，再通过「已有官方 CLI？手动连接」选择已经安装的 `lark-cli` 或 Windows 原生 `lark-cli.exe`。不支持 `.cmd` 启动器。此方式检测现有配置，不会覆写或代替其认证。
4. 点击「检测连接」，只执行 `auth status --json`。界面显示应用 ID、地区及本机机器人凭证是否可用，不发送测试消息，也不代表组织已允许给指定群发消息。
5. 在开发者平台为应用启用机器人和消息发送权限，并将应用机器人加入目标群。输入 `oc_…` 群 ID 及消息正文，确认后使用 **机器人身份**发送。发送内容从标准输入交给固定命令，不经 Shell；工作台不接受任意 Lark CLI 子命令。若官方 CLI 返回权限错误，检查应用配置和群成员，不切换为用户身份。
6. 「断开」仅停止在本工作台使用该连接，不撤销远端授权、移除群成员或卸载 CLI。需要停止使用远端应用时，请在飞书开发者平台按本组织要求处理。

官方文档：[Lark CLI](https://github.com/larksuite/cli)、[固定版本的发送命令输入协议](https://github.com/larksuite/cli/blob/v1.0.100/shortcuts/im/im_messages_send.go)。

## 验收

代码测试用模拟 Webhook 回执和 CLI 进程，不进行安装授权或真实发信。Windows/macOS 真机验收时使用自有测试群，分别检查：下载资产与架构正确；点击前无安装/授权；跳转到官方页面；取消后不再等待；扫码后检测机器人配置；发前取消不会发送；确认后测试消息只出现一次；错误回执不含密钥。企业管理员权限未开通时，保留报错状态，不标成验证通过。
