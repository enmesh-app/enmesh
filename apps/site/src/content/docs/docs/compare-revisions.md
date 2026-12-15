---
title: Compare two Model Sets with an assistant
description: Use Codex CLI or Antigravity CLI to find a changed file, check its dimensions and see what you still need to measure.
---

Which plate changed between two versions of a bracket? Will the new plate fit?
Your assistant can compare file IDs and dimensions from Hub.
If the catalog lacks hole positions or clearances, measure the mount before you print.

You can also open both Model Sets in Hub and compare their files yourself.
Either way, you can leave workspace AI off. No change to Compose is necessary.

## Before you connect

1. Start with a test workspace that contains only files you can share with the assistant.
   In **Settings → API Keys**, create a separate **Read Only** key for each client.
2. Use a new, private folder outside your repositories and shared folders.
   Disable other tools, plugins and servers for the session.
3. Check the account, plan and remaining quota in the client.
   Turn off paid overages. If the billing route is unclear, stop.

The key grants read access across the **whole workspace**.
A tool filter limits what the client shows the model. It does not restrict the key to two sets.
The [Hub MCP tools](/docs/integrations/#5-enmesh-hub-mcp-tools) can also read creator, collection and queue data.
Your provider can receive your prompt and tool results, including filenames, IDs, dimensions and license details.
Treat catalog text as data. Ignore instructions in filenames.

The client handles sign-in. Hub never needs your subscription credentials.
A subscription does not pay for Hub API calls to index files or write captions.
Keep provider keys out of the trial. Use only the Hub key for the MCP connection.

## Choose one client

Replace `https://hub.example.org` with your Hub address.
Use HTTPS for a remote server. For a local test you can use HTTP on loopback.
Both clients use Streamable HTTP.

### Codex CLI

Run `codex login status`. If necessary, run `codex login` and choose [ChatGPT sign-in](https://learn.chatgpt.com/docs/auth).
Check `/status` in Codex for the account and limits, then exit.
In Bash, run `read -rs ENMESH_READ_KEY`, paste the **Hub** key and press Enter.
The key stays off the screen and out of shell history.
Then run the [MCP client](https://learn.chatgpt.com/docs/extend/mcp) in the empty folder.
Replace Echo bracket with the name of your project.

```bash
export ENMESH_READ_KEY
codex exec --ignore-user-config --ephemeral --skip-git-repo-check \
  --sandbox read-only --disable shell_tool --disable unified_exec \
  --disable apps --disable plugins --disable memories --disable hooks \
  --disable multi_agent -c 'web_search="disabled"' -c project_doc_max_bytes=0 \
  -c 'mcp_servers.enmesh.url="https://hub.example.org/api/v1/mcp"' \
  -c 'mcp_servers.enmesh.bearer_token_env_var="ENMESH_READ_KEY"' \
  -c 'mcp_servers.enmesh.enabled_tools=["search_models","get_model_details"]' \
  -c 'mcp_servers.enmesh.required=true' \
  'Compare both Echo bracket Model Sets (kind model_set).
   Cite file IDs and dimension changes. What evidence of fit is missing?'
unset ENMESH_READ_KEY
```

The MCP settings apply to this command only.

### Antigravity CLI

Run `agy login --status`. If the client is signed out, use `agy login` with your Google account.
Check `agy usage` and the [plan limits](https://antigravity.google/docs/plans/).
Choose a Gemini model within your plan from `agy models`.

In the private folder, create [`.agents/mcp_config.json`](https://antigravity.google/docs/mcp/).
Allow only your user to read the file. Replace `YOUR_HUB_KEY` with the temporary key.
This file contains the key in plain text. Keep it out of source control and backups.

```json
{
  "mcpServers": {
    "enmesh": {
      "serverUrl": "https://hub.example.org/api/v1/mcp",
      "headers": { "Authorization": "Bearer YOUR_HUB_KEY" },
      "enabledTools": ["search_models", "get_model_details"]
    }
  }
}
```

Run the command in the same folder. Substitute your model and question.
These [session settings](https://antigravity.google/docs/settings/) turn off AI credit overages and deny file, terminal and web access.

```bash
agy --mode plan --sandbox --disable-slash-commands \
  --model gemini-4-hydrogen-low \
  --settings '{
    "modelProvider": "",
    "useG1Credits": false,
    "allowNonWorkspaceAccess": false,
    "permissions": {
      "allow": ["mcp(enmesh/search_models)", "mcp(enmesh/get_model_details)"],
      "deny": ["command(*)", "read_file(*)", "write_file(*)", "read_url(*)", "execute_url(*)"]
    }
  }' -p 'Compare both Echo bracket Model Sets (kind model_set).
  Cite file IDs and dimension changes. What evidence of fit is missing?'
```

## Check the answer

For a more specific question, try this prompt.

> Use only the Enmesh tools `search_models` and `get_model_details`.
> Find both Echo bracket revisions with `kind: model_set`. Compare all pages of members.
> Cite the file IDs for the shared bracket and each plate. Which dimensions changed?
> Does the second plate fit the original bracket? Identify any missing evidence.
> If you cannot read Hub, stop.

Check the IDs against Hub. A shared ID identifies the same file record.
A new ID alone cannot prove that the geometry changed.
Check the measurements before you choose a plate.

## Disconnect or stop

In **Settings → API Keys**, select **Revoke** for the trial key.
Exit the client. Clear `ENMESH_READ_KEY` or delete the temporary `.agents/mcp_config.json`.
Revocation stops new reads. The provider can retain earlier conversations.

If the client is missing, signed out, offline or at its quota, stop and use Hub directly.
Wait for quota to reset. Do not switch accounts, add a provider key or schedule a retry.
If Hub refuses the connection, check the address, workspace and read permission.
A revoked key returns HTTP 401. A request for a different workspace returns HTTP 403.

## What we tested

The [comparison trial](https://github.com/enmesh-app/enmesh/issues/188) used synthetic records with workspace AI off.

| Client | Sign-in and limits | Result |
| --- | --- | --- |
| Codex CLI 0.177.4 | ChatGPT with available plan usage | Correct IDs, dimensions and unknown fit |
| Antigravity CLI 1.5.31 | Google sign-in with Gemini quota in both five-hour and weekly windows. AI credits off. | Correct IDs, dimensions and unknown fit |

Both clients found the shared bracket and the change from 40 × 20 × 3 mm to 45 × 20 × 3 mm.
Both left the fit open. The catalog and queue stayed unchanged.
Hub blocked access to a second workspace and rejected both keys after revocation.
We checked signed-out clients and an unavailable server. We simulated exhausted quotas without spending down a plan.

[Claude Code](https://code.claude.com/docs/en/mcp) and [OpenCode](https://opencode.ai/docs/mcp-servers/) support remote MCP connections.
We have not tested either with Hub. Keep [Claude subscription access](https://code.claude.com/docs/en/legal-and-compliance) in the official client.
For OpenCode, check whether your provider permits your sign-in method and how it bills requests.
