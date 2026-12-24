# 飞书与 Lark 登录

`feishu.mjs` 是单独的 Node.js 模块。不依赖 React、SQLite 或平台 SDK。团队入口需要同时满足三项条件。

1. 用户在飞书或 Lark 应用的可用范围内。
2. 登录身份匹配项目名单中的租户与 Union ID 组合。显示名只用于界面展示。
3. 用当前用户的令牌检查指定群组，平台明确返回仍在群内。

## 配置应用

在[飞书开放平台](https://open.feishu.cn/app)或 [Lark 开发者后台](https://open.larksuite.com/app)创建自建应用。将应用的可用范围限制到本次参与人员。

- 在安全设置中添加完整 HTTPS 回调 URL，例如 `https://annotation.example.org/auth/feishu/callback`。更换域名时同步修改平台回调与下文的 `origin`，移除不再使用的回调。
- 启用 Bot 能力，发布配置。申请用户身份的 `im:chat.members:read`。本项目只查询登录用户的在群状态，不读取或发送群消息。权限和应用可用范围可能分别需要审核。
- 在运行环境的密钥管理中设置 `LARK_APP_SECRET`。这项凭据只给后端，不能放进 Git、前端环境变量、截图或命令行参数。

## 准备题包

先完成 [README](../README.md) 里的依赖安装和构建。在仓库根目录运行以下命令。请把示例地址和用户换成自己的实际配置，原始名单保存在本地。

```sh
umask 077
mkdir -p private
cp -n examples/team.example.json private/roster.json
```

编辑 `private/roster.json`。国内飞书用 `region: "feishu"`，国际版用 `region: "lark"`。两者切换的是授权和 API 域名，回调路径统一用 `/auth/feishu/callback`。使用 `https://` 开头、不带路径和结尾斜线的 `origin`。填写 App ID、群 ID 和有权参与的成员，首位是导出负责人。

已有授权的维护者可以通过[获取群成员](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-members/get)核对名单。指定 `member_id_type=union_id`，将返回的 `member_id` 写入成员的 `union_id`，同时保留 `tenant_key`。检查分页、重名和所属组织。请使用同一开发者主体下的标识。可选的本机核对命令如下，输出只保存在被忽略的目录。

```sh
lark-cli im chat.members get --as user --chat-id "$CHAT_ID" \
  --member-id-type union_id --page-size 100 > private/members.private.json
```

确认名单后生成题包。最后一个参数可以替换为自己的标签文件或省略。

```sh
npm run prepare-data -- team examples/tasks.jsonl private/team private/roster.json examples/labels.json
PRIVATE_DIR=private/team REQUIRE_AUTH=1 npm start
```

配置反向代理将该域名转发给服务，并透传 Cookie 和 Origin。访问根路径后应先进入 `/team`，登录后看到题目。新部署建议先用受控的测试成员验证在群与非成员路径，再开放团队可用范围。

## 单独复用鉴权

```js
import { feishu, memberHash } from './feishu.mjs'

const login = feishu({
  region: 'lark',
  origin: process.env.SITE_ORIGIN,
  appId: process.env.LARK_APP_ID,
  appSecret: process.env.LARK_APP_SECRET,
  chatId: process.env.LARK_CHAT_ID,
  roster: members.map(({ name, tenant_key, union_id }) => ({
    name,
    hash: memberHash(tenant_key, union_id),
  })),
})
```

将 `/auth/feishu/` 下的请求交给 `await login.route(req, res)`。在同源 POST 业务接口里调用 `await login.access(req)`，使用返回的成员下标做权限判断。身份来自服务器会话，请勿信任客户端提交的身份。接入示例及 HTTP 错误处理见 [server.mjs](../server.mjs)。回调完成时模块将浏览器引回 `/team`。

登录使用授权码、一次性 state、浏览器绑定的流程 Cookie 和 S256 PKCE。服务端调用 v2 换码，读取用户身份，判断在群状态。会话 Cookie 为 Secure、HttpOnly、SameSite=Lax。登录流程最长 5 分钟，会话最长 2 小时，在群结果最多缓存 60 秒。检查失败时拒绝请求。退出使用同源 POST `/auth/feishu/logout`。服务重启会清除会话。

## 排查

| 症状 | 先查哪里 |
| --- | --- |
| 平台提示无权使用应用 | 检查版本是否已发布、用户是否在应用可用范围内 |
| 跳回旧域名或登录循环 | 核对回调、origin、浏览器 Cookie 和反向代理，确认只有一个副本 |
| 20049 | 检查授权时的 S256 challenge 与换码时的 verifier 是否对应。本实现使用 v2 兼容路径，迁移令牌端点前应在目标租户实测 |
| 232025 | 检查 Bot 能力是否已启用并发布 |
| 名单不匹配 | 确认使用的是 Union ID 和同一租户标识，区分应用内的 Open ID |

国内飞书的授权、换码和在群查询曾在原应用实测。独立仓库的测试模拟上游响应，覆盖两个区域。国际版没有使用真实租户验证。

| 官方接口 | 飞书 | Lark |
| --- | --- | --- |
| 获取授权码 | [说明](https://open.feishu.cn/document/common-capabilities/sso/api/obtain-oauth-code) | [Guide](https://open.larksuite.com/document/common-capabilities/sso/api/obtain-oauth-code) |
| v2 换码 | [说明](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/get-user-access-token) | [Guide](https://open.larksuite.com/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/get-user-access-token) |
| 用户身份 | [说明](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/authen-v1/user_info/get) | [Guide](https://open.larksuite.com/document/uAjLw4CM/ukTMukTMukTM/reference/authen-v1/user_info/get) |
| 在群状态 | [说明](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-members/is_in_chat) | [Guide](https://open.larksuite.com/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat-members/is_in_chat) |
