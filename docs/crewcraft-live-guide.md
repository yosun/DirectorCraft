# CrewCraft Live: connect your Kiro Crew

CrewCraft Live shows your own Kiro Crew on an RTS map. Your code is the terrain, each session is a unit standing where it works, and you give orders the way you would in an RTS: start a session, send a message, stop a turn, allow a tool. This guide covers setup, daily use, and what to do when something goes wrong.

Applies to the live site as of commit `6f9feba`. The technical design is in `docs/crew-live-mode.md`.

## What you need

- Kiro Crew running on the same computer as your browser.
- Node 18 or newer ([download](https://nodejs.org/en/download)).
- Chrome or Edge. Firefox and Safari have not been tested.

## Set up (once, about 2 minutes)

1. Open [directorcraft.tech/?domain=crew](https://directorcraft.tech/?domain=crew) and click **Kiro Crew (live)** at the top.
2. Click **Copy setup command**. The site picks the command for your system.
3. Paste it into Terminal (PowerShell on Windows) and press Return. It ends with:
   > The CrewCraft helper is installed and running in the background. It starts again when you sign in.
4. Back on the site, a small window opens on your computer with a 4-digit code. Check that it matches the code on the site, then press **Allow**.
5. If the browser asks whether the site may look for devices on your local network, press **Allow**.
6. The footer now reads **Live Kiro Crew: connected (gateway …)** and your sessions appear on the map.

You only do this once. The helper starts at login, and the site reconnects by itself on later visits.

**Prefer your agent to do it?** Click **Copy for my Kiro Crew agent** instead of step 2 and paste the message into any Kiro Crew chat. The agent runs the install. You still press **Allow** yourself; the message tells the agent not to.

For reference, the setup command is:

- macOS and Linux:
  ```
  mkdir -p ~/.directorcraft && curl -fsSL https://directorcraft.tech/crew-bridge.mjs -o ~/.directorcraft/crew-bridge.mjs && node ~/.directorcraft/crew-bridge.mjs install
  ```
- Windows (PowerShell):
  ```
  New-Item -ItemType Directory -Force $HOME\.directorcraft | Out-Null; iwr https://directorcraft.tech/crew-bridge.mjs -OutFile $HOME\.directorcraft\crew-bridge.mjs; node $HOME\.directorcraft\crew-bridge.mjs install
  ```

## Using it

**Read the map.** Each session is a unit placed on the part of your code it works in. Running sessions show what they are doing (for example "Running execute_bash"). A **!** badge means the session is waiting for you to allow or deny a tool. Subagents stand beside the session that started them. Alerts at the top point you at sessions that need attention.

**Select.** Click a unit, Shift-click to add more, or drag a box around several. `Ctrl+1` saves the selection as group 1, and `1` brings it back.

**Open a terminal.** Click a session to open its terminal. It shows messages and tool calls, each marked running, done or failed. Several terminals open as tabs. Type in the box at the bottom to send a message. `Esc` closes the front tab.

**Give orders.** With sessions selected, the command card offers:

| Order | What it does |
|---|---|
| New session | Starts a session with a title, folder, agent and first message |
| New session here / Work here | Right-click a spot on the map to start or send work there |
| New folder | Creates a Kiro Crew folder |
| Send message | Sends one message to every selected session |
| Move to folder | Moves sessions to a folder |
| Rename session | Renames it |
| Stop turn | Stops the current turn |
| Allow tool / Deny tool | Answers a waiting approval |
| Archive session | Archives it (asks you to confirm) |

These orders act on your real Kiro Crew and are marked "Cannot be undone". Archived sessions are still in Kiro Crew's History. A greyed-out order says why it is unavailable.

**Simulator.** **Local simulator** at the top switches back to the offline demo with workers and documents. Nothing there touches your Kiro Crew.

## What the site can see

- The site talks only to the helper on your computer (`127.0.0.1:1337`), never to a server of ours.
- It sees your session titles, messages, tool calls, folder names and the names of files and folders in your projects, which it uses to draw the map. It does not read file contents. This data stays in your browser.
- Only sites you approved with **Allow** can connect. The helper refuses every other site.

## Troubleshooting

| What you see | What to do |
|---|---|
| The site keeps waiting for the helper | Press **Connect to the helper**. If that fails, run `node ~/.directorcraft/crew-bridge.mjs status` in a terminal. If it is not running, paste the setup command again. |
| "Port 1337 … is already in use" | Something else uses port 1337. Stop it, then run the setup command again. The site can only reach port 1337, so a different port will not work. |
| The browser blocked the connection | Open the site settings (the icon left of the address), allow **Local network access**, then press **Retry**. |
| `kirocrew` not found | Make sure Kiro Crew is installed and open, then run the setup command again. |
| Pairing denied or expired | Press **Try again** or **Open the approval window again**, then press **Allow** within 2 minutes. The code changes each time. |
| An older helper is installed | Paste the setup command again. It replaces the helper and restarts it. (A "A newer helper is out" bar with **Copy update command** is built but not live yet.) |
| Footer says "Live Kiro: not verified" | Not connected yet. Follow the Connect panel's current step. |

## Remove or reset

- Revoke all approved sites: `node ~/.directorcraft/crew-bridge.mjs forget`
- Uninstall the helper: `node ~/.directorcraft/crew-bridge.mjs uninstall`
- Uninstall and delete the approved sites too: `node ~/.directorcraft/crew-bridge.mjs uninstall --purge`

On Windows use `$HOME\.directorcraft\crew-bridge.mjs` in place of `~/.directorcraft/crew-bridge.mjs`.

## Known limits

- The helper has not yet been run against a real Kiro Crew gateway outside tests. Sign-in is the least proven step. If it fails, the Connect panel shows the gateway's reason; please report it.
- The macOS, Linux and Windows background installs have only been tested with fakes.
- Firefox and Safari are untested.
- The helper does not update itself. Run the setup command again after a site update.
