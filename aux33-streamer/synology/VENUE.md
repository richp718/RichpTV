# Stream from any venue to your Synology NAS

With 145 Mbps upload at home, your NAS can be the real AUX33 server — no cloud
server needed. The YoloBox at the venue sends over LTE to your house; your NAS sends on
to YouTube/Facebook.

This takes about 20 minutes, once. You'll do it in three places: DSM (the NAS), your
home router, and the AUX33 control page.

> **Before you rely on it:** if your home loses power or internet during an event, the
> stream stops. A small UPS (battery backup) for the NAS and router is a good idea.

---

## Step 1 — Give the NAS a fixed address at home

So the router always knows where the NAS is.

1. DSM → **Control Panel → Network → Network Interface** → select **LAN 1** → **Edit**.
2. **IPv4** tab → **Use manual configuration**. Keep the address it already has
   (e.g. `192.168.1.23`), and the same Subnet mask, Gateway and DNS it showed.
3. **OK**. (If you'd rather, set a "DHCP reservation" for the NAS in your router instead.)

## Step 2 — Get a free web address for your NAS

So the YoloBox can find your house even when your internet provider changes your IP.

1. DSM → **Control Panel → External Access → DDNS** → **Add**.
2. **Service provider:** Synology.
3. **Hostname:** pick a name, e.g. `richp-aux33` → it becomes **richp-aux33.synology.me**.
4. Tick **Get a certificate from Let's Encrypt and set it as default certificate**.
5. Log in with your Synology account if asked → **OK**. Wait until Status says **Normal**.

## Step 3 — A secure (HTTPS) address for the control page

1. DSM → **Control Panel → Login Portal → Advanced → Reverse Proxy** → **Create**.
2. Fill in:
   - **Description:** AUX33
   - **Source:** Protocol **HTTPS**, Hostname **richp-aux33.synology.me** (yours), Port **8443**
   - **Destination:** Protocol **HTTP**, Hostname **localhost**, Port **8033**
3. **Save**.

## Step 4 — Open the doors on your home router

Open your router's settings page (often `192.168.1.1` or the router's app; look for
**Port Forwarding**, **Virtual Server** or **NAT**). Add these, all pointing to your NAS
address from Step 1:

| Name | Port | Protocol | Why |
|---|---|---|---|
| AUX33 SRT | 8890 | **UDP** | YoloBox over SRT (best on LTE) |
| AUX33 RTMP | 1935 | TCP | YoloBox over RTMP (backup) |
| AUX33 page | 8443 | TCP | Control page from your phone anywhere |

Do **not** forward ports 5000/5001 (the DSM login) — not needed.

## Step 5 — Tell AUX33 its web address

1. Control page → **Settings → YoloBox setup**.
2. **Address the YoloBox should use:** `richp-aux33.synology.me` → **Save address**.
3. The SRT and RTMP addresses above it now use that name. Put the new **SRT URL**
   into the YoloBox (save it as a preset called "AUX33 venue").

## Step 6 — Test it from "outside"

Turn **Wi-Fi off** on your iPhone (so it uses cellular, like a venue):

1. Open **https://richp-aux33.synology.me:8443** — you should get the control page with a
   padlock. Log in, and **Add to Home Screen** (this is now your everywhere address).
2. In **Larix**, make a second connection using the new address:
   `rtmp://richp-aux33.synology.me:1935/live/<your stream key>` and start it.
   The **Venue feed** card should turn green.
3. Try the unplug test again over cellular.

### If Step 6 doesn't connect
- Double-check the router rules point to the NAS address and the protocols (8890 is **UDP**).
- DSM firewall (**Control Panel → Security → Firewall**): if it's on, allow 8033, 8443, 1935, 8890.
- Some internet providers share one public address between many homes ("CGNAT"), which
  blocks all port forwarding. Ask your provider for a "public IPv4 address" (often free), or
  use the cloud server version instead (see `../README.md`).
