# Annotation Studio

小团队协作标注工作台。一个人整理原文、写下判断和依据，另一人独立选择标签。系统保留修改前的判断和复核意见，方便回查分歧。

[English quick start](docs/english.md) · [飞书与 Lark 接入](docs/oauth.md) · [部署和数据管理](docs/deploy.md) · [MIT 许可](LICENSE)

![使用虚构工单的任务大厅](docs/workspace.png)

## 三分钟走完一次标注

需要 Node.js 24.2+ 和 npm。在空目录运行以下命令。

```sh
git clone https://github.com/hhh2210/annotation-studio.git
cd annotation-studio
npm ci --ignore-scripts
npm run build
npm start
```

打开 [本机工作台](http://127.0.0.1:8080)，无需注册或配置外部数据库。示例使用 12 条虚构的产品反馈。公开演示中的成员可以任意切换，只适合体验。

1. 点「继续标注」查看第一条草稿。修改文本，确认右上角显示「已保存」，再提交。
2. 从右上角换一个演示身份，进入「交叉复核」。复核人看不到原标签、分类依据和待复核时的讨论。选择不同标签，任务会退回。
3. 切回原身份，查看意见并修改。再次提交，由另一位成员复核通过。
4. 在「团队进度」导出 JSONL，分别查看摘要和包含复核历史的完整标注。

![左侧原文与右侧标注表单](docs/annotate.png)

## 使用自己的任务

| 场景 | 启动入口 | 身份和数据 |
| --- | --- | --- |
| 体验 | `/` | 虚构内容，独立演示房间，前台约每 3.5 秒同步 |
| 两人试标 | `/study` | 两条独立邀请链接，浏览器解密题包 |
| 团队协作 | `/team` | 飞书或 Lark 登录、项目名单、实时在群检查 |

配置私有模式后，根路径自动进入对应登录页，演示 API 关闭。服务器只提供静态构建目录里的资源。请把真实材料放在仓库外或被忽略的 `private/` 下，不要改写公开样例。

输入为 UTF-8 JSONL，每行一条，支持可选的 variant。保留原始 `id` 用于结果关联，`context` 可省略。额外字段会被丢弃。当前导入器适合 1 至 500 条、总计不超过 4 MiB 的小型任务集。

```json
{"id":"ticket-17","dataset":"网页端","title":"导出文件名","query":"能否让导出的文件带上日期？","context":"现版本使用固定文件名。"}
```

以下命令用虚构内容和[自定义二分类标签](examples/labels.json)创建本地双人项目。请先停止上面的演示进程。

```sh
npm run prepare-data -- pair examples/tasks.jsonl private/pair http://127.0.0.1:8080 examples/labels.json
PRIVATE_DIR=private/pair REQUIRE_AUTH=1 npm start
```

在本机打开 `private/pair/invitations.json`，将两条链接分别放进两个浏览器会话。每个人只拿自己的链接。远程部署时将命令中的地址替换成实际 HTTPS 域名，仅把 `project.json` 挂载到服务器。生成器拒绝覆盖旧项目。

标签文件是 2 至 9 对「名称、说明」组成的数组，省略时采用默认标签。每条原文支持 1 至 5 个标注项。每项有摘要、标签、分类依据、验收判据和证据位置。非输入状态下，数字键选择标签，Ctrl 或 ⌘ 加 S 保存，Ctrl 或 ⌘ 加 Enter 提交。

## 增量更新和冻结

团队项目配置一次管理权限后，可以从任何可信管理员电脑预览增量变更、按计划应用和回滚。每个任务用数据集、原始 ID 和变体联合标识。只传需要变化的行，已有标注会保留。见 [CLI 配置和数据版本语义](docs/catalog.md)。

```sh
node cli.mjs status
node cli.mjs sync changes.jsonl --dry-run
node cli.mjs history
node cli.mjs freeze pilot-01
```

## 二次开发

| 入口 | 用途 |
| --- | --- |
| [feishu.mjs](feishu.mjs) | 独立的 OAuth、会话和群成员校验，只依赖 Node.js 内置模块 |
| [prepare.mjs](prepare.mjs) | 校验输入，生成加密题包和私有访问配置 |
| [server.mjs](server.mjs) | SQLite、原子领题、草稿版本检查、复核和历史 |
| [model.mjs](model.mjs) 和 [src/editor.jsx](src/editor.jsx) | 字段、标签和交互 |
| [test.mjs](test.mjs) | 并发、重启、访问隔离、OAuth 模拟、加密题包和导出测试 |

运行 `npm test` 构建并执行测试，无需飞书凭据。单进程、单副本部署。正式使用前请阅读[访问边界与备份说明](docs/deploy.md)。客户端依赖及字体的许可见 [public/licenses.txt](public/licenses.txt)。
