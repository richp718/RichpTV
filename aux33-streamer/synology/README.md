# Try AUX33 Streamer on your Synology DS220+ (free, at home)

This runs the whole system on your NAS so you can try it before renting a cloud
server. Everything works the same, except:

- It only works **at home** (the YoloBox and your phone must be on your home Wi-Fi).
  That's fine for testing: the NAS still sends to the real YouTube and Facebook.
- The NAS has a small processor, so it starts at **720p**. If you get a
  "Server is overloaded" alert, turn **Backup slate** off in Settings (then it
  barely uses any processor).
- There's no padlock (HTTPS). That's OK at home.
- Recordings are saved straight onto the NAS.

You need DSM 7.2 or newer (Control Panel → Info Center shows the version).

---

## Step 1 — Download the files (on your PC or Mac)

1. Open this link — it downloads a ZIP file:
   **https://github.com/richp718/RichpTV/archive/refs/heads/claude/new-session-vhavih.zip**
2. Unzip it (double-click on Mac; on Windows right-click → **Extract All**).
3. Inside, find the folder called **aux33-streamer**.

## Step 2 — Put the folder on the NAS

1. Log in to DSM in your browser.
2. Open **Package Center**, search **Container Manager**, and install it
   (this also creates a shared folder called **docker**).
3. Open **File Station** → open the **docker** folder → **Upload** → **Upload - Skip**,
   and upload the whole **aux33-streamer** folder.
   (If Upload only accepts files: on the PC drag the folder into the File Station window instead.)

You should now have `docker/aux33-streamer/` with folders `app`, `mediamtx`, `synology` inside.

## Step 3 — Start it

1. Open **Container Manager** → **Project** → **Create**.
2. **Project name:** `aux33`
3. **Path:** click **Set Path** and pick `docker/aux33-streamer/synology`.
4. It says a docker-compose.yml already exists → choose **Use the existing docker-compose.yml**.
5. In the text that appears, change these two lines:
   - `ADMIN_PASSWORD: "change-me"` → your own password, e.g. `"Richp2026"` (letters and numbers only, keep the quotes)
   - `TZ: "America/New_York"` → your time zone if different
6. Click **Next** until you reach the end (skip "Web portal" settings), tick **Start the project once it is created**,
   and click **Done**.

The first start takes **5–10 minutes** (it downloads and builds everything). When the
project shows **Running** with 2 containers, it's ready.

## Step 4 — Open the control page

Find your NAS address (Control Panel → Network → Network Interface, e.g. `192.168.1.50`).

On your iPhone (on home Wi-Fi), open: **http://192.168.1.50:8033** (use your NAS address).
Log in, then **Share → Add to Home Screen**.

## Step 5 — Try it

Follow sections 2 and 3 of the main guide (`aux33-streamer/README.md`):

- **Settings → YoloBox setup** shows the addresses for the YoloBox (they use your NAS address).
- Add YouTube / Facebook on **Destinations** (use an unlisted YouTube stream / Facebook "Only Me" to test).
- Set up ntfy alerts and send a test alert.
- Go Live, then **stop the YoloBox mid-stream** — viewers should see "We'll be right back"
  and your phone should buzz. Start it again; it switches back by itself.
- End event → the recording is in **Recordings**, and also in File Station under
  `docker/aux33-streamer/synology/recordings/finished`.

## If something goes wrong

- **Page won't open:** Container Manager → Project → aux33 → check both containers are running.
  Open the **app** container → **Log** to see messages.
- **YoloBox won't connect:** make sure the YoloBox is on the same Wi-Fi as the NAS, and
  that the Synology firewall (Control Panel → Security → Firewall) isn't blocking ports
  1935, 8890 (UDP) and 8033.
- **Changing the password later:** Container Manager → Project → aux33 → **Stop** →
  **Edit** (YAML) → change it → **Save** → **Start**.

## AI clips (captions + best moments)

See **[../AI-CLIPS.md](../AI-CLIPS.md)** — works on the NAS for free, much faster with your RTX 3060 PC.

## Stream from venues to your NAS

Your home upload (145 Mbps) is plenty, so the NAS can be your real event server.
Follow **[VENUE.md](VENUE.md)** — about 20 minutes, all clicks.

## Updating to a new version

**Most updates: Control page → Settings → Software update → Update now.** About 30 seconds;
settings, keys and recordings are kept. (Not possible while live.)

**Bigger updates** (when I tell you, or the page says "needs the full update"):
**Control Panel → Task Scheduler → AUX33 update → Run**, wait 5–15 minutes, then check
`docker/aux33-streamer/update-log.txt` ends with **DONE**. (Set-up of that task: see below.)

### Setting up the "AUX33 update" task (one time)
Control Panel → Task Scheduler → Create → Scheduled Task → User-defined script.
General: name `AUX33 update`, user **root**, untick Enabled. Task Settings → Run command:
```
curl -fsSL https://raw.githubusercontent.com/richp718/RichpTV/claude/new-session-vhavih/aux33-streamer/synology/update-nas.sh | bash
```

### One-time manual update (only if Settings has no "Software update" section yet)
1. Download the ZIP again (same link as Step 1) and unzip it.
2. **File Station → docker → aux33-streamer** → upload the **app** folder from the ZIP and
   choose **Overwrite** (leave the `synology` folder alone — it holds your password,
   settings and recordings).
3. **Container Manager → Project → aux33 → Action → Build**, then **Action → Start**.

### Using the NAS video chip for 1080p (optional)
Add these two lines to the project settings (Container Manager → project **aux33** → stop it →
YAML / Edit, or open `docker/aux33-streamer/synology/docker-compose.yml` with the
**Text Editor** package), directly under `- "8033:8080"`, with the same spacing:
```
    devices:
      - /dev/dri:/dev/dri
```
Save, then **Build** and **Start**. Then:
- **Settings → Broadcast:** the grey box tells you if the NAS video chip is in use
  ("hardware"). If it is, choose **1080p 30fps** and Save.
- If the project won't start and mentions `/dev/dri`, remove the two `devices` lines again
  (Step 4) — it will run in software at 720p.

## When you're ready for the cloud server

Stop the project in Container Manager, then follow `aux33-streamer/README.md`. Your
test recordings stay on the NAS.
