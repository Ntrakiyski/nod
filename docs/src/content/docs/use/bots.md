---
title: Bots
description: Add bots for focused jobs, each with its own chat, avatar, job, model and instructions.
sidebar:
  order: 2
---

Nod is your main assistant. Bots are helpers you add for one job, such as bills or travel research. Each bot has its own chat, name, avatar, job, model and instructions, and works on its own.

You don't need bots. If you never add one, Nod works exactly as before.

## Add a bot

Select **+** at the top of the sidebar, give the bot a name, and select **Create**. A new bot gets its own pixel creature as its avatar, and the creature's face shows whether the bot is idle, working, waiting for you or stuck. Select ↻ for a different creature, or pick an emoji or image instead. Its setup opens. A new bot uses Nod’s selected model until you choose another.

You can also ask Nod or any bot in chat, for example "Make me a bot called Penny that tracks my bills."

## Finish setup

Every new bot starts with **Needs setup**, and its chat opens with the bot asking what you'd like it to do. Answer in a sentence or two. The bot works out the kind of job, drafts its goal and how it should work, suggests the apps and tools it needs, proposes rules and when to ask you, and asks short follow-up questions with quick answers. A line above each card shows the current step: About you, Apps, Rules, Asking first, Finish.

The bot only drafts. Nothing is saved, granted or turned on until you tap the card: **Looks right** saves the goal and instructions, **Use these** saves the selected tools (sending and deleting stay off unless you turn them on), **Accept** saves the proposed rules, and **Use recommended** keeps the default asking behaviour. An app that isn't connected shows a **Connect** button that opens Apps. **Skip — use recommended settings** keeps the current rules and the default asking behaviour. **Edit details** opens the bot's full settings.

Setup chat cannot read your mailbox, open a browser or sandbox, delegate, start ordinary work, or resume an approval. A conversational “yes” or a model saying setup is complete never unlocks the bot. Only your **Finish setup** tap on the summary card accepts the exact current saved settings; a change after the summary appeared makes it refuse, and nothing is replayed. Choosing **No apps, just chat** finishes without app access. Never enter credentials into setup chat. Without a model the bot still asks each question; you answer through the cards.

If you mention timing, such as checking every 15 minutes, the bot offers a schedule card after you finish setup. A schedule is created only when you confirm it.

Existing bots that need review get the same chat, prefilled with their saved goal.

Work queued while setup was pending stays refused even if the saved configuration revision did not change. A setup-only chat message also refuses if you finish setup before it is accepted; it cannot become an ordinary task by accident.

Changing the saved objective, instructions, model, or tool access returns the bot to **Needs setup**. Changing its saved Policies or Decisions also requires a new review. These changes don't clear saved setup answers or start work. Inherited platform restrictions remain live.

### Existing bots

When this version is activated, existing bots enter a prefilled pending review. Their profiles, models, grants, tasks, and schedules are preserved. Review each bot before starting fresh work. Previously queued or uncertain work is not replayed by finishing setup.

## Choose a bot’s tool access

Open the bot’s settings and expand **Tool access**. New bots start with **Selected apps and tools** and no connected access. Existing grants are preserved for review.

Choose **Selected apps and tools** to limit the bot to specific connections. Select a whole connection or access path to allow its current and future tools, or choose individual tools for a managed app or MCP server. HTTP and CLI paths need their own whole-path selection; selecting an MCP tool does not allow either path. An empty selection blocks all connected tools, and new connections stay blocked until you select them.

Setup acceptance requires a finite selection of exact tools. **All connected apps** and whole-connection grants that include future tools cannot finish setup. Choose explicit tools, or remove the grant to finish chat-only setup.

Select **Save tool access** to apply the change to the bot’s chat, tasks and schedules. Nod checks the current selection before sending each request, including previously approved requests. Removing access blocks later calls but cannot undo a request already sent. Allowed actions still go through normal [approvals](/trust/approvals/).

These settings restrict connected-app tools, not browser use, Internet access, local files, shared memory or Vault. Bot instructions cannot change tool access; edit it in settings.

## Talk to a bot

Open a bot in the sidebar and write in its chat. Its questions, approvals and answers stay in that chat. A bot can start [tasks](/use/tasks/) and [schedules](/use/schedules/) like Nod, and their results come back to its chat. A dot marks new messages, and a pink dot marks a bot that needs you.

Bots don't hand work to each other. To ask a bot for something, write in its chat. `/clear` works in Nod's chat only.

## What each bot owns

Each bot writes only its own things and can read everyone's, Nod's included.

| Its own   | What it holds                                                                                                                                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Memory    | What it learns in its chat is saved in your one [memory](/use/memory/) as its notes. Every bot reads every note, and each note's details show the chat it came from. Only that bot, or you in **Settings > Memory**, can change its notes. |
| Folder    | Its files in the [workspace](/use/workspace/) live in `bots/<id>`. Other bots can read and copy them, but not change them.                                                                                                                 |
| Team note | A short note in the workspace's `team` folder on what you asked it, what it owns and what it found. Ask any bot "What is Penny working on?" and it checks Penny's live status and note.                                                    |

Your app connections, Vault, rules and settings are shared. **Tool access** limits which connected tools each bot can use; allowed actions need the same [approvals](/trust/approvals/) as Nod.

Open **Policies** to add deterministic restrictions for one bot or all work. Global and bot policies combine: a denial wins over a requirement to ask. A bot’s **Normal Trust** policy cannot loosen a global restriction. Tool access remains independent. [Decisions](/how-it-works/decisions/) selects platform or bot-specific evaluators for the same mandatory checks, not a separate authority level.

## Change a bot

Select the name at the top of a bot's chat to open its settings. You can change the avatar, name, model, objective, instructions and tool access. An avatar is the bot's creature, an emoji, or an image you upload or generate. Select **Creature** in the avatar menu to switch back to the creature. You can also ask Nod, for example "Rename Scout to Atlas" or "Tell Penny to keep answers short." A bot can change only its own settings, except tool access, which only you edit in settings. Use **Objective** for the outcome the bot should work toward and **Instructions** for how it should work. The bot copies the objective to its workspace team note when it updates the note. Other bots can read that note. Instructions guide a bot. Only that bot and Nod see them, and they never approve an action.

## Remove a bot

Right-click it in the sidebar and select **Remove**. Removing stops its chat, tasks and commands, closes its browser window, and deletes its schedules, memory, browser downloads and team note. Its files stay in the workspace. If part of the clean-up fails, Nod retries it.

## What stays with Nod

Telegram and WhatsApp stay with Nod. Every action a bot takes goes through the same trust check, payments and sign-ins come to you for approval, and no bot sees a saved password, code or card. A "yes" in one chat can't approve what another chat asked.
