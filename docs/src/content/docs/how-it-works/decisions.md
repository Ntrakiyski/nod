---
title: Decision settings
description: Choose the evaluator for each existing check without changing what gives Nod permission.
sidebar:
  order: 12
---

Open **Decisions** in the sidebar to choose how Nod checks an action, a confirmation reply, or an account-access email.

Decisions selects the evaluator. [Policies](/trust/policies/) restricts what can run. Neither replaces your instructions, exact approvals, or the server's safety checks.

## The four purposes

| Purpose                  | What it checks                                                                                                              |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| **Permission**           | Whether your instructions cover the proposed action.                                                                        |
| **Read-only actions**    | Whether an app action strictly reads without changing anything.                                                             |
| **Confirmation replies** | Whether your reply unconditionally says yes, no, or something else. This also covers stale and repeat-reply classification. |
| **Email access secrets** | Whether an email contains a code, recovery link, or another secret that should stay out of ordinary email reads.            |

These are existing checks, not new intent, priority, routing, screenshot, or task-complexity evaluators. The model that writes confirmation questions remains separate.

## Choose an evaluator

The platform page and bot sidebar share the same editor. **Override off** restores the default at platform level or inherits the platform evaluator for a bot. The four safety checks still run. Changes remain drafts until you save; unavailable saved selections and conflicted drafts are retained instead of silently replaced.

Plain-English generation is draft-only. A request for a hard action restriction produces a proposed [Policy](/trust/policies/#draft-from-plain-english), not a claim that choosing an evaluator enforces it. Generated evaluator changes may select only an available owned choice for one of the four existing purposes, or restore inheritance. They cannot replace the fixed checker rules with arbitrary prose or remove a safety check.

Each clause shows its coverage and limitations before an explicit save. If a request mixes policy restrictions and evaluator changes, review them as separate proposals. Unavailable generation does not prevent manual evaluator selection or restoring the default.

1. Connect the service or local model in **Settings → Models**.
2. Open **Decisions** and choose a purpose.
3. Keep the existing default, choose a connected text model and effort, or choose a supported native decision service.
4. Review the destination and pricing information, then save.

A purpose without an override keeps its previous routing, including server defaults such as `NOD_TRUST_MODEL`. An explicit choice takes precedence over those defaults. It never silently switches to the chat model, a backup, or another service after a failure.

Supported native options include Jev 1.14, Perplexity Decider 1.2 through OpenRouter, and GPT Decisions through OpenAI or OpenRouter. Direct TypeSafe appears as a server-configured connection when configured. ChatGPT subscription credentials never go to a native decision endpoint.

Local and self-hosted text models use the existing OpenAI-compatible or Bifrost connection as an LLM checker. Nod does not treat their chat endpoints as native decision services. See [Local models](/connect/local-models/).

## Availability and privacy

Opening or saving this page does not run a model check. A saved connection or catalog entry is not proof of provider access, credit, or reliability. Native OpenRouter availability is checked when the evaluator is used.

Changing a purpose changes where its inputs go. Permission checks include your instructions and action arguments. Email checks include email content. Review the provider's data terms before choosing another service. Connection credentials and endpoint configuration remain on the server.

Removing a selected model or connection leaves its explicit choice visible but unavailable. Restore it, choose another evaluator, or deliberately restore the default. Nod does not silently reset that setting.

Each logical check keeps one evaluator. Jev's follow-up questions stay bound to the same selection. Malformed, refused, uncertain, or failed answers cannot grant authority. Strict-read failures skip the read, and unreadable confirmation replies stay undecided.

## Try a synthetic sample

The test panel sends only a fixed synthetic fixture to the selected evaluator. It never reads your conversations, email, rules, or apps, creates an approval, or executes an action.

Tests run only when you select the test button. They can incur normal provider charges recorded in **Usage**. The permission fixture is a protocol sample, not the complete production authority check or an accuracy benchmark.

A successful sample shows that one response matched that sample's expected result. It does not prove that the model is safe or reliable. See [Decision evaluations](/contribute/evals/#compare-decision-checks) for broader measurements.

Prices can be unknown, including for self-hosted endpoints. Unknown does not mean free. Per-token prices do not predict the total cost of a multi-request Jev check. Model thresholds are settings, not measured error rates.

## Related resources

- [Architecture](/how-it-works/architecture/)
- [Models and default checker routing](/connect/models/#decision-checks)
- [Approvals and the trust check](/trust/approvals/)
- [Policies](/trust/policies/)
