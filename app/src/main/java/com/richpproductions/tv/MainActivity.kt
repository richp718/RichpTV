package com.richpproductions.tv

import android.content.Intent
import android.os.Bundle
import android.view.KeyEvent
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** The menu across the top and the page under it. */
class MainActivity : BrowseActivity() {

    val scope: CoroutineScope get() = lifecycleScope
    private lateinit var topBar: TopBar
    private lateinit var box: FrameLayout
    private val pages = HashMap<Section, Page>()
    private var section: Section? = null
    private val page: Page? get() = section?.let { pages[it] }

    private var loaded = false
    /** The playlist couldn't be loaded; Settings offers to try again. */
    var loadFailed = false
        private set
    private var loadError = ""
    private var closing = false
    private var show: LoadingShow? = null
    private var skipShow: CompletableDeferred<Unit>? = null
    /** Compared on return, to notice something was hidden on another screen. */
    private var hiddenSeen = 0
    private var stopped = false
    private var loadJob: Job? = null
    private var latestRelease: Updater.Release? = null
    private var downloaded: Pair<Int, java.io.File>? = null
    private lateinit var btnUpdate: Button

    private val setupLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        when {
            !Prefs.hasPlaylist -> if (!loaded) finish()
            it.resultCode == RESULT_OK -> playlistChanged()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Prefs.init(this)
        setContentView(R.layout.activity_main)
        topBar = findViewById(R.id.topBar)
        box = findViewById(R.id.pageBox)
        topBar.onPick = { s ->
            when {
                s == Section.SETTINGS -> profileMenu()
                !loaded -> {}
                else -> goTo(s)
            }
        }
        // Settings always exists: it is where a broken playlist gets fixed
        pages[Section.SETTINGS] = SettingsPage(this, add(R.layout.page_settings))
        btnUpdate = findViewById(R.id.btnUpdate)
        btnUpdate.setOnClickListener { updateApp() }
        click(R.id.btnPlaylist) { playlistMenu() }
        click(R.id.btnCats) { openCategories() }
        click(R.id.btnReload) { loadPlaylist(force = true) }
        click(R.id.btnCopyTo) { Transfer.showSend(this) }
        click(R.id.btnCopyFrom) { Transfer.showReceive(this) { dropPages(); loadPlaylist(force = true) } }
        click(R.id.btnClose) { closeApp() }
        click(R.id.btnFormat) {
            Prefs.liveFormat = if (Prefs.liveFormat == "ts") "m3u8" else "ts"
            toast("Live format set to ${Prefs.liveFormat.uppercase()}. Reloading…")
            loadPlaylist(force = true)
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (show != null) { if (loaded) skipShow?.complete(Unit) else finish(); return }
                if (page?.back() == true) return
                when {
                    !topBar.hasFocus() -> topBar.focusActive()
                    section != Section.HOME && loaded -> { goTo(Section.HOME, focus = false); topBar.focusActive() }
                    else -> finish()
                }
            }
        })

        if (Prefs.hasPlaylist) loadPlaylist() else openSetup()
    }

    private fun click(id: Int, f: () -> Unit) = findViewById<View>(id).setOnClickListener { f() }
    private fun toast(t: String) = Toast.makeText(this, t, Toast.LENGTH_LONG).show()

    private fun add(layout: Int): View = LayoutInflater.from(this).inflate(layout, box, false).also { it.visibility = View.GONE; box.addView(it) }

    private fun make(s: Section): Page = when (s) {
        Section.HOME -> HomePage(this, add(R.layout.page_home))
        Section.LIVE -> LivePage(this, add(R.layout.page_live))
        Section.MOVIES -> VodPage(this, add(R.layout.page_vod), Kind.MOVIE)
        Section.SERIES -> VodPage(this, add(R.layout.page_vod), Kind.SERIES)
        Section.FAVS -> GridPage(this, add(R.layout.page_grid), false)
        Section.SEARCH -> GridPage(this, add(R.layout.page_grid), true)
        else -> pages[Section.SETTINGS]!!
    }

    /** Pages whose lists are out of date (new playlist, or something was hidden). */
    private val stale = HashSet<Section>()

    fun goTo(s: Section, focus: Boolean = true) {
        if (s == Section.GUIDE) { page?.stop(); startActivity(Intent(this, GuideActivity::class.java)); return }
        if (section != s) { page?.stop(); page?.view?.show(false) }
        val isNew = s !in pages
        val p = pages.getOrPut(s) { make(s) }
        section = s
        topBar.active = s
        p.view.show(true)
        p.open(stale.remove(s) || isNew)
        if (focus) p.enter()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val s = intent.getStringExtra("section")?.let { n -> Section.values().firstOrNull { it.name == n } } ?: return
        if (s == Section.SETTINGS) { topBar.focusActive(); profileMenu() } else if (loaded) goTo(s)
    }

    override fun saverAllowed() = show == null

    override fun onResume() {
        super.onResume()
        val was = stopped
        stopped = false
        if (fromSaver || !loaded || !was) return
        if (hiddenSeen != Prefs.hiddenChanges) { hiddenSeen = Prefs.hiddenChanges; everythingChanged() } else page?.resume()
    }

    override fun onStop() {
        stopped = true
        page?.stop()
        super.onStop()
    }

    override fun onDestroy() {
        super.onDestroy()
        // Close app really closes it: frees the memory, and the next start is a fresh one
        if (closing) android.os.Process.killProcess(android.os.Process.myPid())
    }

    // ---------------- things the pages ask for ----------------

    fun playLive(list: List<Item>, item: Item) {
        if (item.url == null) return
        Repo.lastOpenedKey = item.key
        val i = list.indexOfFirst { it.key == item.key }
        Repo.queue = if (i >= 0) list else listOf(item)
        startActivity(Intent(this, PlayerActivity::class.java).putExtra("index", i.coerceAtLeast(0)))
    }

    fun openDetail(item: Item) {
        Repo.lastOpenedKey = item.key
        startActivity(Intent(this, DetailActivity::class.java).putExtra("key", item.key))
    }

    /** Carry on where it was left: straight into the movie, or the right episode of a series. */
    fun resumeItem(item: Item) {
        Repo.lastOpenedKey = item.key
        if (item.url != null) {
            Repo.queue = listOf(item)
            startActivity(Intent(this, PlayerActivity::class.java).putExtra("index", 0))
            return
        }
        Toast.makeText(this, "Opening ${item.name}…", Toast.LENGTH_SHORT).show()
        scope.launch {
            val seasons = try { Repo.seriesFull(item).second } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { emptyList() }
            if (stopped) return@launch
            if (seasons.isEmpty()) { openDetail(item); return@launch }
            val (s, e) = Episodes.next(item, seasons)
            Repo.queue = seasons[s].second
            Repo.queueSeriesKey = item.key
            startActivity(Intent(this@MainActivity, PlayerActivity::class.java).putExtra("index", e))
        }
    }

    fun openMulti(item: Item?) {
        startActivity(Intent(this, MultiActivity::class.java).apply { if (item != null) putExtra("add", item.key) })
    }

    fun toggleFav(item: Item): Boolean {
        val on = Prefs.toggleFav(item.key)
        Toast.makeText(this, if (on) "★ Added to Favorites" else "Removed from Favorites", Toast.LENGTH_SHORT).show()
        return on
    }

    /** Hold OK on a channel. [done] gets true when the channel was hidden. */
    fun channelMenu(item: Item, done: (Boolean) -> Unit) {
        channelDialog(item, fav = { done(false) }, multi = { page?.stop(); openMulti(item) }, hid = { othersStale(); done(true) })
    }

    fun hideCategory(kind: Kind, name: String) {
        Prefs.setHidden(kind, Prefs.hidden(kind) + name)
        toast("Hid \"$name\". Undo in Settings → Choose categories.")
        othersStale()
    }

    private fun othersStale() { hiddenSeen = Prefs.hiddenChanges; stale.addAll(pages.keys.filter { it != section }) }

    private fun everythingChanged() {
        stale.addAll(pages.keys)
        val s = section ?: return
        val had = page?.view?.hasFocus() == true
        goTo(s, focus = had && s != Section.SETTINGS)
    }

    fun pickOne(title: String, names: List<String>, pick: (Int) -> Unit) {
        AlertDialog.Builder(this).setTitle(title).setItems(names.toTypedArray()) { _, i -> pick(i) }.show()
    }

    private fun openCategories() = startActivity(Intent(this, CategoriesActivity::class.java))

    private fun closeApp() { closing = true; finishAndRemoveTask() }

    private fun profileMenu() {
        val update = if (latestRelease != null) "Settings  (app update ready)" else "Settings"
        val switch = if (Prefs.playlists().size > 1) listOf("Switch playlist") else emptyList()
        val rows = listOf(update) + switch + (if (loaded) listOf("Choose categories", "Multi-screen") else emptyList()) + "Close app"
        AlertDialog.Builder(this).setTitle(R.string.app_name).setItems(rows.toTypedArray()) { _, i ->
            when (rows[i]) {
                "Choose categories" -> openCategories()
                "Multi-screen" -> { page?.stop(); openMulti(null) }
                "Switch playlist" -> playlistMenu()
                "Close app" -> closeApp()
                else -> goTo(Section.SETTINGS)
            }
        }.show()
    }

    // ---------------- remote ----------------

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        // the loading screen covers everything: any button skips it once the app is ready
        if (show != null && event.keyCode in SHOW_KEYS) {
            if (loaded && event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) skipShow?.complete(Unit)
            return true
        }
        val f = focusedView()
        if (event.action == KeyEvent.ACTION_DOWN && f != null) {
            val dir = DIRS[event.keyCode]
            if (dir != null) {
                onUserInteraction()
                // typing: left and right move inside the text
                if (f is android.widget.EditText && (dir == View.FOCUS_LEFT || dir == View.FOCUS_RIGHT)) return super.dispatchKeyEvent(event)
                if (page?.view?.contains(f) == true && page!!.key(event.keyCode, f)) return true
                if (topBar.handleKey(event, f) { page?.enter() }) return true
                if (stayInList(f, dir)) return true
            }
        }
        return super.dispatchKeyEvent(event)
    }

    private fun openSetup(edit: Boolean = false) =
        setupLauncher.launch(Intent(this, SetupActivity::class.java).putExtra(SetupActivity.EXTRA_EDIT, edit))

    // ---------------- playlists ----------------

    private fun playlistMenu() {
        val list = Prefs.playlists()
        val now = Prefs.playlistId
        val rows = list.map { if (it.id == now) "✓  ${it.label}   (on now)" else "     ${it.label}" } +
            "＋  Add a playlist" + "Rename or change this one" + (if (list.size > 1) listOf("Remove a playlist") else emptyList())
        AlertDialog.Builder(this).setTitle("My playlists").setItems(rows.toTypedArray()) { _, i ->
            when (i - list.size) {
                0 -> openSetup()
                1 -> openSetup(edit = true)
                2 -> removeMenu()
                else -> if (list[i].id != now) switchTo(list[i])
            }
        }.show()
    }

    private fun switchTo(p: Prefs.Playlist) {
        Prefs.usePlaylist(p.id)
        toast("Switching to ${p.label}")
        playlistChanged()
    }

    private fun removeMenu() {
        val list = Prefs.playlists()
        AlertDialog.Builder(this).setTitle("Remove which playlist?").setItems(list.map { it.label }.toTypedArray()) { _, i ->
            val p = list[i]
            AlertDialog.Builder(this).setTitle("Remove ${p.label}?")
                .setMessage("Its favorites, hidden categories and watch spots on this TV go with it. Your other playlists stay.")
                .setPositiveButton("Remove") { _, _ ->
                    if (p.id == Prefs.playlistId) switchTo(list.first { it.id != p.id })
                    Prefs.removePlaylist(p.id)
                    Repo.removeCache(filesDir, p.id)
                    updateSettings()
                }
                .setNegativeButton("Keep it", null).show()
        }.show()
    }

    /** After adding, switching or changing a playlist. */
    private fun playlistChanged() {
        if (Repo.isLoaded && loaded) { updateSettings(); return }   // only the name changed
        dropPages()
        loadPlaylist()
    }

    /** Pages remember rows of the playlist they were made for, so another playlist gets new ones. */
    private fun dropPages() {
        page?.stop()
        for (s in pages.keys.filter { it != Section.SETTINGS }) pages.remove(s)?.let { box.removeView(it.view) }
        section = Section.SETTINGS
        hiddenSeen = Prefs.hiddenChanges
        pages[Section.SETTINGS]?.view?.show(true)
    }

    // ---------------- loading ----------------

    private fun showLoaded() {
        loaded = true
        loadFailed = false
        stale.addAll(pages.keys)
        goTo(Section.HOME)
        checkForUpdate()
    }

    private fun startShow(message: String) {
        show?.finish(fade = false)
        skipShow = CompletableDeferred()
        show = LoadingShow(this).also { v ->
            v.setMessage(message)
            v.setOnClickListener { if (loaded) skipShow?.complete(Unit) }
            findViewById<ViewGroup>(android.R.id.content).addView(v)
            v.start(lifecycleScope) {
                withContext(Dispatchers.IO) { LoadingPicks.read(filesDir).ifEmpty { LoadingPicks.choose() } }
            }
        }
    }

    private fun endShow() {
        show?.finish()
        show = null
        skipShow = null
    }

    /** Opens from the saved copy when there is one; downloads only when needed. */
    private fun loadPlaylist(force: Boolean = false) {
        if (!force && Repo.isLoaded) { showLoaded(); return }
        val old = loadJob
        loaded = false
        startShow("Loading…")
        loadJob = lifecycleScope.launch {
            // a load that is still running may be for another playlist
            old?.cancel(); Repo.stopLoading(); old?.join()
            if (!Repo.isLoaded) Repo.clear()
            val began = android.os.SystemClock.elapsedRealtime()
            if (!force && Repo.loadCache(filesDir)) {
                showLoaded()
                // the saved copy opens in a moment, so give the posters time to be seen
                if (Repo.movies.isNotEmpty() || Repo.series.isNotEmpty()) {
                    show?.setMessage("Press OK to start")
                    withTimeoutOrNull(SHOW_MS - (android.os.SystemClock.elapsedRealtime() - began)) { skipShow?.await() }
                }
                endShow()
                LoadingPicks.refresh(applicationContext)
                val ageMs = System.currentTimeMillis() - Repo.loadedAt
                if (ageMs > 12L * 3600 * 1000) {
                    // refresh quietly in the background
                    try { Repo.load(); Repo.saveCache(filesDir); stale.addAll(pages.keys) }
                    catch (e: CancellationException) { throw e } catch (e: Exception) { }
                }
                return@launch
            }
            show?.setMessage("Loading your playlist…\nThis only happens the first time, or when you change or reload it.")
            Repo.onProgress = { t -> runOnUiThread { show?.setMessage("Loading your playlist…\n$t") } }
            try {
                try { Repo.load() } finally { Repo.onProgress = null }
                show?.setMessage("Almost ready…")
                Repo.saveCache(filesDir)
                showLoaded()
                endShow()
                if (Repo.missing.isNotEmpty()) toast("Couldn't load the ${Repo.missing.joinToString(" and ")} this time. Everything else is ready. Try Settings → Reload playlist later.")
                LoadingPicks.refresh(applicationContext)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                endShow()
                loadFailed = true
                loadError = Repo.safeMessage(e)
                goTo(Section.SETTINGS)
            }
        }
    }

    // ---------------- settings ----------------

    /** Only a piece of the server and username: enough to know which playlist is on. */
    private fun playlistInfo(): String {
        val p = Prefs.playlist()
        val n = Prefs.playlists().size
        return "Playlist: ${p.label}" + (if (n > 1) "   ($n saved)" else "") +
            (if (p.name.isNotBlank()) "\n" + listOf(p.piece, p.userPiece).filter { it.isNotEmpty() }.joinToString("  ·  ") else "")
    }

    fun updateSettings() {
        val counts = "${num(Repo.live.size)} channels  ·  ${num(Repo.movies.size)} movies  ·  ${num(Repo.series.size)} series"
        findViewById<TextView>(R.id.setInfo).text =
            (if (loadFailed) "Couldn't load your playlist.\n$loadError\n\n" else "") + playlistInfo() +
            (if (loadFailed) "" else "\n\n$counts") + "\n\nVersion ${packageManager.getPackageInfo(packageName, 0).versionName}"
        findViewById<Button>(R.id.btnReload).text = if (loadFailed) "Try again" else "Reload playlist"
        findViewById<Button>(R.id.btnFormat).apply {
            show(Repo.isXtream)
            text = "Live stream format: ${Prefs.liveFormat.uppercase()}  (switch if channels won't play)"
        }
    }

    private fun checkForUpdate() {
        lifecycleScope.launch {
            val rel = Updater.latest() ?: return@launch
            if (rel.build > Updater.currentBuild(this@MainActivity)) {
                latestRelease = rel
                btnUpdate.text = "Update app  (new version ready)"
                toast("An update for The Watcher is ready.  Go to Settings → Update app.")
            }
        }
    }

    private fun updateApp() {
        lifecycleScope.launch {
            val current = Updater.currentBuild(this@MainActivity)
            // stays enabled so the highlight isn't lost; a second press just checks again
            btnUpdate.text = "Checking for updates…"
            val rel = Updater.latest()
            if (rel == null) {
                btnUpdate.text = "Check for app updates"
                toast("Couldn't check for updates. Check the internet connection.")
                return@launch
            }
            if (rel.build <= current) {
                btnUpdate.text = "Check for app updates"
                toast("You already have the newest version.")
                return@launch
            }
            latestRelease = rel
            btnUpdate.isClickable = false
            try {
                val have = downloaded
                val file = if (have != null && have.first == rel.build && have.second.exists()) have.second
                    else Updater.download(this@MainActivity, rel.apkUrl) { pct -> btnUpdate.text = "Downloading update…  $pct%" }
                downloaded = rel.build to file
                btnUpdate.text = "Install update"
                if (!Updater.install(this@MainActivity, file)) {
                    toast("One-time step: allow The Watcher to install apps, then come back and click Install update.\n" +
                        "Fire TV: Settings → My Fire TV → Developer Options → Install Unknown Apps → The Watcher → On")
                }
            } catch (e: Exception) {
                btnUpdate.text = "Update app  (try again)"
                toast("Update download failed: ${e.message}")
            } finally { btnUpdate.isClickable = true }
        }
    }

    companion object {
        /** How long the loading screen stays up when the app was ready sooner. */
        private const val SHOW_MS = 9000L
        private val SHOW_KEYS = DIRS.keys + setOf(
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER,
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_SPACE, KeyEvent.KEYCODE_BUTTON_A
        )
    }
}
