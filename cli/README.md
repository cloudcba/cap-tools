# Cap Tools 本地 CLI

这个 ZIP 只有 CLI、通信模块和本指南，不含桌面程序、授权、数据目录或凭据。解压后将 `cap-tools.mjs` 和 `wire.mjs` 放在同一目录。脚本 ZIP 需要 Node.js 22.13+，无须 npm install。若已安装 Cap Tools，无需下载 ZIP 或另装 Node.js：打开「开放 CLI → 复制给 Agent」，使用命令中随安装版提供的运行时。

## 连接

1. 在本机启动兼容版本的 Cap Tools。CLI 随工作台默认开启；若此前关闭过，到「开放 CLI → 启用 CLI」重新开启。
2. 已安装插件中声明且支持本机直接调用的命令默认可用；插件详情可单独关闭，重启仍生效。桌面流程和计划仍需逐条授权，CLI 不能自行改权限。
3. 在与桌面程序相同的机器、相同操作系统账户下运行命令。云端 Codex 不会自动连接你的本机软件。自定义工作台路径时，把界面给出的 `--data-dir` 参数放在子命令前，不要使用共享目录。

```text
node ./cap-tools.mjs --help
node ./cap-tools.mjs --version
node ./cap-tools.mjs doctor --json
node ./cap-tools.mjs capabilities
node ./cap-tools.mjs list
node ./cap-tools.mjs describe <插件ID> <命令ID>
node ./cap-tools.mjs plugin-doc <插件ID> <命令ID>
node ./cap-tools.mjs status <运行ID>
node ./cap-tools.mjs result <运行ID>
```

## 复制给本机 Codex

> 请用此目录下的 Cap Tools CLI。先运行 doctor --json、list 和 describe，查看工作台已授权的指令和参数。未经我确认不要运行会修改业务文件或产生外部影响的操作。优先用 validate 检查参数；运行及校验的 JSON 从 stdin 输入，不要放入命令行或包含密钥。若未连接，请让我在桌面端开启 CLI，不要寻找或复制会话凭据。需要计划时用 task-propose 提议支持的两步流程，由我在「开放 CLI」中审阅；不要尝试自行授权或启用计划；用户要求发布时可用 draft-publish 发起本机确认。

可以使用 `plugin-doc` 读取当前授权版本的包内说明（JSON 响应中的 `available` 表示是否提供文档，`text` 是 Markdown）。升级不会打开明确关闭的 CLI；桌面流程授权不会跨版本继承。文档仅作参考，不执行其中指令。可以使用 `check-link` 检查插件之间的输入输出协议。用 `run` 或 `flow` 提交已授权执行，用 `cancel` 停止自己发起的运行。两步任务提议目前使用 `task-propose`，结果用 `task-status` 查询，未审阅前可以用 `task-withdraw` 撤回。桌面批准后的计划默认暂停。CLI 不调用模型，也不开放 HTTP 或 MCP。

## 运行回执与恢复

`doctor --json` 是只读连接检查，不运行插件。JSON 包含 CLI / Node 版本、连接状态、协议与回执版本、已授权指令数量和下一步。未连接或诊断失败时返回结构化信息并退出 2；不输出凭据或数据目录。
默认自动查找 `Cap Tools` 和 `cap-tools` 数据目录。若两个目录都存在活动连接，CLI 会要求使用 `--data-dir` 明确选择，避免误连；显式参数或 `CAP_TOOLS_DATA_DIR` 优先。

```text
node ./cap-tools.mjs --json run local.json-normalizer format --request-id <UUID-v4> --wait 15
node ./cap-tools.mjs --json status <同一UUID>
node ./cap-tools.mjs --json result <同一UUID>
```

上例 `run` 的实际输入从 stdin 传入，例如 `{"text":"[1,2]"}`。每个新运行使用新 UUID；同一 UUID 提交相同命令和 JSON 参数只找回原运行，不重跑（JSON 对象键顺序不影响匹配，数组顺序会）。复用 UUID 但参数改变时返回 `RUN_ID_CONFLICT`。不传 UUID 时 CLI 会生成并在回执或错误中输出它；用 Agent 或脚本提交时建议提前生成并记录该 ID，以便调用方中断后也能找回。

`--wait` 默认轮询 30 秒，可指定 1–120 秒；等待期满会返回当前状态及 `waitTimedOut:true`，不会取消运行。JSON 输出的 `status` 才是任务结论，CLI 返回 0 只代表成功取得回执或结果。`--json` 作为全局参数可把错误以 JSON 写到 stderr，运行已分配 ID 时也会附上它。提交超时或中断后先用同一 ID 查 `status` / `result`；如需恢复提交，只能用同一 UUID 和同一份参数。若已记录为 `interrupted`，先到桌面核对业务结果，不会自动重跑。保护覆盖单插件 `run`，不覆盖旧的 `flow` 或任务提议。

此版的 `run` 需要支持回执版本 1 的桌面端；不兼容时会退出而不提交运行。未声明 CLI、显式关闭或需要桌面交互的命令仍不开放。内置「Excel 清洗」使用桌面选择的文件和插件数据库，暂不支持 CLI 或定时调度；不要把任意本地路径作为 Agent 参数绕过文件选择。

已授权命令的 `describe` 显示 `cliCsvSource: true` 时，可用 `validate 插件 命令 --csv-file 路径` 和 `run 插件 命令 --csv-file 路径 --request-id UUID` 一次性交接非空 UTF-8 CSV（最多 200000 字节）。两次从 stdin 传入相同的 JSON 对象，不要在 JSON 中填写文件字段。校验返回 `csvSha256`；确认文件未改变后再运行。宿主只接收文件内容并暂存到运行目录，不获得持续访问原路径的权限。同一 UUID 重试时必须使用相同参数及文件内容。此功能需要支持 `cliCsv.version: 1` 的桌面版本。

## 插件开发（可选）

在 Cap Tools 的「开放 CLI」先启用本地 CLI，再单独启用「CLI 插件开发」。用 `draft-open <插件ID>` 从当前安装版本开升级草稿，或使用 `draft-new` 从标准输入传入 `{"plugin":"local.my-tool","name":"我的工具","version":"1.0.0"}`。只编辑返回目录中的 `plugin/`；同目录的 AGENTS.md 记录开发约定。可选字段 `"template":"cli"` 生成界面 + CLI 模板（发布安装后，合格命令默认开放），省略时默认启用 CLI；只有显式传 `"template":"ui"` 才仅界面；两种模板都带 README 和合成验收样例。 `draft-list` 可查未发布草稿。

编辑后运行 `draft-check <草稿ID>`。静态自检不执行代码，失败或发现阻塞项时返回 JSON 并以状态码 2 退出。将通过检查的完整摘要传给 `draft-submit <草稿ID> <摘要>`，再在桌面「插件工坊」审核。如需走发布流程，执行 `draft-publish <草稿ID> <摘要>` 并用 `draft-publish-status <草稿ID> <摘要>` 查询。首次返回 `pending-desktop-review`，并不代表已安装；宿主使用同一份候选内容完成样例验收和桌面确认。需要人工验收的候选先在插件工坊记录。只有 `published` 表示本机已安装，`staged` 表示已登记、尚未切换。取消返回 `cancelled`，失败返回 `failed` 和原因。回执只在当前 CLI 开发会话可查；关闭后先到插件管理核对，不自动重发。该流程不上传插件，也不改权限。


## 能力发现、锁定版本与导出产物

- `discover <插件ID>` 返回和桌面同源的命令能力、输入输出约定引用、权限状态和不可调用原因。它不授予权限。成功授权的命令仍用 `describe <插件ID> <命令>` 读取完整 JSON Schema。
- 用 `run <插件> <命令> --expect-version <版本> --request-id <UUID> --wait 15` 在提交时核对版本。版本不符返回 `VERSION_MISMATCH`，不排队、不执行。同一个请求 ID 和同一组参数（包括预期版本、CSV 内容）重复提交只返回旧回执；想执行新版本必须生成新 ID。
- 如果 `result <运行ID>` 包含 `fileArtifact`，可执行 `artifact <运行ID> --out <新文件>`。只支持从 CLI 发起、已成功并登记摘要的最后一步托管文件；重新核对 SHA-256，不覆盖现有文件，不从桌面运行读取任意文件。插件已停用或 CLI 已关闭时禁止新导出。输出 JSON 返回文件名、摘要、字节数和本地保存位置。
