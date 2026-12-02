# AUX33 Streamer

Your own replacement for Restream, running on a rented cloud server.
The YoloBox sends **one** stream to your server; the server sends it on to
Facebook, YouTube, Instagram and any other RTMP destination, records it, and
texts your phone if anything goes wrong.

**Stage 1 (this version): core streaming**

| Feature | Status |
|---|---|
| YoloBox in over **SRT** (best on hotspots) or RTMP | ✅ |
| Out to Facebook, YouTube, Instagram (vertical 9:16), any custom RTMP/RTMPS | ✅ |
| Every stream recorded automatically, original YoloBox quality | ✅ |
| One MP4 per event, saved when you press **End event** | ✅ |
| Copy to the Synology NAS (Cloud Sync, no extra software) | ✅ |
| **Venue drops? Platforms stay live** with a "We'll be right back" slate, then switch back by themselves | ✅ |
| Phone alerts: feed dropped / back, weak upload, destination failed, disk full | ✅ |
| Phone-friendly control page, password, HTTPS | ✅ (basic — Stage 2 adds presets, viewer counts) |
| **Clip that** button — last 30/60/90 s as landscape + vertical clips | ✅ |
| Client presets, scheduled streams, pre-recorded video played as live | ✅ |
| **AI shorts**: captions on clips, best moments found after each event, transcripts (free, on the NAS or your RTX 3060 PC) — see [AI-CLIPS.md](AI-CLIPS.md) | ✅ |
| **Chat**: YouTube + Facebook in one feed, reply, comments on screen, viewer counts, titles pushed, shorts posted — see [CONNECT.md](CONNECT.md) | ✅ |
| **Graphics**: logo bug, lower thirds, "Starting soon" countdown that cuts to the venue feed at zero | ✅ |
| **After the event**: stats per event, private client download page | ✅ |
| Hardware (video chip) encoding on Intel machines like the Synology DS220+ | ✅ automatic, falls back to software |

Coming next: Stage 2 (presets per client, viewer counts), Stage 3 (combined chat),
Stage 4 (AI shorts / "Clip that"), Stage 5 (overlays, scheduling, stats, client pages).

---

> **Want to try it free first?** Run it on your Synology NAS at home: see [synology/README.md](synology/README.md).

## 1. Set up the server (one time, about 15 minutes, no typing commands)

### Pick a server
You need **4 CPU cores and 8 GB memory** (the backup slate re-encodes the
picture once, which takes about 2 cores at 1080p). Good choices:

- **Hetzner Cloud** → CPX31 (4 vCPU / 8 GB), Ubuntu 24.04, US location
- **DigitalOcean** → Basic Droplet, 4 vCPU / 8 GB, Ubuntu 24.04

Pick the US region closest to most of your events. Recordings use about
**2.7 GB per hour**, so a 160 GB disk holds about 50 hours — delete old ones on
the Recordings tab (after the NAS has copied them).

### Create it with the installer already filled in
While creating the server, find the box called **"Cloud config" / "User data"**
(Hetzner: *Cloud config*; DigitalOcean: *Advanced options → Add initialization scripts*)
and paste this, changing the password (use letters and numbers only):

```bash
#!/bin/bash
export AUX33_PASSWORD='pick-a-strong-password'
export AUX33_TIMEZONE='America/New_York'
curl -fsSL https://raw.githubusercontent.com/richp718/RichpTV/main/aux33-streamer/install.sh | bash
```

Time zone options: `America/New_York`, `America/Chicago`, `America/Denver`, `America/Los_Angeles`.

Create the server, copy its **IP address**, and wait about **5 minutes**.

### Open the control page
Go to `https://<your IP with dashes>.sslip.io` — for IP `203.0.113.10` that's
**https://203-0-113-10.sslip.io**. (sslip.io is a free service that gives your
server a web address so it can have a proper HTTPS padlock.)

Log in with the password you chose. On iPhone: **Share → Add to Home Screen**
so it opens like an app.

> Want your own address like `stream.richpproductions.com`? Point a DNS "A"
> record at the server IP and add `export AUX33_DOMAIN='stream.richpproductions.com'`
> to the box above (or ask Claude to change it later).

---

## 2. One-time setup on the control page

### Point the YoloBox at your server
Control page → **Settings → YoloBox setup** shows your addresses with Copy buttons.

On the YoloBox: **Live → Custom RTMP** (or **SRT**):

- **SRT (use this on hotspots / LTE):** paste the *SRT URL*.
  Set the YoloBox SRT **latency to 2000 ms** if it asks. Higher latency = more
  time to repair a shaky connection.
- **RTMP:** *Server URL* = the RTMP server, *Stream key* = the RTMP stream key.

Save it as a YoloBox preset so you never type it again.

### Add your destinations
**Destinations → + Add destination**

- **YouTube:** server URL is filled in. Paste the stream key from
  YouTube Studio → Create → Go live → Stream.
- **Facebook:** server URL is filled in. Paste the key from Facebook → Live video
  → Streaming software. Turn on **"Use persistent stream key"** so it never changes.
- **Instagram:** Instagram gives a new server URL **and** key every time
  (instagram.com → Create → Live video). Paste both before each event. Picture is
  set to **Vertical** automatically. Instagram does not allow its chat to be read
  by other apps, so IG chat won't appear in AUX33.
- **Other:** any RTMP/RTMPS server URL + key (Twitch, Vimeo, a client's own platform…).

### Turn on phone alerts (free)
1. Install **ntfy** from the App Store.
2. Tap **+**, type the topic shown on **Settings → Phone alerts**, Subscribe.
3. Tap **Send test alert** on the control page. Your phone should buzz.

(Prefer Pushover? Paste your Pushover user key and app token in the same section.)

### Copy recordings to the Synology NAS (optional)
On the Synology (DSM):
1. **Package Center** → install **Cloud Sync**.
2. Cloud Sync → **+** → **WebDAV**.
3. Server address, username and password: copy them from **Settings → Copy recordings
   to the Synology NAS** on the control page.
4. Local path: e.g. `/video/AUX33`. Remote path: `/finished` (just the finished
   event files) or `/` (everything, including raw pieces).
5. Sync direction: **Download remote changes only**. Tick **"Don't remove files in
   the destination folder when they are removed in the source folder"** so you can
   delete files on the server without losing the NAS copy.

---

## 3. How to use it at an event

1. Start streaming on the YoloBox. The **Venue feed** card turns green and shows the
   upload speed. (It's recording on the server from this moment.)
2. Type the **Event name** (used for the recording file name).
3. Check the destinations you want are switched on, then tap **Go Live**.
4. During the event watch the Live tab:
   - **What viewers see** says *VENUE FEED* or *SLATE*.
   - Each destination shows a green dot and its speed.
   - Need a break? Tap **Show "Be right back" slate now**. Tap again to return.
5. If the venue connection drops, you don't need to do anything: viewers see the
   slate, your phone gets an alert, and it cuts back automatically when the YoloBox
   reconnects.
6. Tap **End event**. All platforms stop, and the recording is joined into one MP4
   on the **Recordings** tab (long events take a few minutes).

You can also tap **Go Live** before the YoloBox is sending — the platforms will
show the slate until the feed arrives.

### Clip that
While the venue feed is connected, tap **Last 30s / 60s / 90s** on the Live tab. A few
moments later the **Recordings → Clips** list has two files: a landscape clip and a vertical
9:16 clip ready for Shorts / Reels / TikTok. (Captions and automatic "best moments" come in
the AI clips update.)

### Client presets (Plan tab)
Save which destinations each client uses, the event name, and a title/description.
On the Live tab pick the preset before **Go Live** — the right destinations switch on.
(For now, paste the title/description into YouTube/Facebook yourself; pushing them
automatically needs the platform connections that come with the chat update.)

### Schedule a stream (Plan tab)
Pick a start time (and optionally an end time), a preset, and what to stream. At that time
AUX33 goes live by itself and your phone gets an alert. For a venue stream it shows the slate
until the YoloBox connects. The server must be on.

### Play a pre-recorded video as live (Plan tab)
Upload a finished MP4 under **Videos to play as live**. Then either pick it on the Live tab
("What to stream" → *Play an uploaded video as live*) or schedule it. It plays once at normal
speed on every destination and ends the broadcast when it finishes.

### Graphics (Live Studio → Graphics)
All drawn on the broadcast by the server, so they appear on every platform (needs Backup slate ON).
- **Logo in the corner**: upload your logo (or a client's) under **Settings → Logo on the broadcast**
  — pick the corner, size and opacity. Tick/untick **Logo in the corner** on the Graphics card any time.
- **Lower thirds**: type a name and title → **Show lower third**. It stays up 10 seconds (change in
  Settings). Names you've used appear as buttons for one-tap reuse.
- **"Starting soon" countdown**: tick it on the Go Live card (or tap **Start countdown** once live).
  Viewers see your logo, the event name, the start time and a big countdown; at zero it cuts to the
  venue feed by itself. **Go to venue feed now** ends it early.

### After the event (Recordings → Past events)
Each event shows its length, peak/average viewers per platform, chat messages, shorts and clips.
**Copy client link** gives you a private page (no login) where the client can watch and download
their full recording, highlight shorts and clips. Send it by text or email. (On the NAS, the link
only works outside your home once VENUE.md is set up — copy it while using your outside address.)

### Settings worth knowing
- **Quality:** 1080p 30fps is the default. 1080p 60fps for basketball needs a
  bigger (8-core) server. If you ever get the "Server is overloaded" alert, choose 720p.
- **Backup slate:** On (recommended). Turning it off sends the YoloBox feed straight
  through with no re-encoding, but then a drop can end the broadcast on Facebook/YouTube.
- **Slate picture:** upload your own 1920×1080 PNG/JPG (e.g. a branded RichpProductions
  or client card) under Settings.
- **Vertical picture:** by default the server cuts the middle 9:16 out of the main
  picture for Instagram. If the YoloBox sends its own vertical feed, choose
  "YoloBox vertical feed" and use the vertical address under Settings.

---

## 4. Test checklist (do this at home before the first real event)

Make an **unlisted** YouTube stream and a Facebook test (Only Me) for this.

- [ ] Control page opens with a padlock (HTTPS) on iPhone and on the PC.
- [ ] Wrong password is refused; right password logs in.
- [ ] ntfy test alert arrives on the iPhone.
- [ ] YoloBox over **SRT** on home Wi-Fi: Venue feed turns green with a Mbps number.
- [ ] Go Live → YouTube and Facebook both show green dots and play the picture with sound.
- [ ] Instagram (or a second test destination set to Vertical) gets a 9:16 picture.
- [ ] **Pull the plug test:** stop streaming on the YoloBox. Within ~3 seconds viewers
      see the slate, the platforms stay live, and an alert arrives. Start the YoloBox
      again: it cuts back by itself and a "Venue feed is back" alert arrives.
- [ ] **Hotspot test:** switch the YoloBox to the iPhone hotspot / LTE and walk around.
      Watch lost/dropped packets on the Venue feed card.
- [ ] "Show slate now" button works both ways.
- [ ] Put a wrong stream key on a destination: it shows a red dot with a reason, and
      an alert arrives after ~20 seconds.
- [ ] End event → the Recordings tab shows one MP4 that downloads and plays.
- [ ] Synology Cloud Sync copies the finished file.
- [ ] Reboot the server mid-test (in the Hetzner/DO website): after a minute the
      streams come back by themselves.

---

## Updating

Run the same installer again — it keeps your settings, keys and recordings.
On Hetzner/DigitalOcean open the server's **Console** in the website, log in, and paste:

```bash
curl -fsSL https://raw.githubusercontent.com/richp718/RichpTV/main/aux33-streamer/install.sh | bash
```

Don't update during an event.

## Costs

| | Per year |
|---|---|
| 4 vCPU / 8 GB server (Hetzner CPX31 class) | roughly $190–$300 |
| ntfy alerts, sslip.io address, HTTPS certificate | free |
| **Total (Stage 1)** | **well under the $350 target** (Restream: ~$900) |

Check the current price on the provider's site when you sign up.

## How it works (for the curious)

```
YoloBox ──SRT/RTMP──► MediaMTX (media server, records to disk)
                          │
                          ▼
                    AUX33 app "switcher": venue picture OR slate, 30/60 times a second
                          │ encodes once (x264)
                          ▼
                    MediaMTX "program" ──► Facebook / YouTube / custom  (copied, no extra encoding)
                    "program-vertical"  ──► Instagram (9:16)
```

Files: `docker-compose.yml` (all services), `mediamtx/` (media server settings),
`app/` (control page, switcher, alerts, recordings), `caddy/` (HTTPS),
`install.sh` (installer). Settings live in `data/settings.json`, recordings in `recordings/`.
