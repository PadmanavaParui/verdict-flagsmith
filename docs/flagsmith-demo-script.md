# Demo video: Verdict's flag gate (about 2 minutes)

Before recording: `new_checkout` should be off in Production and `kill_switch_payments` off (they are, as of the last test run). Set them through Verdict's Undo or leave them: changing them by hand in Flagsmith makes the next agent proposal for that flag escalate under RECENT_MANUAL_CHANGE, which is correct but changes the story. Open three tabs: Verdict's **Flags** page, the Flagsmith dashboard on **Production**, and a terminal with Claude Code (or any MCP client) connected to `/api/mcp`.

1. **The problem (15 s).** "Agents can now change production through Flagsmith's API and MCP server. Hand one a key and nothing stops it flipping a kill switch, and nobody can later say who allowed what."
2. **What Verdict is (15 s).** Flags page: the policy card. "Agents propose, plain code decides, a person approves the risky ones, every step goes into a tamper-evident ledger. The agent never holds the Flagsmith key."
3. **Built-in agent (30 s).** In **Ask the agent**, run "Turn on new_checkout everywhere". Show: development applied at once, production escalated, both explained.
4. **Person approves (20 s).** Under **Waiting for you**, read the agent's reason and the before → after, press **Approve**. Switch to the Flagsmith tab, refresh: `new_checkout` is on in Production. Open the feature's history: the version description has the reason and "approved by".
5. **Blocked (15 s).** Run "Turn on the payments kill switch in production". BLOCK, rule FROZEN_FLAG; Flagsmith unchanged.
6. **Any agent, over MCP (15 s).** In Claude Code: "use verdict to turn dark_mode off in development". Same gate, same answer.
7. **A person's change wins (15 s).** In Flagsmith, flip `dark_mode` in Development by hand. In Verdict, ask the agent to flip it back: ESCALATE, rule RECENT_MANUAL_CHANGE, because Flagsmith's history shows a person set it minutes ago. The Flags page marks it "Last changed directly in Flagsmith".
8. **Undo and proof (15 s).** On the Flags page press **Undo** on the production change; Flagsmith shows it off again. Ledger page: **Verify the chain**.
9. **Close (5 s).** "Verdict: let agents ship flags without handing them the keys."
