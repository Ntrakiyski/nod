---
title: Bots
description: Add bots for focused jobs, each with its own chat, avatar, job, model and instructions.
sidebar:
  order: 2
---

Nod is your main assistant. Bots are helpers you add for one job, such as bills or travel research. Each bot has its own chat, name, avatar, job, model and instructions, and works on its own.

You don't need bots. If you never add one, Nod works exactly as before.

## Add a bot

Select **+** at the top of the sidebar, give the bot a name, pick an avatar and select **Create**. Its chat opens, so you can tell it what to do. A new bot starts on the same model as Nod until you pick another in its settings.

You can also ask Nod or any bot in chat, for example "Make me a bot called Penny that tracks my bills."

## Choose a bot’s tool access

Open the bot’s settings and expand **Tool access**. Bots start with **All connected apps**, including apps and tools you connect later.

Choose **Selected apps and tools** to limit the bot to specific connections. Select a whole connection or access path to allow its current and future tools, or choose individual tools for a managed app or MCP server. HTTP and CLI paths need their own whole-path selection; selecting an MCP tool does not allow either path. An empty selection blocks all connected tools, and new connections stay blocked until you select them.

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

Open **Policies** to add deterministic restrictions for one bot or all work. Global and bot policies combine: a denial wins over a requirement to ask, and neither can be loosened by a bot's **Normal Trust** policy. Tool access remains an independent restriction. [Decisions](/how-it-works/decisions/) selects the owner-wide checkers, not a separate authority level for each bot.

## Change a bot

Select the name at the top of a bot's chat to open its settings. You can change the avatar, name, model, objective, instructions and tool access. An avatar is an emoji, or an image you upload or generate. You can also ask Nod, for example "Rename Scout to Atlas" or "Tell Penny to keep answers short." A bot can change only its own settings, except tool access, which only you edit in settings. Use **Objective** for the outcome the bot should work toward and **Instructions** for how it should work. The bot copies the objective to its workspace team note when it updates the note. Other bots can read that note. Instructions guide a bot. Only that bot and Nod see them, and they never approve an action.

## Remove a bot

Right-click it in the sidebar and select **Remove**. Removing stops its chat, tasks and commands, closes its browser window, and deletes its schedules, memory, browser downloads and team note. Its files stay in the workspace. If part of the clean-up fails, Nod retries it.

## What stays with Nod

Telegram and WhatsApp stay with Nod. Every action a bot takes goes through the same trust check, payments and sign-ins come to you for approval, and no bot sees a saved password, code or card. A "yes" in one chat can't approve what another chat asked.
