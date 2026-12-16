# GitHub 连接器

入口：「插件管理 → 连接器 → GitHub」。输入公开仓库完整名称，例如 `octocat/Hello-World`，按回车或点击「查询仓库」。仓库概况显示默认分支、简介、主要语言、许可、收藏和派生计数、最近推送和仓库地址；同时查询最新正式发布，不把草稿、预发布或 Git 标签当作正式发布。

本连接器只接受 `owner/repository`，不接受 URL；请求仅发往 GitHub 的公开仓库 API，不登录、不读取 Token、不访问私有仓库、不修改仓库。页面内容不保存，不提交给模型。若仓库迁移或重命名，请输入当前名称重试。GitHub 可能限制匿名访问；正式发布查询失败时仍保留已获取的仓库概况，并注明无法确认，不误报为「没有发布」。

接口：[GitHub：获取仓库](https://docs.github.com/en/rest/repos/repos#get-a-repository)、[GitHub：获取最新正式发布](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)、[GitHub：REST API 限流](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)。

本机运行 `node --test test/github-connector.test.mjs`，以模拟响应验证域名、无重定向、公开限制、正常仓库与发布结果、没有发布、限流、回包上限及错误处理。真机验收时可用已知公开仓库测试查询，私有仓库必须失败，且应用不能提示输入凭据。
