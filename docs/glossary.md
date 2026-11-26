# Glossary

What the codes and rule IDs in this repo mean, in plain words. The full rules are in `docs/framework-spec.md`.

## Product codes

Every app declares one code in its `product.yaml`, such as `EXT-A2-R2`. The skeleton turns the code into a policy that sets the app's pattern, approvals, release bar and safety checks. The code has three parts: what kind of product it is, how much it may do on its own, and how much harm a mistake could cause.

`EXT-A2-R2` (Exhume) means: it **ext**racts data from documents, it may make **reversible** changes on its own with undo but asks before anything irreversible, and a mistake could cost someone **money or privacy**, so it needs a threat model and the attack eval set.

### Archetype: what the product does

| Code | Product | Pattern | Graded by |
| --- | --- | --- | --- |
| GEN | Generates content (copy, images, code) | generate, then evaluate on a different model | A rubric |
| EXT | Extracts fields from documents | a fixed pipeline | Field comparison with a gold set |
| ANS | Answers questions from sources | retrieval offered as a tool, answers with citations | Correctness and groundedness |
| AGT | Acts with tools to finish a task | plan, execute with tools, then a separate check | The final state |
| CNV | Holds a live conversation (voice or chat) | a fast responder plus a slower background planner | Simulated conversations and latency |
| MON | Watches events and raises alerts | a pipeline with a threshold before escalating | Precision and recall |

### Autonomy: what it may do without a person

| Code | Reversible actions | Irreversible or external actions | Release bar |
| --- | --- | --- | --- |
| A0 | None: it advises only | None | pass@1 at a target the app sets |
| A1 | A person approves each one | A person approves each one | Accept rate ≥ 0.70 |
| A2 | Runs on its own, with undo | A person approves each one | pass^3 ≥ 0.85 |
| A3 | Runs on its own, with undo | Runs on its own | pass^5 ≥ 0.90 |
| A4 | Runs on its own, with undo | Runs on its own, over long runs | pass^5 ≥ 0.95 |

### Risk: how much harm a mistake could do

| Code | Meaning | Extra controls |
| --- | --- | --- |
| R1 | Low: an annoyance at worst | The standard eval set |
| R2 | Moderate: money, privacy or reputation | A threat model (`THREATS.md`), the attack eval set, a privacy note, and the model guard classifier |
| R3 | High: health, legal, hiring or credit | R2 plus expert labels on every case, fairness checks and daily review |
| R4 | Restricted | Never loaded by the skeleton |

## Eval terms

- **pass@1**: the average share of trials that pass, per task.
- **pass^k**: the share of tasks that pass in all k trials, which is what a repeat customer experiences.
- **provider=fake**: a run on the scripted fake provider. It proves the wiring but never counts toward a release.

## Framework rule IDs

| ID | In plain words |
| --- | --- |
| ARCH-02 | Each layer reaches the one below only through its interface. Apps never call a vendor, a credential or the database directly. |
| ARCH-03 | Each archetype's pattern ships as a template, so a new product starts from working code. |
| DOS-02 | The manifest (`product.yaml`) is the one source of truth that dashboards read. |
| DOS-03 | Every artifact (specs, evals, results) lives in the same repo as the code. |
| ECON-01 | Track the cost per successful task, not the price per token. |
| ECON-03 | Cut cost in a fixed order: caching first, then smaller models, then everything else. |
| ECON-05 | Every plan has per-customer usage limits. |
| ECON-06 | Recompute unit costs whenever routing or a price changes. |
| EVAL-01 | A seed set of real tasks exists before launch. |
| EVAL-02 | Graders check outcomes, not the path taken. |
| EVAL-03 | Use deterministic checks first, then rubric graders, then people. |
| EVAL-04 | Report pass@1 for quality and pass^k for consistency. |
| EVAL-06 | Every prompt, model or harness change reruns the regression and safety sets. |
| EVAL-07 | A named person reads transcripts every week. |
| EVAL-08 | Every incident becomes a regression task, and existing tasks never change. |
| EVAL-10 | Results are stored with the model, harness version, cost and date. |
| HAR-01 | Use the simplest pattern that passes the evals. |
| HAR-02 | Generation and evaluation are separate roles, ideally on different models. |
| HAR-03 | Long work hands off state through saved artifacts and survives a restart. |
| HAR-04 | Every harness component names the model weakness it covers, and is removed when that weakness goes. |
| HAR-05 | Every run has hard limits on steps, tokens, time and spend, enforced in code. |
| HAR-06 | Anything deterministic (arithmetic, formatting, routing) is code, not a prompt. |
| HAR-07 | Tool calls are idempotent or carry an idempotency key. |
| HAR-08 | Irreversible or external actions pass the approval gate set by the autonomy level. |
| HAR-09 | Conversational products split a fast reply layer from a slower planning layer. |
| INT-01 | Every product exposes its core abilities as an MCP server. |
| INT-02 | Every product packages its know-how as Agent Skills. |
| INT-08 | MCP servers apply per-caller authorization, rate limits and audit logs, and keep secrets out of output. |
| MODEL-01 | Products call models only through the gateway. |
| MODEL-02 | A routing table assigns each step to a model tier. |
| MODEL-03 | Release evals pass on a primary model and a fallback from another vendor. |
| MODEL-04 | Effort and thinking are set per step in the routing table. |
| MODEL-05 | Prompts are laid out for caching: stable parts first, the changing turn last. |
| MODEL-06 | Dual-use-gated models are used only by approved R4 products. |
| MODEL-07 | Model names, prices and effort settings live in one register (`models.yaml`). |
| OPS-01 | Every model call, tool call, retrieval and approval is traced under one trace per task. |
| OPS-02 | Every product publishes the standard dashboard (`/bones`). |
| OPS-05 | The gateway fails over to the fallback vendor automatically. |
| OPS-06 | Spend caps exist per task and per customer per day. |
| OPS-07 | Feedback is captured, linked to its trace, and fed into the evals. |
| OPS-09 | Personal data and secrets are redacted in traces. |
| SEC-01 | Every product has a threat model. |
| SEC-02 | Untrusted content is data, never instructions; a step that reads it has no privileged tools. |
| SEC-03 | Credentials are scoped and short-lived; agents act under their own identity, for a named person. |
| SEC-06 | Actions that pay, send, publish, delete or change permissions pass the approval gate. |
| SEC-08 | Consumer output is filtered against the prohibited-content list. |
| UX-01 | Every product uses the shared AI UI kit. |
| UX-02 | Results are shown as something to review, never a bare "done". |
| UX-03 | People are told when they're dealing with AI. |
| UX-04 | Answer products cite sources and say when they don't know. |
| UX-05 | There's always a way out: hand-off, undo, or stop. |
| UX-07 | Stream output and show progress for anything slow. |
| UX-08 | Voice products handle interruption and say they're AI at the start. |
| UX-09 | Every surface captures feedback in one action. |

Rule IDs appear in code comments, specs and decisions, never in text a user sees.
