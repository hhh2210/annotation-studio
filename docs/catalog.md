# 团队题库与命令行

团队项目可以增量更新题库，不必为每次更新重新构建镜像。此功能只作用于飞书或 Lark 团队入口。双人邀请的题面密钥只在受邀端，不能用这套接口同步。

## 一次性配置

先按 [OAuth 指南](oauth.md) 准备团队题包，保持原有的 `group.json`、密钥、成员顺序和持久卷。首次启动从原题包建立 v1，不重排已有题号。升级前请用 SQLite 在线备份或停服复制数据库，并将题包和密钥分开保管。团队数据库一旦有新版，不能只回退到看不懂版本表的旧代码。

在可信管理员的电脑上运行一次。示例均在仓库根目录执行，URL 要替换为部署的 HTTPS 域名。

```sh
node cli.mjs init --url https://annotation.example.org --pack private/team/group.json
```

命令生成本地访问令牌，保存在 `~/.config/annotation-studio/config.json`，不会覆盖已有配置。将命令输出的 **STUDIO_ADMIN_SHA256** 设置到服务端环境变量并重启。输出仅包含验证用的摘要。多个项目请使用 `--config FILE` 或环境变量 `STUDIO_CONFIG` 选择独立文件。CLI 不跟随重定向，换域名时需同步修改本机配置。HTTP 仅用于本机回环测试。

管理接口默认关闭，独立于浏览器登录。令牌持有者可以修改整个题库，读取未提交的草稿和历史明文，且无需通过群成员登录。这是单独的管理员权限，不能分发给标注人员。请对管理路径 `/admin/catalog` 限制网络来源与请求速率，不在代理中记录请求头或正文。轮换时生成新的配置并替换服务端摘要，撤销时移除该变量。

## 第一次同步

```sh
node cli.mjs status
node cli.mjs history
node cli.mjs pull --out private/before.jsonl
node cli.mjs freeze before-edit
```

编辑下载的文件，可只保留需要更新的行。每条是完整任务，不能只提供修改过的字段。新增任务使用如下格式。也可像首次导入使用 `id` 代替 `source`。不要把界面上的短编号当作原始 ID。

```json
{"dataset":"Inbox","source":"ticket-42","variant":"default","title":"离线下载","query":"断网后还能打开记录吗？","context":"当前版本提供离线阅读。"}
```

```sh
node cli.mjs sync private/before.jsonl --dry-run
node cli.mjs sync private/before.jsonl --apply "$PLAN"
```

先检查预览中的具体变动、原标注状态与数量，再将本次输出的 `plan` 值设为 `PLAN`。加 `--dataset Inbox` 可筛选文件中的单个数据集，预览与应用使用同样的参数。输入也可以是 JSON 数组，或用 `-` 从标准输入读取。可用 `npm run catalog -- status` 调用同一入口。

- `dataset + source + variant` 经 Unicode NFC 规范化后确定稳定 ID。省略 variant 等价于 default。保留下载文件中的 stable_id 和 task_version 能检测意外换键及过期编辑。新增时不要复制这两个字段。
- 每行重新提交完整的 title、query、context，省略 context 表示清空。私有更新接口只接收约定字段。源 ID 或数据集改名属于新增，需要另外归档原记录。
- 缺席的任务不删除。相同内容重传不会生成版本。改题保留已有内容，有标注人的任务退回修改，须重新提交和复核。历史版本仍包含修改前的原始状态。
- 预览不写入。计划绑定项目、当前版本、更新内容和完整的标注状态。有人保存、留言或更新题库后，旧计划返回冲突，重新预览即可。一个批次要么完整提交，要么全部回滚。
- 旧页面会拒绝过期写入并提示刷新。上线新题库前请让成员保存草稿。未保存的本地文本要在刷新前另存。

## 快照、导出和回滚

```sh
node cli.mjs archive "$STABLE_ID"
node cli.mjs archive "$STABLE_ID" --apply "$ARCHIVE_PLAN"
node cli.mjs rollback 1
node cli.mjs rollback 1 --apply "$ROLLBACK_PLAN"
node cli.mjs freeze pilot-01
node cli.mjs export --freeze pilot-01 --out private/pilot-01.jsonl
node cli.mjs export --freeze pilot-01 --mode accepted --out private/accepted.jsonl
node cli.mjs pull --version 1 --out private/v1.jsonl
```

- 归档保留任务和标注，禁止清空整个题库。重新同步同一任务可恢复。回滚会新增版本，恢复指定版本的题面。内容不同的题恢复目标版本结束时的标注，同一内容保持最新进度，后来新增的题转为归档。回滚前的状态仍可通过 `export --version` 查到。
- 题库版本只在内容或上架状态变化时递增。当前版本的标注仍在变化，历史版本的标注取该版本结束时的快照。需要固定一个时刻的结果时使用 `freeze`，名称不可覆盖。快照包含题面、全部状态、评论、复核历史、标签和当时的成员映射。读取时验证校验值。
- `pull` 只返回上架的题面。`export` 默认输出含归档题的全量明文记录，包括标注人及复核人。成员下标从 0 开始。`--mode accepted` 只输出通过复核且仍上架的摘要和中性 ID，每项一行。完整导出中包含项目版本，摘要文件请在文件名中注明对应快照。CLI 拒绝覆盖文件。
- 初始准备工具限制 500 条，增量更新后最多 5000 条（含归档）且题面总量不超过 8 MiB。每版与冻结点保存整份快照，需监控磁盘。当前服务按单进程、单副本设计，不能并行运行多个写入实例。冻结点与在线数据同库，不能代替异地备份。
