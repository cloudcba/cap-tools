# 第一个 Cap Tools 插件

这页供第三方开发者和 Codex 使用。目标是做一个带独立页面、可验收、可交给另一台电脑安装的 Web 插件。无需修改宿主。以下步骤基于 Cap Tools 0.3.0 开发基线、Host API v1 与页面 API v1；只有可信来源的插件才应执行，业务脚本不是系统级沙箱。

接口版本、页面类型及主题协作见 [插件 SDK v1](plugin-sdk-v1.md)。

## 1. 选一个起点

| 起点 | 适合 | 默认 |
| --- | --- | --- |
| **仅界面**（`ui`） | 只在工具窗口使用；需要文件选择、交互确认或插件业务库的操作，通常从此起步 | 命令不出现在 CLI |
| **界面 + CLI**（`cli`） | 还想让本机 Codex 调用同一条确定性命令 | 声明 `automation: {}`，不自动授权 |

**只有桌面程序：** 打开「插件工坊」，选择「界面插件」「界面 + CLI」或「从已有插件升级」。新插件填写显示名称即可，ID 和版本有默认值，也可在展开后修改。进入草稿后，可以「打开开发对话」，补充需求后再发送；项目文件权限仍需明确允许，只能读取受限文本和新建文件，不能覆盖已有文件。需要直接编辑现有源码时，使用「打开目录并复制说明」，把同一草稿交给外部 Codex 或编辑器，只编辑 `plugin/`。回工坊「校验并进入验收」，核对只读预览和样例结果，然后到「交付」导出或确认本机发布。

**使用源码仓库：** 安装 Node.js 22.13+ 并在仓库根目录执行 `npm ci`，然后运行：

```sh
npm run scaffold:plugin -- ./my-tool local.my-tool "我的工具" --template ui
```

希望同时支持 CLI 时，用 `--template cli`。两个起点都可直接运行 JSON 格式化，有包内 README、成功用例和预期失败用例。已授权的本机开发 CLI 也可用 `draft-new`，从 stdin 传入 `{"plugin":"local.my-tool","name":"我的工具","template":"cli"}`；`draft-check` 只做静态自检，不能试跑、安装或发布。

## 2. 改四处，保持同一条命令

- `plugin.json`：稳定 ID、目标版本、页面入口、运行入口和命令参数约定。
- `ui/`：自己的 HTML、CSS、JS，用 `window.capTools.start(命令ID, 参数)` 调命令并取得运行 ID，再用 `window.capTools.result(运行ID)` 查询状态；成功后从记录的 `result` 读取结构化输出。模板页面示范如何处理进行中、失败与完成。资源随包提供，不用 CDN。
- `main.mjs` 和 Schema：实现 `run(input, ctx)`，让输入输出符合 Schema。先不写真实文件或外部系统。
- `README.md` 和 `acceptance.json`：记录适用宿主、参数、结果和异常；保留已发布版本的回归用例。没有发布过的新草稿可替换模板用例，改用当前功能的真实预期，至少一条成功和一条失败。预期拒绝的样例输入仍须符合输入 Schema，再由业务逻辑拒绝；结构上不合法的样例会被验收器当作配置错误。

要开放 CLI，只为可独立、无需外部文件授权或人工确认的确定性命令声明 `automation`；使用插件 SQLite 的插件不走该通道。插件管理展示「支持」和「授权」是两回事。带受控上游输入的命令只可作为流程步骤。参见[插件契约](plugins.md)及[输入输出协议](plugin-io-contract.md)。

## 3. 校验并验证最终 ZIP

在工坊「校验草稿 → 打开只读预览 → 运行样例验收」，审阅后「导出候选 ZIP」。预览不会运行脚本。源码方式使用同样的导入校验或打包逻辑，无需外部压缩软件：

```sh
npm run pack:plugin -- ./my-tool ./my-tool.zip
npm run check:plugin -- ./my-tool.zip --strict
npm run check:plugin -- ./my-tool.zip --strict --run-fixtures
```

打包不运行插件、不覆盖已有 ZIP。第二行在临时工作台做实际导入检查，也不运行代码。第三行只对**已审阅且可信**的包使用：它以本机账户跑符合条件的 JS 合成样例。JSON 中 `importCheck` 是导入验证，`fixtureCheck` 是样例结果；`nativeAppVerified:false` 不代表桌面应用已验收。Python、文件选择、交互确认或 SQLite 用例须另做人工验证。

用干净的桌面环境导入**同一份 ZIP**，打开页面，复核你自己插件的成功和失败案例（未修改的 JSON 模板才使用「格式化有效 JSON」「无效 JSON 报错」）。如果承诺 CLI，就在「开放 CLI」启用、授权该版本，再用 `doctor --json → list → describe → run → result` 验证；未授权和仅界面的命令不得暴露。Windows/macOS 各自记录实测，不把打包或其他平台的测试算成通过。

## 4. 交付或升级

给收件人最终 ZIP、适用宿主版本、使用说明和实际验收记录。ZIP 根目录直接含 `plugin.json`，不包含凭据、真实数据或正式业务库；不要让用户解包后用浏览器打开界面。
升级从已发布版本创建开发草稿，保持 ID、递增版本，更新文档并重跑回归用例。SQLite 结构如需变更，走[受限数据迁移](plugin-database.md)；切回代码版本不会合并两代数据库。新版本 CLI 权限需重新授权。本机发布和对外分发由用户决定，模板不会代劳。
