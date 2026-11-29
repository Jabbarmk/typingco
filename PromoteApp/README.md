# PromoteApp: Typingo WhatsApp outreach

A local helper for messaging typing centers one by one from your own WhatsApp.
It prepares a personal message and copies the poster; **you** review it and press Send.

## Run

```bash
cd PromoteApp
python import-leads.py      # reads ~/Downloads/Typingo_Sharjah_Typing_Center_Leads.xlsx
node server.js              # open http://localhost:4500
```

Put the poster in `data/` as `poster.png` / `poster.jpg`, or upload it from the page.

## Per center

1. **Open chat + copy poster**: WhatsApp opens with the message typed in; the poster is on the clipboard.
2. Press **Ctrl+V** in the chat to attach the poster, check the text, press **Send**.
3. Click **I sent it ✓**. Later, record **Replied / Interested / Not interested / STOP**.

## Keeping your number safe

WhatsApp bans numbers when people block or report them, so the app is built to keep messages wanted:

- Only mobile numbers are imported, each number once.
- One message per center. There's no follow-up button unless they reply.
- A daily limit (default 20) disables new chats once reached.
- Every message has a "reply STOP" line, and STOP means never contacting that center again.
- Stop for the day if two or more people say the message is unwanted.

For sending at volume, use the WhatsApp Business Platform (Cloud API) with an approved
marketing template, not a personal number.

Data (`data/leads.json`, `data/state.json`, poster) stays on this computer and is git-ignored.
**Export CSV** gives you the outreach status to copy back into the spreadsheet.
