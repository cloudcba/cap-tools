# Cap Tools 图标与安装包

Cap Tools 使用墨绿与亮绿的折叠丝带 C。应用内使用透明底标识，保留层次；系统图标共用轮廓，使用浅薄荷底与扁平色块，优先保证小尺寸的开口和对比。

- 矢量源文件：`renderer/assets/cap-tools.svg`，侧边栏直接使用。
- Windows：`build/icon.ico` 覆盖 16、24、32、48、64、128、256 px。应用、NSIS 安装程序和卸载程序使用同一个图标。
- macOS：`build/icon.icns` 包含普通和 Retina 尺寸，打包到应用资源。
- Linux 与本地开发窗口：`renderer/assets/cap-tools.png`（256 px）。

修改透明底 SVG 后，桌面底板和扁平色由生成脚本应用。可用 Inkscape 和安装了 Pillow 的 Python 3 环境运行 `python3 tools/build-branding.py` 重新生成资源。提交更新后的源文件与生成结果。日常启动和打包直接使用仓库内的资源，不要求安装 Inkscape 或 Pillow。

验证：`node --test test/branding.test.mjs` 检查安装器配置、各种图标容器的签名和尺寸。
