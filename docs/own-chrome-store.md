# Throne's extension in Chrome's store

A draft of what the store asks for. Whoever publishes the extension checks each sentence against what they run, puts in their own name and contact, and keeps the privacy text at an address of their own.

## What it is for (single purpose)

Throne's agents can open, read and use web pages in the person's own Chrome, on the sites that the person allows.

## Why it asks for each permission

- **sidePanel** shows the chat for the agent using this tab. Chrome adds no installation warning for this permission. Existing users keep their site choices.
- **scripting**: reads the page in a tab of the group Throne, presses and types there, and draws the frame that says who is at it.
- **tabGroups**: puts the tabs of agents into a group named Throne, and tells which tabs are in it. No other tab is used.
- **activeTab**: when the person presses "Give this tab" in the extension's window, it can name the site of the tab in front.
- **storage**: keeps the list of sites, what was done there, and which account is connected, in this browser.
- **webRequest**: learns which address a page came from, so that pages of routers and other machines at home or at work are refused. It changes and blocks no request.
- **Sites (optional)**: none is allowed at first. Chrome asks the person for each site as it comes on their list. Only a person who turns the list off is asked for all sites.

It runs no code that isn't in the package.

## Privacy text (draft)

> **What the extension handles.** When you ask an agent of Throne's to use a site that you allowed, the extension reads the text of the page, and the names and contents of its fields and buttons, as you see them when you are signed in. What stands in fields for passwords, codes and card numbers is left out, as far as they can be told from others.
>
> **Where it goes.** What was read goes to Throne, to the account that you connected, and becomes part of that agent's conversation. **To answer you, Throne sends that conversation to an AI model, which may be run by another company.** The conversation is kept in your account until you delete it.
>
> **Chat beside a page.** The side panel shows the active tab’s agent and sends your messages and answers through your signed-in Throne tab. The extension saves no conversation or sign-in credentials.
>
> **What stays in your browser.** The list of your sites and the list of what agents did there are kept in this browser alone. "Disconnect this account" deletes both.
>
> **What it doesn't do.** It reads no page that you didn't ask an agent to use, and no tab outside the group Throne. It takes no pictures of pages. We don't sell what it reads, don't use it for advertising or to judge creditworthiness, and use it for nothing but the answer that you asked for.
>
> **How to end it.** "Stop agents in this browser" ends it at once. Removing a site takes Chrome's permission for it back.
>
> Questions: [name and address of whoever runs the site]

Open for whoever publishes it: whether the last sentence of "What it doesn't do" holds for their model's provider, and how long conversations are kept after an account is closed.
