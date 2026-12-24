# Annotation Studio

A small self-hosted annotation queue for Chinese-speaking teams. Contributors claim records, save drafts and submit one or more findings. Reviewers classify each finding without seeing the original label or rationale. Disagreements return to the author. The dashboard counts accepted source records, while JSONL exports contain one row per accepted finding.

```sh
git clone https://github.com/hhh2210/annotation-studio.git
cd annotation-studio
npm ci --ignore-scripts
npm test
npm start
```

Use Node.js 24.2 or newer. Visit http://127.0.0.1:8080 and click 继续标注 to edit a draft. Submit it, switch users in the top right, and open 交叉复核 to review it. The default demo uses synthetic support tickets and has no identity protection.

## Bring your own data

Each [JSONL row](../examples/tasks.jsonl) needs a unique string id, dataset, title and query. Context is optional. The optional [label file](../examples/labels.json) holds two to nine pairs of names and descriptions.

```sh
npm run prepare-data -- pair examples/tasks.jsonl private/pair http://127.0.0.1:8080 examples/labels.json
PRIVATE_DIR=private/pair REQUIRE_AUTH=1 npm start
```

Stop the demo before starting the pair project. Open the two links in private/pair/invitations.json in separate browser sessions. The links contain decryption keys. Keep invitations local and distribute each link only to its intended participant. For remote use, supply your HTTPS origin in place of the loopback address.

## Feishu or Lark

The [auth module](../feishu.mjs) uses only Node built-ins. It verifies the registered tenant and Union ID, then checks the signed-in user's membership of the configured group. Register your HTTPS origin plus `/auth/feishu/callback`, enable the Bot capability, request `im:chat.members:read` as a user scope and release the app to the intended participants.

Copy [the settings example](../examples/team.example.json) to private/roster.json, replace its placeholders and choose feishu or lark. The first member owns the export action. Keep the app secret in your runtime secret store as LARK_APP_SECRET.

```sh
npm run prepare-data -- team examples/tasks.jsonl private/team private/roster.json
PRIVATE_DIR=private/team REQUIRE_AUTH=1 npm start
```

Use one instance behind HTTPS and persist DATA_DIR. The server delivers the team key to authenticated browsers. Treat private configuration, links and exports as sensitive. The UI is in Chinese. Automated OAuth tests use mocked providers. See [authentication](oauth.md) and [operations](deploy.md) for details.

## Versioned team datasets

See [the CLI guide](catalog.md). Run `node cli.mjs --help` to list commands. The admin API is disabled until you provision the verification digest printed by `init`. Keep the local token private. It authorizes full dataset access separately from end-user sign-in.

Sync accepts JSONL, a JSON array or stdin. Each row replaces the editable fields for its dataset, original ID and variant. Omitting a task leaves it alone. Inspect the dry run, then supply its digest with `--apply`. Archive and rollback follow the same two-step pattern. A named freeze includes the exact annotations at that point in time. Store a separate database backup.
