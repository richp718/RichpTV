# AI clips — captions and best moments (free)

AUX33 turns your streams into captioned vertical shorts for YouTube Shorts, Reels and TikTok.

| What | How |
|---|---|
| **Clip that** (Live tab) | Last 30/60/90 s → landscape clip, vertical clip, **and a vertical clip with captions** |
| **Best moments** | After every event (or tap **Best moments** on any finished recording): AUX33 listens to the whole recording, picks the best moments and makes captioned vertical shorts, ranked |
| Transcript | Every "best moments" run also saves the full transcript (`.txt`) and subtitles (`.srt`) |
| Logo | Optional logo in the top-right corner of every short (Settings → AI clips) |

### Pick your own moments
Recordings → **Best moments** lists up to 15 ranked moments per event; the top few are already
made into shorts. For each one:
- **Watch** — plays the finished short, or (if not made yet) that part of the recording.
- **Start / End −5s +5s** — nudge where it begins and ends, then **Make short with these times**.
- **Make short**, **Download**, **Post** (YouTube Shorts / Facebook Reels), **Delete** (you can make it again later).

Caption style: short phrases in bold white with a black outline, the word being spoken in gold.
No wipes, zooms or bouncing — clean cuts.

## Where the "listening" (speech to text) happens — both free

1. **Built-in helper** (on the NAS / server). Always there, no setup. Slower: on the
   DS220+ expect very roughly 1–2 hours to process a 1-hour event (it runs in the background at
   low priority so it never disturbs a live stream). Clip-that captions take a minute or two.
2. **Your Windows PC with the RTX 3060.** Many times faster (a 1-hour event in a few minutes).
   Used automatically whenever it's switched on; otherwise AUX33 falls back to the built-in helper.

A paid cloud service can be added later for even better captions and smarter picking —
nothing is needed now.

### How "best moments" are picked (free method)
Points for: lively talking, the room reacting right after (applause/laughter), hook phrases
("the biggest mistake", "here's how", numbers and money, questions…), and — most of all — the
moments where you tapped **Clip that**. Moments start and end on full sentences. Works best on
speech (conferences, talks, podcasts, real-estate tours). For weddings and basketball, use the
**Clip that** button — your taps get the biggest boost.

## Set up the PC helper (one time, about 10 minutes)

On the Windows PC with the RTX 3060:

1. Click **Start**, type **PowerShell**, open **Windows PowerShell**.
2. Paste this line and press Enter:
   ```
   irm https://raw.githubusercontent.com/richp718/RichpTV/claude/new-session-vhavih/aux33-streamer/ai/windows/install.ps1 | iex
   ```
   - If it installs Python and then stops with an error, close PowerShell, open it again and
     paste the line once more (Windows needs a fresh window after installing Python).
   - If Windows asks whether Python may use the network, tick **Private networks** and click **Allow**.
3. At the end it shows the PC's address (e.g. `192.168.1.20`) and opens a black window called
   **AUX33 AI helper**. The first start downloads the speech model (a few minutes). When it says
   **"ready: small.en on cuda"** the graphics card is being used. ("on cpu" also works, just slower.)
4. Control page → **Settings → AI clips → Use the Windows PC** → type that address → **Save**.
   The status line should show **PC helper: ready**.

Next time, just double-click **Start AUX33 AI helper** on the desktop before (or after) an event,
and leave the black window open.

## Test checklist
- [ ] Settings → AI clips shows **Built-in helper: ready** (first start downloads the model — give it a few minutes).
- [ ] Stream some talking (Larix on the iPhone), tap **Clip that → 30s**. After a minute or two,
      Recordings → Clips shows a file ending in **vertical captions.mp4**. Check the words match.
- [ ] Talk for 5+ minutes, then **End event**. Recordings → Best moments shows progress, then the shorts.
- [ ] PC helper: start it, add its address, make another clip — it should be much faster.
