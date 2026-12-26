# agent-web

A chat-style web UI for the opencode server, deployed as one private Cloud Run service.

```
browser ──IAP (Google login)──▶ gateway :8080 ──Basic auth──▶ opencode serve 127.0.0.1:4096
                                 │ verifies the IAP JWT against ADMIN_EMAILS
                                 └ serves the UI (dist/) and streams /api (SSE)
```

- **UI** (`src/`): React + Vite. It talks to the server only through `@opencode/client` on the same
  origin, so it never holds the server password.
  - Sidebar with sessions grouped by date
  - Centered conversation column with the composer docked at the bottom
  - Streaming text, collapsible tool calls and reasoning
  - Permission prompts (allow once, always, or reject; no "always" for tools that must ask each time)
  - Model picker and a stop button
- **Gateway** (`server/gateway.ts`, Bun): starts `opencode serve --service` on loopback with a random password
  and proxies `/api`, `/auth` and `/openapi.json` to it. It re-checks IAP for every request.
  `AUTH_DISABLED=1` turns the check off, for local runs only: the gateway then listens on this computer alone.
- The UI lives in its own package, so merging upstream (`anomalyco/opencode`) rarely conflicts with it.

## Local development

```bash
bun install                 # repository root
./run.sh server             # terminal 1: opencode server from source on :4096 (password "dev")
./run.sh dev                # terminal 2: http://localhost:5173 (Vite proxies /api with the password)
```

The model list comes from the server's environment: `GOOGLE_CLOUD_PROJECT` turns on Gemini on Vertex AI
through Application Default Credentials (`gcloud auth application-default login` locally, the runtime service
account on Cloud Run); provider keys such as `ANTHROPIC_API_KEY` add other providers. `DEFAULT_MODEL`
(`provider/model`) sets the default model, and `MODELS` (comma-separated `provider/model`) limits the model
picker to models the deployment can call.

## Deploy (Cloud Run)

```bash
cp deploy/config.example.env deploy/config.env    # project, ADMIN_EMAILS, IAP OAuth client, subdomain
deploy/setup-gcp.sh                               # once: runtime SA, Vertex AI access, Artifact Registry
./run.sh deploy                                   # Cloud Build → Cloud Run "agent"
deploy/setup-iap-domain.sh                        # once, after the first deploy: IAP + domain mapping
```

| Item | Value |
|---|---|
| Service | Cloud Run `agent`, private (IAP), min 0, max 1, 2 CPU / 2 GiB, CPU always allocated, timeout 3600 s |
| Image | Artifact Registry `<region>-docker.pkg.dev/<project>/agent/web` |
| Build | `deploy/cloudbuild.yaml` (context: repository root, `.gcloudignore`) using `deploy/Dockerfile` |
| IAM | `gcp-infra` layout: build as `app-deployer@`, runtime as `agent-run@` |
| Model | Gemini on Vertex AI via the runtime SA (`roles/aiplatform.user`), default `google-vertex/auto` (see [Auto](#auto)), location `global` |
| Other providers | add a secret `agent--<NAME>` and a `--set-secrets` line in `deploy/cloudbuild.yaml` |

### Limits

- With `STATE_BUCKET` set, the workspace and sessions are saved to Cloud Storage while they change and when the instance
  stops, and restored on the next start. During a deploy the new instance stands by until its first request, then asks the
  running one to save and leave (`server/state.ts`). A crash loses what changed since the last save.
  Replies a stop or crash cut off go on after the next start: only `--service` mode does that. Tools of the step that
  was cut off can run twice. The next start needs a request, since the instance count drops to 0 without any: a long
  run whose page is closed may pause until somebody opens the app. Without the bucket
  everything is lost when the instance stops.
  Clone repositories into `/workspace` and push your results.
- **Streams reconnect.** One event stream lasts at most one Cloud Run request timeout (1 hour). The UI
  reconnects and refetches after a drop.
- **An open page costs money.** Its event stream keeps the instance running and billed. A hidden page closes the stream
  once nothing has run on the server at two checks a minute apart (`src/standby.ts`), and reconnects when it is shown.
  A page left visible stays connected.
- **The agent can run shell commands** in the container as the `agent` user. Keep `ADMIN_EMAILS` to
  people you trust with that.

## Notifications

Settings → 완료 알림 subscribes a browser to Web Push (`server/push.ts`): a finished reply, a question or a permission
request notifies it unless that conversation is open in front of the user. Messages carry no conversation text. The
signing key and the subscriptions are in `agent-push.json` in opencode's data directory, so they are part of the saved
state; deleting the file turns every browser's notifications off. `PUSH_CONTACT` (`mailto:` or `https:`) sets the contact
push services see. iPhones offer notifications only to the app added to the Home Screen.

## Charts in replies

A ```` ```chart ```` block with JSON is drawn as a chart: bar, line, area, pie or scatter, with a tooltip, its numbers as a
table, and copying for spreadsheets. The instructions in `server/styles.ts` tell the model the format,
`src/chart.ts` reads it (Chart.js' shape too), and `src/components/Chart.tsx` draws it. What is no valid chart stays a code
block, and more than eight series show as a table. The CLI's model is not told, since a terminal draws none.

## Reply styles

답변 스타일 in the sidebar manages the prompts that say how replies are written: some come with the app, others are the user's
own, and one is in use in every chat. They are kept in `agent-styles.json` in opencode's data directory, so they are part of
the saved state. `server/styles.ts` writes the one in use to `agent-style.md` next to it, together with the reply language
(`AGENT_LANGUAGE`, default Korean) and what the chat can draw. opencode's config names that file under `instructions` and
opencode watches it, so a change counts from the next model step. The CLI has no reply styles.

## Flows

반복 업무 (`server/flows.ts`) are fixed steps for recurring work. Code moves from step to step:

| Step | |
|---|---|
| 에이전트 | works on a prompt with tools that only read; everything else is refused by the session's permissions |
| 검사 | another session judges the result; a failed one is sent back, at most twice |
| 승인 | waits for the user |
| 실행 | the agent with its usual tools, only right after 승인 |

- A run is a chat of its own (`ses_flow_…`). After a restart it goes on with the step it was at.
- A schedule starts runs only while the app is up. `deploy/setup-wake.sh` has Cloud Scheduler wake it at `WAKE_HOURS`; what came
  due in between starts then, or when the app is opened, within a day. Each wake is billed for the runs and up to 15 idle
  minutes, so put schedules on those hours instead of waking often. The job's account can call `/agent-api/wake` and nothing
  else, and that only starts flows the user scheduled.
- All runs of a day together may cost `FLOWS_DAILY_USD` (2); it is checked between steps, and each step has the budget per
  request besides. The day and the schedules follow `AGENT_TIMEZONE` (Asia/Seoul).
- The agent can suggest a flow in a chat (`suggest_flow`). It cannot run until the user looked at it and saved it.

## Agents with a duty

업무 에이전트 (`server/duties.ts`) have a goal, rules and a budget instead of steps, and find their work themselves. A shift
starts by a schedule, by hand, or when the user answers or tells the agent something:

1. **Plan**: the agent looks at the goal, its notes, its tasks and what the user said, and plans up to three tasks and two questions.
   It gets 40 tool calls for that, those inside its programs included; the plugin refuses the rest.
2. **Work**: each task is a run of `flows.ts`: it only reads, another session checks the result, and what is to be written waits
   for the user, who approves it, sends it back with a comment or refuses it. The next plan sees the reasons.
3. **Again** while tasks get done, three plans a shift at most. What waits for the user does not hold up the rest.

- A shift starts with a look back at what the user said since the last one: answers, corrections, reasons of refusals. The
  agent keeps what holds for later work as lessons (배운 것), at most two a shift, and follows them. It has no tools for that
  and sees only the user's words, so a page it read cannot teach it. Each lesson shows the words it is from; the user can
  change or remove it. The idea is the reflection of [Letta Code](https://github.com/letta-ai/letta-code).
- What the user reads is asked for in short, plain sentences without page ids (`STYLE`); `src/plain.ts` takes out what is left.
- A plan is data: it is read with limits and cannot give a task more rights than a flow has.
- The budget per day is part of `FLOWS_DAILY_USD` and checked before the agent works, so the step that crosses it still
  finishes, and its result is still checked, shown for approval and written.
- The agent writes its notes without asking. Only its own shifts read them, and the user can edit them.

## Memory

기억 (`server/memory.ts`) is sent with every chat, from `agent-memory.md` under opencode's `instructions`. The agent suggests
entries with `remember`; they count once the user agrees, since a page it read could otherwise plant instructions for every
later chat. This guards against mistakes and simple injection, not against an agent that edits the files in its shell.

"지난 대화에서 찾기" looks through what the user said in the chats of the last two weeks, or since the last look, and suggests up
to five more. It runs only when asked, without tools, and counts toward `FLOWS_DAILY_USD`.

## Agent loop

What agent-web adds to opencode's loop is in `plugin/`, configured by `server/loop.ts`:

| Limit | Default | Set with |
|---|---|---|
| Model steps per turn; the last one answers without tools | 30 | `AGENT_STEPS` (0: none) |
| Dollars per request, subagents, goal rounds and their reviews included. At 80% the model is told to wrap up, at 100% tools are refused | 1 | `AGENT_BUDGET_USD` (0: none) |
| The same call with the same result, with nothing new in between | 3 | `REPEATS` in `plugin/index.ts` |

The budget counts catalog prices, so models without a price never reach it. It starts over when a restart resumes a reply.

A message sent while the agent works is read at its next step; 끝난 뒤 keeps it for after the reply. 목표 turns a message
into a goal (opencode's `/goal`): a reviewer checks each reply and the agent goes on until the goal is met, at most 50
rounds. A restart pauses a goal.

A goal can have two terms, which are lines at the end of its text (`plugin/terms.ts`), so they work in the CLI's `/goal` too:

```
Check command: bun test
Budget: $3
```

- **Check command** (`plugin/goal.ts`): runs in the project folder before every review, for at most 5 minutes, and the reviewer
  sees its result. While it fails the goal cannot be called met. It runs without asking for permission, since the user wrote it.
- **Budget** replaces the usual dollars per request while the goal is active. Resuming a stopped goal starts it over.

## CLI

`./run.sh cli` installs opencode's TUI as `agent`, with the plugin above: Auto as the default model, the repeat guard, and
a budget of $5 per request without a step limit (`AGENT_CLI_BUDGET_USD`, `AGENT_CLI_STEPS`, read at install time). An
existing `~/.config/agent/opencode.json` is kept. After reinstalling, `agent service restart` moves a running background
server to the new version. MCP servers are added with `agent mcp add`, which saves them and signs in with OAuth.

Local models: opencode finds a running Ollama or LM Studio by itself. It takes the model's own context size, while Ollama
serves `OLLAMA_CONTEXT_LENGTH`, so set both to the same number or long tasks lose their beginning:

```bash
OLLAMA_CONTEXT_LENGTH=32768 ollama serve
```

```json
{ "providers": { "ollama": { "models": { "gpt-oss:20b": { "limit": { "context": 32768, "output": 8192 } } } } } }
```

Auto picks among models of one provider, so it does not mix local and cloud models.

## Managing conversations

Settings → 대화 lists every conversation to open, archive or delete, many at once; 전체 선택 takes all that match the search.
Archived ones leave the sidebar and search until they are restored. Deleting also removes subagent sessions, but not files
in the workspace, and older versions of the saved state in the bucket still hold what was deleted since.

## Prices

Settings → 가격 shows what each offered model costs in won, on one scale, with an example call to compare them by. Dollar
prices are the ones opencode counts costs with; it reads its catalog (models.opencode.ai) again every 5 minutes. The
exchange rate is the European Central Bank's daily one, from frankfurter.dev (`server/rate.ts`). 가격 최신화 asks for the
rate at once and reads opencode's prices again.

## Connectors

With `CONNECT_URL` they are kept in the [connection gateway](../agent-connect/README.md), out of the agent's reach:
`server/connect.ts` asks it for the connections every 30 s, opencode calls them with the service account's ID token, and
Settings → 커넥터 links to it and deletes the tokens left here. Writes are then approved there instead of in the chat.
What follows is without it.

Settings → 커넥터 adds remote MCP servers for every project (`server/connectors.ts`, `plugin/connectors.ts`). They are kept in
`agent-connectors.json` in opencode's data directory, so they are part of the saved state.

- A server that asks for a sign-in shows 로그인. opencode runs the OAuth and refreshes the tokens, which are in its database; the
  browser comes back to `https://<host>/agent-api/connectors/callback`. A server without dynamic client registration needs
  a client ID (and secret) made for that address.
- Or a fixed bearer token. It cannot be combined with OAuth.
- OpenWiki: add `https://<openwiki-mcp host>/mcp` under the name `openwiki`. `MCP_REDIRECT_HOSTS` of both OpenWiki services has
  to list this app's host. Under that name, every tool that writes asks first, each time (`ASK` in `server/loop.ts`), in
  the CLI too. Tools of other connectors run without asking.
- opencode's own schedules (automations) are off in the web app; [flows](#flows) are used instead.
- Tokens are not shown again in the app, but they are not encrypted beyond what the disk and the bucket do, and the agent's
  shell can read them. Give connectors the narrowest access that works.
- Removing a connector deletes its stored sign-in; revoke the access at the service too.

## Auto

`<provider>/auto`, the default, is not a model: `plugin/auto/` answers each step with one of three. `AUTO_MODELS`
(`provider/fast,balanced,strong`, one provider) sets them, by default Gemini 3.5 Flash-Lite, Gemini 4 Hydrogen and
Gemini 4 Neon; an empty value removes Auto. Under a reply, "Auto · …" opens to the model, the reason, the time and the
cost of every step.

- **At the start of a request** rules (length, code, lists, keywords) and the fast model's 1–3 rating of the request, at most
  2.5 s, make a score, and the score a tier. Greetings, regenerating (one tier up) and `explore` subagents skip the rating.
- **Within a request** the model stays: another one has to read the whole conversation without a cache. It goes up once
  after three failed tool calls in a row, and from strong to balanced once files are written, when that is cheaper with
  the lost cache counted. A model that fails rests for five minutes and its neighbour takes over.
- `plugin/auto/policy.ts` holds every number. The first ones are judgement, not measurements: change them from the log.

The log is `agent-auto.db` in opencode's data directory, so it is part of the saved state. It holds no conversation text.
`turn` has the features, the rating, the tier with its probability (one request in ten next to a bound takes the other
side, to compare), the outcome, the cost, and what the user did next: `regenerated`, `edited`, `switched:<model>` or
`continued`. `step` has the model, tokens, cost, times and failures of each call. For example:

```sql
SELECT policy, tier, count(*) requests, avg(cost) cost, avg((ended - started) / 1000.0) seconds,
  avg(feedback IN ('regenerated', 'edited') OR feedback LIKE 'switched:%') unhappy
FROM turn WHERE agent = 'build' GROUP BY policy, tier;
```
