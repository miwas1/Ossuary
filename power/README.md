# The Ossuary power

A Kiro power in the Agent Plugins format (plan §9): `plugin.json`, `mcp.json` and two Skills.

- `skills/raise-a-body/`: picks a product code, runs `pnpm create-ossuary`, checks `product.yaml` and seeds an eval set.
- `skills/ossuary-rules/`: the house rules.
- `mcp.json`: the local MCP endpoints of Echo (3000), Exhume (3001) and Séance (3002). The key comes from `${OSSUARY_MCP_KEY}` in your environment.

## Install

In Kiro, open Powers, choose Add Custom Power, then Import power from a folder, and select this `power/` folder. Saying "new ai app" or "raise a body" activates it.
