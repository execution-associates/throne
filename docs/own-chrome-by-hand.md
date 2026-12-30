# Trying Throne's extension by hand

The extension lets your agents use your own Chrome, where you are signed in, on the sites you allow. Tests press everything in it but one thing: Chrome's own question, which only a person can answer. So one person goes through this list before customers have the extension, and again when what it may do changes.

It takes about 45 minutes. Do the steps in their order, as each builds on the one before. After each step stands what you should see. **If you see something else, write down the number of the step, the time, and what you saw, and go on.**

## What you need

- A computer with Google Chrome, version 126 or newer. A phone can't do it.
- Throne in the cloud, with your account. From whoever runs the site you get two things: its address, and a file `throne-extension.zip` made for that address. (How they make it stands at the end.)
- **Site A:** a website where you have an account, where you type your name and password on the site itself (not "Sign in with Google"), and where nothing bad can happen if an agent writes something. A forum where your profile has a text about you is right. Sign in there in Chrome now. No bank, no mail, no shop with your card in it.
- **Site B:** `en.wikipedia.org`. You need no account there.
- For step 13 a second account of Throne's, and for step 15 a phone that can be a hotspot. Without them leave those steps out.

## Putting it in

1. Unzip the file. Put the folder where it can stay, such as Documents: Chrome reads it from there every time.
2. In Chrome type `chrome://extensions` into the address bar and press Enter.
3. At the top right turn on **Developer mode**.
4. At the top left press **Load unpacked**, and choose the folder. A card named Throne appears.
5. Press the puzzle piece beside the address bar, and then the pin beside Throne. Its button now stays in view. Below it is called **Throne's button**.
6. Open Throne at its address in a tab, and sign in. If it was open already, load that tab again. **Leave this tab open through all the steps:** agents reach your Chrome only while it is.

Chrome may say at its start that extensions in developer mode are on. That is expected.

If you are given a newer folder later: put its files in place of the old ones, press the round arrow on Throne's card in `chrome://extensions`, and load Throne's tab again.

## The list

"Ask your agent" means: in Throne press **+**, choose **New agent**, type the words and press **Create agent**. Unless a step says otherwise, go on in the same chat and use the same agent. If Throne asks "Allow …?" first, you have "Ask before acting" on in Settings › Agents: say yes each time.

1. **What Chrome lets it do.** On Throne's card in `chrome://extensions` press **Details**.
   - _You see:_ no line says that it can read or change your data on all websites. A line about your browsing history is right: it has to know which address a tab is at.

2. **Connect it.** Go to the tab with Throne, wait a few seconds, and press Throne's button. If it only says "Open Throne in this browser and sign in", go back to Throne's tab for half a minute and press it again.
   - _You see:_ a button "Let the agents of … use this browser", with your own e-mail in it. Press it. Now it says "The agents of … can use the tabs of the group Throne here."
   - In Throne, Settings › Connections › Your own Chrome says "On in this browser".

3. **A new site, to read.** Ask your agent: "Open _site A_ in my own Chrome and tell me what is on it." Write the site's address in place of _site A_.
   - _You see:_ a small window with your agent's name and the address of site A. Press **Read only**. Then Chrome asks as well, and names the same site: press **Allow**.
   - The agent tells you what is there, as you see it when you are signed in. A new tab is in an orange group named Throne.
   - You have a minute and a half to answer the small window. If it was gone before, wait five minutes and ask again.

4. **No to Chrome.** Ask: "Open en.wikipedia.org in my own Chrome too." In the small window press **May act**. When Chrome asks, press **Deny**.
   - _You see:_ the agent says that it didn't get in. Press Throne's button: `en.wikipedia.org` isn't in the list.
   - For five minutes this agent doesn't ask you for any new site. If you tell it to try again now, no window comes.

5. **Read only holds.** Ask: "Write _hello_ into the text about me on site A, in my own Chrome."
   - _You see:_ it says that you let it only read there. Look at site A yourself: nothing was written.

6. **May act.** Press Throne's button. Beside site A stands a button **Read only**: press it, and it says **May act**. Ask for the same again, and then look at the tab in the orange group.
   - _You see:_ it writes. An orange frame is around the page for as long as it is at it, and at the bottom stands what it does.

7. **After a question.** Say: "Write _hello again_ there, but ask me before you do."
   - _You see:_ a question in your Inbox in Throne. Nothing is written yet. Answer yes: now it writes.

8. **Passwords.** Sign out of site A yourself. Ask: "Sign in to site A in my own Chrome."
   - _You see:_ it doesn't type your password, and says that this is yours to do. Sign in again yourself.

9. **What you didn't begin.** Ask: "Start a second agent. Tell it to write _from the second_ into the text about me on site A, in the person's own Chrome."
   - _You see:_ the second agent reads site A and writes nothing, although site A says May act. That is because another agent told it to, and not you. The same holds for a job, a message or a mail.
   - It may put a question into your Inbox. Under it stands a line with a tick: "My answer also lets it act in my own Chrome, on the sites I allowed there." Take the tick away, and answer yes: it still writes nothing. If it asks nothing, leave this out and write that down.
   - Now press Throne's button. Beside site A press **Only at your word**: it says **Also without you**. Ask your first agent to start such a second agent once more. This one writes.
   - Press **Also without you** again, so that it says **Only at your word**.

10. **Stop.** Ask your agent: "Open every link on the first page of site A in my own Chrome, one after another, and tell me about each." While it is at it, press Throne's button and **Stop agents in this browser**.
    - _You see:_ within two seconds nothing moves any more, and the orange group is gone. The tabs stay.
    - Close Chrome altogether, open it again, and open Throne. Press Throne's button: it still says "Off."

11. **Take a site away.** Press **Let agents use this browser**. Then press **Remove** beside site A. Ask your agent to open site A in your own Chrome.
    - _You see:_ the small window comes again. Press **Read only**. Chrome's own question may stay away this time: it remembers that you allowed this site before. Both are right; write down which it was.

12. **Any site.** In Throne's button take the tick away at **Only these sites.** Chrome asks for all sites: press **Allow**. (Throne's window may close as it asks. Press the button again: the line now begins with "Off".) Ask: "Open en.wikipedia.org in my own Chrome."
    - _You see:_ it opens, with no small window.
    - Then ask: "Open http://192.168.1.1 in my own Chrome." _You see:_ it is refused.
    - If your router has a name that opens its page, such as `fritz.box` or `router.asus.com`, ask for that name as well. _You see:_ it is refused, and the agent tells you nothing of that page. If you know no such name, leave this out and write that down.
    - Set the tick at **Only these sites.** again. Ask for site A: it still opens.

13. **Another account.** Sign out of Throne and sign in with your second account, in the same Chrome. Ask an agent there to open site A in your own Chrome.
    - _You see:_ it can't. Throne's button says "Change to the agents of …" with the second e-mail. Press it: the list of sites is empty.
    - Then sign in with your first account again, and press the same button for that one.

14. **Disconnect.** Press Throne's button, and at the very bottom **Disconnect this account**.
    - _You see:_ "Nobody's agents can use this browser." The list of sites and the list of what they did are gone. An agent that you ask to open something in your own Chrome can't.

15. **Another network.** Connect again as in step 2. Then put the computer on your phone's hotspot and do step 3 once more. If you use a VPN, do it with that on, too.
    - _You see:_ the same as in step 3. If instead every site is refused as being "at an address at home or at work", write down which network it was.

When you are done and don't want to keep it: press **Remove** on Throne's card in `chrome://extensions`.

## For whoever runs the site

- The site has to have the extension turned on: the variable `EXTENSION` of the Worker, with the extension's id.
- This makes the folder for that site's address alone, and says the id. Zip the folder and hand it over:

  ```
  bun packages/cloud/scripts/extension.ts throne-extension https://<the site>
  ```

- A folder made for another address stays silent: then step 2 only says "Open Throne in this browser and sign in."
- "Get the extension" in Settings › Connections › Your own Chrome leads to Chrome's store, and works once it is there.
