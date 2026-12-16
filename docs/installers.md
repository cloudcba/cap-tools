# Cap Tools 桌面安装

## Windows x64（NSIS）

运行安装程序，在「桌面快捷方式」页按需要勾选「在桌面添加 Cap Tools 快捷方式」。默认不勾选；开始菜单入口不受此选项影响。静默安装和更新模式不显示选择页，不会添加新桌面图标。

已有同名快捷方式不会被安装程序覆盖或替换。不勾选也不会删除已有链接。卸载仅移除可识别且未被改动的本版安装程序创建的桌面快捷方式，保留以前版本、由用户创建或后续被修改的同名快捷方式。普通卸载不删除本机工作台数据。

在目标 Windows 上运行 `npm run pack:win -- --publish never` 生成 NSIS 安装器。交付应在干净用户环境分别测试勾选、不勾选、同名冲突、应用更新和卸载；确认开始菜单正常，且原插件与数据可见。

## macOS（DMG）

打开 DMG，将 Cap Tools 拖入「应用程序」。DMG 是拖拽安装，不会出现安装选项页，也不会自动在桌面添加图标。需要固定入口时，打开 Cap Tools 后，在程序坞图标上点右键，选择「选项 → 在程序坞中保留」。如果需要桌面入口，也可在访达「应用程序」里为 Cap Tools 制作替身，再把替身移动到桌面。

在目标 macOS 上运行 `npm run pack:mac -- --publish never`。对外分发前应按团队发布流程完成签名、公证和实机验收；不要通过关闭系统安全设置绕过签名验证。

## 安装版的 CLI 运行时

Windows x64、macOS arm64/x64 的安装版随包提供 Node.js CLI 运行时及许可文件。直接复制「开放 CLI → 复制给 Agent」生成的命令，不需要修改 PATH 或另装 Node.js / Python。独立下载的 CLI **脚本 ZIP** 不含运行时。

打包时 Electron Builder 的 `afterPack` 钩子会在签名前嵌入对应目标架构的官方 Node.js 运行时，SHA-256 校验失败或缺件时中止打包。运行时版本和校验值见 `build/pack-cli-runtime.mjs`；更新时核对 Node.js 官方发布的 `SHASUMS256.txt` 和对应许可证。构建默认从 Node.js 官方站点和 Node.js 官方 GitHub 源码获取文件；离线构建可设置 `CAP_TOOLS_CLI_RUNTIME_CACHE`，放入脚本规定文件名的原始官方文件，仍进行同样的校验。运行安装版不会联网下载运行时。macOS 使用系统 `tar` 在打包阶段提取可执行文件，普通用户不需安装构建工具。不要修改 Electron fuses 或关闭系统安全设置来启用此入口。

安装包发布前请执行[真机接入验收](acceptance.md#安装版-cli-与第三方作者交付验收)。
