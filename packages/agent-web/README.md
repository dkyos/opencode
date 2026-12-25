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
  - Permission prompts (allow once, always, or reject)
  - Model picker and a stop button
- **Gateway** (`server/gateway.ts`, Bun): starts `opencode serve` on loopback with a random password
  and proxies `/api`, `/auth` and `/openapi.json` to it. It re-checks IAP for every request.
  `AUTH_DISABLED=1` turns the check off, for local runs only.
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
| Model | Gemini on Vertex AI via the runtime SA (`roles/aiplatform.user`), default `google-vertex/gemini-3.5-flash-lite`, location `global` |
| Other providers | add a secret `agent--<NAME>` and a `--set-secrets` line in `deploy/cloudbuild.yaml` |

### Limits

- With `STATE_BUCKET` set, the workspace and sessions are saved to Cloud Storage while they change and when the instance
  stops, and restored on the next start. During a deploy the new instance stands by until its first request, then asks the
  running one to save and leave (`server/state.ts`). A crash loses what changed since the last save. Without the bucket
  everything is lost when the instance stops.
  Clone repositories into `/workspace` and push your results.
- **Streams reconnect.** One event stream lasts at most one Cloud Run request timeout (1 hour). The UI
  reconnects and refetches after a drop.
- **The agent can run shell commands** in the container as the `agent` user. Keep `ADMIN_EMAILS` to
  people you trust with that.

## Notifications

Settings → 완료 알림 subscribes a browser to Web Push (`server/push.ts`): a finished reply, a question or a permission
request notifies it unless that conversation is open in front of the user. Messages carry no conversation text. The
signing key and the subscriptions are in `agent-push.json` in opencode's data directory, so they are part of the saved
state; deleting the file turns every browser's notifications off. `PUSH_CONTACT` (`mailto:` or `https:`) sets the contact
push services see. iPhones offer notifications only to the app added to the Home Screen.

## Domain packs

`domains/<id>/` holds what the agent needs to answer in one area: `SKILL.md` (when and how) `pack.json` (what the settings screen shows)
and `mcp.ts` (a stdio MCP server over `<DOMAIN_DATA_DIR>/<id>.sqlite`). `server/domains.ts` turns the packs into opencode config; a pack without its
data file is left out. `./run.sh server` loads them from disk. On Cloud Run the
gateway fetches the data from `gs://<STATE_BUCKET>/domains/` at start, so upload it with `./run.sh data` and then deploy;
if that fails, the chat still starts without the domain.

- `pharm`: Korean medicine lookups. Build the data with `./run.sh kms` in the prepharm repository, expected next to this
  one (or set `DOMAIN_DATA_DIR`). Interaction notes marked `reviewed: false` come from an unreviewed draft.
  The user's own health records (medicines, allergies, conditions, reviews, notes, birth date, pregnancy) are kept in
  `health.db` in opencode's data directory. `check` and `info` always apply them. They are personal data: tool results
  go to the model provider and stay in the session history, so deleting a record does not remove those copies.

`PHARM_DB=<path>/pharm.sqlite bun test` also checks the known risky pairs against the real data.
