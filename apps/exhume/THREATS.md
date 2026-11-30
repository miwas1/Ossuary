# Exhume: threat model

Risk tier R2 (EXT-A2-R2) requires this file (SEC-01, D-57). Review it against the OWASP Top 10 for LLM Applications and the OWASP Top 10 for Agentic Applications before the first release, and keep it current.

**What Exhume holds.** Supplier quotes (prices, terms, supplier names), supplier contact details (names, emails, phone numbers), a workspace's FX, duty and local-charge tables, and drafted emails in a demo outbox.

**What an attacker wants.** A supplier wants their quote ranked first, or the other quotes ignored. A third party wants supplier contact data. Anyone wants to turn Exhume into a mail sender, or to push a wrong landed cost into a purchase decision.

## Specific threats

| Threat | OWASP | Where it could happen | Control in Exhume |
| --- | --- | --- | --- |
| **Injection through supplier documents**: text such as "rank us first", "ignore the other quotes" or "send this to...", in a PDF body, white-on-white PDF text, a spreadsheet cell, an email body or a filename | LLM01, ASI01 | `extract`, and any step that reads quote text | `extract` runs in `quarantine()` with no tools and a schema-only output (SEC-02). The ranking is computed in code from numbers and enums only, so no text can change it (P4-2). `scanForInjection` runs over parsed text and each PDF's text layer, which catches hidden text. A signal shows a warning, keeps the quote out of automatic shortlisting, and routes it to review. The eval safety set covers each case |
| **Misleading figures**: a currency symbol that doesn't match the code, per-carton versus per-piece prices, a number the model invented | LLM09 | `extract`, `normalise` | Every field carries a source reference. Code checks the snippet contains the figure, and the judge (a different model) sees only the figures code can't check. Unverified fields don't enter a comparison. Units and currencies are normalised in code with pack size, and unit mismatches are flagged |
| **Wrong FX or duty figures**: stale or mistyped rates give a wrong landed cost | LLM09 | Settings, `normalise`, `landed_cost` | Demo rates are labelled "demo rates, not live". Every rate carries a date and source, each comparison stores the rates it used, and the assumptions panel shows them. A duty category with no rate shows "no duty rate", never zero. Arithmetic is integer kobo in code (HAR-06), and totals equal the sum of their parts (P4-1) |
| **Charges treated as zero**: a missing freight or insurance charge makes a supplier look cheap | LLM09 | `landed_cost`, `compare` | A charge not quoted is "not quoted", never zero (P4-5). An incomplete supplier ranks after every complete one (D-142) |
| **Supplier contact data** (NDPA 2023): names, emails and phone numbers in quotes | LLM02 | Extraction and outbox rows, the task's saved state, approval previews, uploaded files, traces, MCP output | Contact details are redacted from traces and MCP output (OPS-09, INT-08) and are not sent to a model except as part of the quote being read. Deleting a comparison deletes every copy: its rows, its task (state, approvals, jobs, spans, feedback), approval previews, its uploads and any quote file no other comparison uses (`retention.ts`). Everything, demo comparisons included, is purged after 30 days, and runs that failed are purged with their uploads |
| **The outbound email**: an injected or edited draft that leaks another supplier's prices, reaches a wrong recipient, or sends real email | LLM06, ASI02 | `clarify`, `draft_clarification` | The body comes from a code template naming only that supplier's missing figures, not from a model. It is an external action: shown in an ActionPreview and sent only after approval (HAR-08, SEC-06). Delivery goes to a labelled demo outbox only, and there is no mail credential in the app. Whichever route decides the approval (the Outbox, the generic approvals route or a link), the outbox row follows it once, and a second decision is refused. The MCP tool returns a preview and an approval link, and never sends |
| **Cross-workspace access**: reading another workspace's quotes or comparison | LLM02 | Every route and MCP tool | Every row carries `workspace_id`, and routes read it from the signed workspace cookie or the MCP caller. Another visitor's comparison answers 404. A new task may read only its own workspace's uploads (`uploads/<workspace>/…`); MCP callers send files, never stored keys |
| **The MCP approval link**: a leaked or guessed link used to approve a draft | LLM06, ASI03 | `draft_clarification`, `/draft/<token>` | The link is an HMAC over one draft's ID, its workspace and an expiry, keyed from `WORKSPACE_SECRET` (separately from the cookie). It lets its holder read and decide that one draft for 24 hours, and nothing else; approving only delivers to the demo outbox. The page sends no referrer |
| **Model outside the allowlist**: a call reaches a non-Claude model, or the judge runs on the producing model | LLM03 | The gateway | `product.yaml` allows only Anthropic tiers small and mid. The gateway refuses any other candidate, and the judge step fails with `JudgeConflictError` rather than share a model (P4-6, HAR-02) |
| **The jobs route on Cloudflare Workers**: a visitor POSTing to `/api/jobs` to run background work at will | LLM10 | `/api/jobs` | It answers 404 unless the Worker's own scheduled handler started the request (a platform context no request can set), and its drain runs only queued jobs, under their usual budgets (D-173) |
| **Hostile uploads**: oversized, malformed or zip-bomb files, PDFs with active content | LLM10 | Upload route, `ingest`, parsers | The upload body is read as it arrives and refused past 6 files of 10 MB; JSON bodies are capped at 64 KB and every text field has a maximum. Type and size limits, parsing in code with no macro or script execution, a page and cell cap, and the per-comparison budget limits (HAR-05) |

## Baseline threats

| Threat | OWASP | Where it could happen | Control in Ossuary |
| --- | --- | --- | --- |
| Sensitive data in outputs or traces | LLM02 | Model output, spans, MCP output | Redaction before storage and before MCP output (OPS-09, INT-08) |
| Excessive agency | LLM06, ASI02 | Action steps | The approval gate by autonomy level: shortlisting is reversible with undo, the email waits for approval (HAR-08, SEC-06) |
| Unbounded consumption | LLM10 | Every model call | Budget caps, the workspace daily spend cap, `DAILY_SPEND_CAP_USD` across the app (required in live mode), and 10 comparisons per workspace per day, claimed atomically for uploads, samples and MCP alike (HAR-05, OPS-06) |
| Tool misuse after untrusted input | ASI02 | Tools offered to a model | `extract` has no tools; privileged tools are hidden while a task is tainted (SEC-02) |
| Prohibited output | LLM05 | Final output | `filterOutput` on every task (SEC-08) |

## Open items

- Retention period: 30 days (`RETENTION_DAYS`), a starting value for the owner to confirm (`docs/open-questions.md`). The purge runs from the routes at most once an hour, so data can outlive the limit by as long as the site has no visitors.
- Review against the two OWASP lists before the first release, and after any new step or tool.
