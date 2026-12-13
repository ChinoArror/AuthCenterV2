# Privacy policy requirements for V2 Apps

> Updated: 2026-12-13. Every V2 SubApp must publish a privacy policy and enter its URL in the App profile. It is shown to people when they approve an AI agent, and it is required before an App can expose an MCP resource.

## Where it is used {#where}

- **App profile** (administrator: Applications › App › App profile): the privacy policy URL, with the optional homepage and Terms of Service URLs and the App icon.
- **AI agent approval**: the consent screen links to your homepage, privacy policy and terms from the App description.
- **MCP resources**: an MCP resource cannot be added or activated without a privacy policy URL.
- **Public AI directories** (for example ChatGPT and Claude) also reject listings without a complete privacy policy.

## URL rules {#url}

1. A public `https://` page, reachable without signing in, that returns the policy itself (not a redirect to a sign-in page or a file download).
2. Stable: keep the same address when you update the text, and show the date of the last change on the page.
3. In the language of your App's users; if the App supports English and Japanese, provide both or link between them.

## Required content {#content}

Your policy must say, in plain language:

1. **Who you are** and how to contact you about privacy (an e-mail address or form).
2. **What data you collect**, by category: account data received from Aryuki Account (the UUID, username, name, e-mail address and profile photo you actually use), content people create in your App, usage data, and anything you collect yourself.
3. **Why** you use each category (providing the service, security, support, analytics), and what you never do (for example, selling personal data).
4. **AI agents (MCP)**: that people can connect AI apps such as ChatGPT or Claude, that those agents act with the permissions the person approves, which data your tools return to agents, and that people can remove an agent at any time under *Connected agents* in their Aryuki account.
5. **AI processing**, if your App sends content to AI models (including through Aryuki Billing's AI gateway): what is sent and whether it is used for training (it must not be, unless the person explicitly agrees).
6. **Who receives data**: hosting and infrastructure providers, payment processing through Aryuki Billing, and any other processors, by category.
7. **Retention**: how long you keep each category, and what happens when a person deletes content or their account.
8. **People's choices and rights**: how to access, export, correct or delete data, and how to withdraw consent.
9. **Security**: in general terms, how you protect data.
10. **Children**: whether the App is intended for children, and how you handle their data if so.
11. **Changes**: how you notify people about material changes.

## What Aryuki Account handles for you {#platform}

Sign-in, passwords, 2-step verification, account deletion, payments and Billing records are handled by Aryuki Account and Aryuki Billing under their own privacy policy. Your policy may refer to it for those parts, but it must still describe what your App receives and does with that data.

## Checklist before going live {#checklist}

- [ ] The URL opens without signing in and shows the current policy.
- [ ] Every data category your App and its MCP tools use is listed.
- [ ] The AI agents section matches the permissions in your capability manifest.
- [ ] The policy is linked from your App's own interface as well.
