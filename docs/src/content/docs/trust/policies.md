---
title: Policies
description: Set deterministic action restrictions for all work or one bot without granting extra permission.
sidebar:
  order: 6
---

Open **Policies** in the sidebar to restrict exact actions before Nod runs them.

Policies are structured settings, not instructions interpreted by a model. They work alongside [your rules](/trust/approvals/#your-rules), the trust check, and [bot tool access](/use/bots/).

## Choose an effect

| Effect             | What happens                                                                                                                 |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| **Normal Trust**   | Keep the normal trust check and all other restrictions. This grants no new permission.                                       |
| **Ask every time** | Require confirmation for the exact action. Unattended scheduled or event work refuses it instead of creating a new question. |
| **Deny**           | Prohibit the action without offering confirmation.                                                                           |

Every matching policy applies. **Deny** wins over **Ask every time**, which wins over **Normal Trust**. A bot policy cannot loosen a global policy. A more specific policy cannot loosen a broader one.

Your approval satisfies **Ask every time** for that saved action only. It never overrides **Deny**. Nod checks current policies again before approved dispatch. A policy change cannot undo an action already sent to an outside service.

## Add a policy

1. Select **Add policy** or a structural template.
2. Name the policy and choose its effect.
3. Choose all work or one bot as its scope.
4. Enter an exact action identifier, or a prefix followed by `*`. Use `*` alone for all covered actions.
5. Add optional account, access path, MCP tool, or website filters.
6. Select **Save policies**.

Filters within a policy all need to match. An omitted filter means any value. A saved access path identifies a connection transport, not a filesystem path or URL prefix. An MCP tool filter matches its exact tool name.

A website filter is an exact lowercase host such as `example.test`. It does not include a scheme, port, path, wildcard, or all subdomains.

Policies keep unavailable bot or account references visible. Restore the connection or change the policy yourself. If another window saves first, reload before saving your changes.

## Preview without running anything

Use the preview panel with an action identifier and synthetic values. It evaluates the current draft, including unsaved edits. It sends no app request and makes no model request.

The preview shows only which structured policies match. **Normal Trust** does not mean the action is authorized, available, or safe. The real action still needs its usual owner scope, tool access, Trust or exact approval, and execution fences.

## Know the boundary

Policies match methods, not outcomes. Blocking one email tool does not prevent sending through another tool, a browser, or a desktop app. Restrict those methods too when needed.

The action restriction layer covers agent-requested app actions, Trust-gated settings changes, browser operations, computer operations, saved sign-in use, and secure payments. It does not turn workspace commands into account tools or replace network isolation. Automatic app polling and source discovery are not a semantic extension of a named app-tool rule.

Browser host matching uses known page addresses and explicit navigation destinations. It is not a network firewall and cannot prevent a website redirect before its destination is observed. When the current page address is unknown, a matching host-scoped restriction is handled conservatively. A prohibited saved sign-in does not log out an existing website session.

Some read-only interfaces cannot ask a new question. **Ask every time** makes those operations stop or skip instead. Payment approval and its security-code requirements remain mandatory even with **Normal Trust**.

Saved sign-in entry also stops under **Ask every time**. The existing sign-in consent approves account access, not an executable one-time fill. Nod does not reuse that consent as a fresh entry confirmation. Use **Normal Trust** with the existing sign-in controls if you want saved sign-ins to proceed.

Only you can edit Policies in the authenticated app. Nod's tools cannot rewrite these settings, and a policy cannot lock you out of this recovery screen.

## Related resources

- [Trust](/trust/)
- [Approvals and the trust check](/trust/approvals/)
- [Bots](/use/bots/)
- [Workspace isolation](/how-it-works/sandbox-and-browser/)
