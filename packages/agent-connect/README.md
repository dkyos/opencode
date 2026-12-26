# agent-connect

The connection gateway of [agent-web](../agent-web/README.md): it holds the tokens of the MCP servers the user connected,
grades their tools and asks the user before a write. The agent can use a shell, so anything the chat app holds or decides
is in the agent's reach. This is a separate service, with an account, a database and a key of its own.

```
user  ──IAP (Google login)──▶ connect      connections, grades, approvals, log
                                 │ Firestore "connect", every record sealed with connect--MASTER_KEY
agent ──ID token (agent-run)─▶ connect-mcp ──token──▶ MCP servers
```

With a hub ([agent-hub](../agent-hub)) everybody has connections of their own, and the pages are at the address of the
hub's: it signs people in and passes on what they ask for, with a token that says who it is. A cell's token does not open
them, so an agent cannot approve its own writes.

## Services

The list of services (`src/services.ts`) connects one with a click: the address, the scopes and the app are known, and the
browser goes on to the sign-in. Any other server is added by its address.

- Notion, Linear and Atlassian register the gateway by themselves. Google does not: the operator makes an OAuth client
  (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`), and until then Calendar and Drive are shown but cannot be connected.
  `OPENWIKI_URL` adds an OpenWiki.
- The operator's client is kept out of people's records, and its secret goes to Google's token address only.
- Calendar and Drive are read-only: no scope that writes is asked for. Tools of theirs that are known to read count as
  confirmed after the sign-in, unless the user graded them before or they changed since. At the other services every tool
  waits for the user.

## Tools

| Grade | |
|---|---|
| read | runs at once, and is logged |
| write | every call waits for the user's approval |
| block | is not offered, and refused |

- Until the user confirms a grade, a tool counts as a write, or as blocked when it removes things. A tool whose name,
  description or schema changed has to be confirmed again.
- A read-only connection never writes. A brokerage connection is always read-only, and its order tools stay blocked
  whatever their grade. Brokerages are told by name or address (`isBroker` in `src/policy.ts`) or marked by the user.

## Approvals

A write answers with a link. The page shows where it goes and everything that is sent, hidden characters included. The
call is made with what was shown, not with what the agent sends afterwards, once, within 10 minutes. When it was cut off
midway its result is unknown, and it is not repeated.

## What it does not do

- It cannot keep what the agent read from leaving: the agent's shell has the internet.
- It cannot tell one agent or chat from another; the session in an approval is what the chat app says.
- Other accounts of the project with access to all of Firestore can delete records or put an older copy back. They can
  neither read nor make one.

## Local development

`./run.sh dev`, without sign-in and on this computer only. Then, in `packages/agent-web`, start the server and the UI with
`CONNECT_URL=http://localhost:8091`.

`bun test` runs a real MCP server and client against it. With `FIRESTORE_EMULATOR_HOST=127.0.0.1:8099` and the emulator
(`gcloud emulators firestore start --host-port=127.0.0.1:8099`) the store is tested against Firestore too.

## Deploy

```bash
# in packages/agent-web/deploy/config.env: CONNECT_ADMIN_URL=https://connect.<your domain>
deploy/setup-gcp.sh        # once: account, database, key, registry
./run.sh deploy            # Cloud Run "connect" and "connect-mcp"
deploy/setup-services.sh   # once: who may call them, IAP, domain
```

Then add the connections at CONNECT_ADMIN_URL, set `AGENT_CONNECT_URL` (printed by the last script) in the same file and deploy
agent-web. In its settings, delete the tokens left from before. OpenWiki needs the new host in `MCP_REDIRECT_HOSTS`.

The key must not be replaced or lost: nothing in the database can be read without it, and every connection has to be
added again.
