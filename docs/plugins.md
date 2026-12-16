# 插件开发约定 v1

首次开发先走[第一个插件](plugin-quickstart.md)，选择界面版或界面 + CLI 版，再查本页契约。
以 `examples/file-rename`（JavaScript）或 `examples/excel-cleaner`（Python / SQLite）为模板，不改宿主即可装入第三个插件。

1. 复制一个示例到新的目录，修改稳定 ID、名称、版本、命令和入口。插件包根目录包含 `plugin.json`。
2. `ui.entry` 必须指向 `ui/` 下的独立 HTML。CSS、JS 及图像须随包提供，不使用 CDN、内联脚本或远程页面。
3. `runtime.entry` 指向 `.mjs` 或 `.py`，导出/定义 `run(input, ctx)`。起始参数和结果均须符合对应的本地 JSON schema。应用优先支持普通对象、标量、简单数组与嵌套对象；远程引用未开放。
4. `commands[].paths` 声明受宿主文件对话框管理的字段及类型 `file` 或 `directory`。会改变原文件的命令可声明 `confirm: true`，由宿主提供确认。
5. 选择目录或将其内容打成根目录包含清单的 ZIP，导入并确认信任。更新时增加版本号；同版本不同内容拒绝安装。相同 `schemaVersion` 可常规切换；跨数据版本须声明并确认[受限 SQLite 迁移](plugin-database.md)，回切不合并两代数据。
6. 如需 Python 依赖，随包提供 `requirements.lock`，用可信虚拟环境准备依赖，并在 `runtime.modules` 声明需要预检的模块；工作台不替插件联网安装；v0.2.4 可声明离线 wheel 并由宿主按版本准备环境，见 [Python 插件交付](python-environment.md)。

## 哪些命令可以开放给 CLI

自动化按命令声明，不是给整个插件统一开关。没有 `automation` 的命令仍可通过插件界面调用，不会出现在 CLI 指令列表。对不需要交互、不会使用外部文件授权或插件 SQLite 的 JavaScript 或符合条件的 Python 命令，可写 `"automation": {}` 以声明支持独立调用。安装后通常需要在「开放 CLI」对当前插件版本逐条授权；经审核的明确内置版本和命令可按需开启[本机直调](plugin-sdk-v1.md#本机-cli-直调)。声明 `automation.input` 或 `automation.inputContract` 的命令通常接收流程中的受控产物；其中兼容 CSV 的命令也能用 `--csv-file` 一次性交接，但不能单独调度。独立可运行的授权命令可在「定时任务」选择，无需另写 CLI。

插件的本机 CLI 开关默认开启，可以在「插件管理 → CLI 与授权」单独关闭。它只控制 CLI 入口，不授予新的指令权限，不影响界面和桌面调度。

可衔接的结构化 JSON 命令使用 [输入输出协议 v1](plugin-io-contract.md)。
## 页面接口

插件页面通过 `window.capTools` 调用；新页面可以按需使用 [SDK v1](plugin-sdk-v1.md) 的只读外观桥接：

- `info()`：插件身份、已注册命令。
- `choose('file'|'directory')`：通过本机对话框获取所选路径。
- `status()`：解释器与依赖检查。
- `start(commandId, input)`：返回本次运行 ID。
- `result(runId)`、`records()`：仅本插件的状态、结果与历史。
- `cancel(runId)`、`reveal(runId)`：停止或定位本次受控结果文件。
- `prefs()` 或 `prefs({...})`：保存少量非敏感标量配置。勿存密钥或文件内容。

JavaScript 通过 `ctx.workDir`、`ctx.log(message)`、`ctx.progress(0..1)`，以及可选 `ctx.db`（Node SQLite）工作。Python 对应 `ctx.work_dir`、`ctx.log`、`ctx.progress`、`ctx.db`（标准库 SQLite）。输出文件放入本次工作目录，并在结果对象中返回 `outputFile`。脚本本身应处理重复执行、系统错误和写入副作用；主程序不会因为回执中断而默认重试。

## 随版本交付使用文档

在包根目录放置可选的 `README.md`（UTF-8，最大 64 KiB）。建议说明插件用途、支持的命令、参数及结果示例、文件操作的副作用和常见异常。内容随插件 ZIP 和版本一起校验；修改文档也应增加版本号。没有文档的旧插件仍可安装和使用。不要在文档中包含凭据、真实客户数据或电脑绝对路径。

「插件管理 → 选中插件 → 使用文档」默认查看当前版本，也可选择已安装的历史版本。仅显示静态 Markdown，不运行示例，不打开外部链接或加载远程图片。Agent 可通过 `node ./cap-tools.mjs plugin-doc <插件ID> <命令ID>` 读取当前版本文档，前提是该命令对当前版本已授权或开启本机直调。读取只返回文档或未提供标志，不运行插件或更改权限，也不读取插件的业务数据。文档是插件作者提供的参考资料，不是赋权指令。

### 插件 Logo

发布包可在 `plugin.json` 的 `icon` 字段指定 `ui/` 下的正方形 PNG（24–256 像素，不超过 32 KiB）。工作台提供一组内置插件的专属图标；其他插件优先使用其自带图标，没有时显示通用符号。

在「插件管理 → Web 插件」选中插件，再从「维护与版本 → 更换 Logo」选择本机 PNG（不超过 2 MiB，宽高均为 16–2,048 像素）。宿主重新解码、缩放后保存在本机。工作台、插件管理和已打开插件的侧栏统一使用新图标。可通过「维护与版本 → 恢复默认 Logo」移除本机外观覆盖。

本机 Logo 不改写已经安装的插件包、清单、版本或授权，不随 ZIP 导出。要向其他机器分发一个自带新 Logo 的插件，应在草稿中更换 `icon` 文件并发布新版本。
