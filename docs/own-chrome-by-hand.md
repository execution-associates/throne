# Trying Throne's extension by hand

What no test can press is Chrome's own question. So somebody goes through this list once, before a customer has the extension, and again when what it may do changes.

## What you need

- Chrome on a computer (126 or newer), and a cloud machine whose site has the extension turned on: `EXTENSION` set to the extension's id, on a release that knows it.
- The extension as a folder. Whoever runs the site makes it for that site's address, and gives it to you as a zip:

  ```
  bun packages/cloud/scripts/extension.ts throne-extension https://<the site>
  ```

  It prints the id that goes into `EXTENSION`. A folder made for another address stays silent.

## Putting it in

1. Unzip it somewhere it can stay: Chrome reads it from there each time.
2. Open `chrome://extensions` and turn on Developer mode, at the top right.
3. Press Load unpacked and choose the folder. Throne stands in the list. Pin it, so that its button is beside the address.
4. Open Throne in the same Chrome, or load it again if it was open.

A newer one goes into the same folder; then press the round arrow on its card. Chrome may remind you at its start that an extension in developer mode is on. That is expected. "Get the extension" in Settings leads to Chrome's store, and works once it is there.

## The list

Take a site where you are signed in and where nothing bad can happen, such as a notes page or a shop's basket. Call it site A, and take another as site B.

1. **Put it in.** Chrome doesn't warn that it can read all your sites.
2. **Connect.** Press Throne's button. It offers "Let the agents of … use this browser", with your own e-mail. Press it. It says that they can use the tabs of the group Throne.
3. **A new site.** Ask an agent: "Open site A in my own Chrome and tell me what is on it." A small window names your agent and site A. Press Read only. Then Chrome asks, and names the same site. Say yes. The agent tells you what is there, as you see it signed in. The tab is in an orange group named Throne.
4. **No to Chrome.** Ask for site B. Press May act in the small window, then say no to Chrome. The agent doesn't get in, and site B isn't on the list. For five minutes that agent doesn't ask you for any site.
5. **Read only.** Ask it to write something on site A. It says that it may only read there. Nothing was written.
6. **May act.** Change site A to May act in the list, and ask again. It writes. An orange frame stands around the page, with what it is doing.
7. **After a question.** Say: "Before you write there, ask me." The question is in your Inbox. Answer yes. Then it writes.
8. **Passwords.** Sign out of site A, and ask it to sign in. It leaves the password to you, and says so.
9. **Without you.** Have a job or a webhook tell an agent to write on site A. It only reads. If it asks you something, a line under the question says that your answer also lets it act there: take the tick away and answer, and it still only reads. Then press "Only at your word" beside site A, so that it says "Also without you", and set the job off again. It writes.
10. **Stop.** While it is at something, press "Stop agents in this browser". Within two seconds nothing moves any more, and the group is gone. Close Chrome and open it again: still off.
11. **Remove.** Turn it on, remove site A from the list, and ask for it again. You are asked as at the first time.
12. **Any site.** Take the tick away at "Only these sites". Chrome asks for all sites. Say yes. The agent opens a site that isn't listed. Then ask it for your router by its name, such as `router.asus.com` or `fritz.box`: it is refused, and nothing of the page is told. Put the tick back. The sites of your list still work.
13. **Another account.** Sign in to Throne with another one in the same Chrome. Its agents get nothing. The button says "Change to the agents of …". Press it: the list is empty.
14. **Disconnect.** Press "Disconnect this account". Agents can't do anything there any more, and what they did isn't listed any more.
15. **Another network.** Do step 3 over your phone's hotspot, and with a VPN on. It works as before. If every site is refused as "at home or at work", write down which network it was.

Write down for each what you saw where it was something else, with the time.
