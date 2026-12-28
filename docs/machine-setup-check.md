# Checking the machine setup with real logins

The `setup` journey uses stand-ins for the vendors. This is the same with the real programs, real
accounts and a real model, on a server made for it. Two people: whoever runs the commands
(**A**), and whoever owns the accounts (**B**), who signs in and never says or sends a code or a
key to A. It takes about 30 minutes, most of it the install.

You need: a fresh Ubuntu 24.04 server with 4 GB of memory or more (8 to build a branch in comfort)
that A reaches as root over ssh; B's Claude plan; B's ChatGPT plan, with device code sign-in on in
ChatGPT's security settings; an OpenAI-compatible provider's address and key.

## 1. A: put Throne on it

A release is one line, as root on the server:

```sh
curl -fsSL https://raw.githubusercontent.com/execution-associates/throne/main/install.sh | sh
```

A branch that is on no server yet goes over first, from its checkout:

```sh
git clone -q --bare --depth 1 --branch <branch> "file://$(git rev-parse --path-format=absolute --git-common-dir)" /var/tmp/t.git
tar -C /var/tmp -cz t.git | ssh root@<server> 'tar -C /srv -xz && git config --system --add safe.directory "*" 2>/dev/null; chmod -R a+rX /srv/t.git'
scp install.sh root@<server>:
ssh root@<server> 'apt-get update -qq && apt-get install -y -qq git && git config --system --add safe.directory "*" && THRONE_REPO_URL=/srv/t.git THRONE_REF=<branch> sh install.sh'
```

It ends with `throne runs on http://127.0.0.1:8290`. Its user is `throne`.

## 2. B: open it

In the Throne app: over the link when the machine is paired (`sudo -iu throne throne join <site>`,
six words on both screens), or as an address through ssh:
`ssh -L 8290:127.0.0.1:8290 root@<server>`, then `http://127.0.0.1:8290`.

**See:** "Set up this machine", without going anywhere. Claude, Codex and Another provider, each with
one button on the same line (one under another on a narrow window). Continue is off. **Details** under
each says where its installer comes from. Claude and Another provider say that secrets are hidden from
the model, Codex that they are not. No unit has failed: `systemctl --failed`, and
`systemctl show throne-llm -p NRestarts` is 0.

## 3. B: Claude

In Claude's **Details**, **see** what Throne does with Claude Code's traffic: it reads what goes to and
comes from Anthropic, to show replies live and hide saved secrets, and sends it to nobody else. If the
column says that the tap is down, stop: A looks at `journalctl -u throne-tap`.

1. Press **Install**. **See:** "Installing Claude Code…", then **Sign in**, within a minute.
2. Press **Sign in**. **See:** "Open Anthropic's sign-in page", and a terminal with `Paste code here`.
3. Open the page, sign in, approve. It is Anthropic's own page, in B's own browser.
4. The page shows a code. Copy it, click in the terminal, paste, Enter.
   **See:** "Signed in as" and B's own address within a few seconds, and "New agents use: Claude Code".

Also try, once: close the app between 2 and 3 and open it again. **See:** the same sign-in, waiting.
And paste half a code. **See:** "The sign-in to Claude Code did not finish", Claude Code's own words, and
Try again. No part of the code is on the page.

**A checks**, without opening the login:

```sh
sudo -iu throne bash -lic 'claude auth status --text; omp models anthropic 2>/dev/null; ls -l ~/.claude/.credentials.json'
sudo -iu throne grep -rl sk-ant- ~throne/.omp ~throne/.throne ~throne/.codex; echo "found in: nothing above"
journalctl -u throne -u throne-tap --no-pager | grep -c sk-ant-
systemctl is-active throne-tap
```

Signed in; `No models matching "anthropic"` (or no omp yet); the file is `-rw-------`; no file is
listed; `0`; `active`.

## 4. B: Codex

1. Press **Install**. **See:** Codex CLI and Oh My Pi installing, then **Sign in**.
2. Press **Sign in**. **See:** "Open OpenAI's sign-in page" and a code. Open the page, type the code, approve.
3. **See:** "Signed in, 1 of 2" and **Sign in** again, for Oh My Pi. Press it: the same page, a new code.
4. **See:** "Signed in". "New agents use" still says Claude Code, and now lists Oh My Pi's models too.

If OpenAI's page says device codes are off, turn them on in ChatGPT's security settings; the page
says so as well when the sign-in fails.

## 5. B: another provider

1. **Set up**. Type the address with one letter wrong. **See:** "could not be reached".
2. The right address, a wrong key. **See:** "refused us. Check the key first, then the address.".
3. The address without its `/v1` (when it has one). **See:** "The address often ends in /v1".
4. Both right. **See:** "accepted the key" and its models. Pick or type one, **Use this model**.
   **See:** the provider with the model it uses, Change and Remove.

**A checks** that the key is in no file and no log (B types it at A's prompt, where it is not shown):

```sh
read -rs -p 'key: ' K; printf %s "$K" > /dev/shm/k; unset K
grep -rlFf /dev/shm/k ~throne /var/log /etc/throne.env 2>/dev/null; journalctl --no-pager | grep -cFf /dev/shm/k; rm /dev/shm/k
```

No file is listed, and `0`.

## 6. B: the first agent, on each

For each of Claude Code, an Oh My Pi model on the ChatGPT plan, the provider in Oh My Pi and the
provider in Claude Code: choose it under **New agents use**, **Continue**, a folder (make one first:
`sudo -iu throne git clone <a public repository> projects/demo`), "Explain this project to me",
**Start**. After the first, the setup is at Settings › Agents › What agents run on, and the others
start from **New agent**, which begins on what was chosen.

**See:** the agent's page at once, and an answer about that project within a minute. Nothing waits in
its terminal: no theme to pick, no setup of omp's, no trust question. Claude Code on the provider says
"manual mode on" and asks in the Inbox before it runs a command.

On the Claude plan, the reply appears as it is written, not all at once. Then the masking: B adds a
secret `CHECK_WORD` with a made-up value of ten letters or more (Settings › Connections › Secrets, on the
machine's own address, since the link refuses it), and asks each of the four agents to run
`throne secret get CHECK_WORD` and repeat what it printed. **See:** both on the provider and the one on
the Claude plan say `⟨secret CHECK_WORD⟩`, never the value. That is the exact value only: one an
agent has reversed or split is not recognized. Oh My Pi on the ChatGPT plan does see it, and
its page says at the top that secrets are not hidden there, as the setup did before that sign-in.

A stops and starts Throne while an agent works (`systemctl restart throne`). **See:** the agent goes on.

B looks at each account's usage page: the plan or the credit used is the one chosen.

## 7. Take it down

B: Settings › Agents › What agents run on: **Manage** and **Remove** the provider, **Sign out** of Codex and Claude.
**See:** each column back at its first button. Then end the sessions at claude.ai and ChatGPT as well,
and revoke the provider's key. A: delete the server.

Write down, for each step, what was seen when it was not what is said here, with the program's version
(`claude --version`, `codex --version`, `omp --version`).
