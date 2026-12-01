# Connect YouTube and Facebook (one time, free)

Connecting lets AUX33:
- show **YouTube + Facebook chat together** on the **Chat** tab, and reply from your phone
- put a comment **on screen** (tap it in the Chat tab)
- show **viewer counts** while live, and peak/average viewers after the event
- send a preset's **title and description** to the live video automatically
- **post shorts** to YouTube Shorts and Facebook Reels (the **Post** button on the Recordings tab)

Both platforms make you create your own free "developer app". It's a one-time job; after that it
just works. Nothing here costs money.

---

## YouTube (about 10 minutes)

Use the Google account that owns (or manages) your YouTube channel.

1. Go to **console.cloud.google.com** and sign in.
2. At the top, click the project picker → **New project** → name it `AUX33` → **Create**.
   Make sure `AUX33` is selected at the top afterwards.
3. Menu → **APIs & Services → Library** → search **YouTube Data API v3** → **Enable**.
4. Menu → **APIs & Services → OAuth consent screen** (may be called **Google Auth Platform**):
   - **Get started**: App name `AUX33`, your email as support email → **Next**.
   - Audience: **External** → **Next** → your email as contact → agree → **Create**.
   - Go to **Audience** and click **Publish app** → **Confirm**. (If you skip this, Google signs
     you out of AUX33 every 7 days.)
5. Menu → **APIs & Services → Credentials** (or **Clients**) → **Create credentials → OAuth client ID**:
   - Application type: **TVs and Limited Input devices** → name `AUX33` → **Create**.
   - Copy the **Client ID** and the **Client secret**.
6. AUX33 control page → **Settings → Platform connections → YouTube**: paste both → **Connect YouTube**.
7. A code appears. On your phone go to **google.com/device**, type the code, pick the account /
   channel, and allow it.
   - You'll see "Google hasn't verified this app" — that's normal for your own app: tap
     **Advanced → Go to AUX33**.
8. Back in AUX33 it says **Connected: (your channel)**.

> YouTube gives each project a free daily allowance. Chat for a few hours a day is fine.
> Each **Short you post** uses a big chunk: about **6 posts per day**.

---

## Facebook (about 10 minutes)

Use your personal Facebook login that is an **admin** of your Page (and your clients' Pages).

1. Go to **developers.facebook.com** → log in → **Get started** (verify your phone/email if asked).
2. **My Apps → Create app** → name `AUX33` → use case **Other** → type **Business** → **Create app**.
3. **App settings → Basic**: copy the **App ID** and the **App secret** (click **Show**).
4. Menu **Tools → Graph API Explorer**:
   - **Meta App**: AUX33.
   - **User or Page**: **Get User Access Token**.
   - **Add a permission** and tick: `pages_show_list`, `pages_read_engagement`,
     `pages_read_user_content`, `pages_manage_engagement`, `pages_manage_posts`, `publish_video`.
   - **Generate Access Token** → in the pop-up choose **all the Pages** you want AUX33 to use → allow.
   - Copy the long token shown in the box.
5. AUX33 → **Settings → Platform connections → Facebook**: paste **App ID**, **App secret** and the
   **token** → **Connect Facebook**. Tick the Pages whose live chat you want.

You do **not** need to send the app to Meta for review, and you can leave it in **Development**
mode: it works for every Page where you are an admin. For a client's Page, ask the client to add
you as a Page admin (or "Facebook access with full control"), then repeat step 4–5.

If Facebook ever stops working (for example after you change your Facebook password), repeat steps 4–5.

---

## Using it at an event
- Go live as usual. About a minute later the **Chat** tab shows YouTube and Facebook comments.
- **Reply**: type at the bottom, pick **Both / YouTube / Facebook**, **Send**. Replies on Facebook
  come from your Page.
- **On screen**: tap a comment → it appears as a card at the bottom of the picture for 20 seconds
  (change the time under "Show your own text on screen"). **Hide** removes it early. You can also
  put your own text on screen. *Needs Backup slate ON (Settings), because that is when the server
  draws on the picture.*
- **Titles**: put a title/description in a client preset (Plan tab) and pick the preset before
  Go Live — AUX33 sets it on YouTube and Facebook once they show the stream as live.
- **Viewers** appear on the Live tab; peak/average are saved with the event.
- **Instagram** chat can't be shown — Instagram doesn't allow other apps to read it.

## Watching the stream from the control page
Tap **Watch** (Live or Chat tab): a player opens at the top of the page and **stays there while you switch tabs**, so you can watch and chat at the same time. **Smaller** shrinks it, **✕** closes it. It shows exactly what
viewers see — venue feed or slate, plus any comment you put on screen — a few seconds behind.
Before you Go Live it shows the incoming venue feed, so you can check the YoloBox is sending.
- **Low data (360p)**: about 0.7 Mbps — use this on a phone over LTE.
- **Full quality**: the real broadcast (up to ~6 Mbps) — fine on Wi-Fi.
Sound starts muted; tap **Sound on**.

**Clip that** is on both the Live and Chat tabs. Each clip shows up under **Recent clips** right there with **Watch**, **Download** and **Delete** (it takes a minute or two to make, then captions are added).

## Test checklist
- [ ] Settings shows **Connected** for YouTube and Facebook.
- [ ] Go live to an unlisted YouTube stream and an "Only me" Facebook stream; comment from your phone
      on both — they appear in the Chat tab within ~10 seconds.
- [ ] Reply from AUX33 — it shows up on both platforms.
- [ ] Tap a comment → it appears on the picture on both platforms.
- [ ] Preset title appears on YouTube/Facebook a minute after going live.
- [ ] Recordings → a short → **Post** → YouTube → it appears in YouTube Studio as a Short.
