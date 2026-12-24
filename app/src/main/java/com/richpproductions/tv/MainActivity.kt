package com.richpproductions.tv

import android.content.Intent
import android.os.Bundle
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.doOnNextLayout
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.text.NumberFormat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class MainActivity : BrowseActivity() {

    enum class Section { LIVE, MOVIES, SERIES, FAVS, SEARCH, SETTINGS }

    private var section: Section? = null
    private lateinit var navs: Map<Section, TextView>
    private lateinit var cats: RecyclerView
    private lateinit var grid: RecyclerView
    private lateinit var header: TextView
    private lateinit var epg: TextView
    private lateinit var search: EditText
    private lateinit var contentBox: View
    private lateinit var settingsBox: ScrollView
    private lateinit var setInfo: TextView
    private lateinit var btnFormat: Button

    private lateinit var catAdapter: CatAdapter
    private lateinit var rowAdapter: ItemAdapter
    private lateinit var posterAdapter: ItemAdapter

    private var sourceList: List<Item> = emptyList()
    private var favLists: List<List<Item>> = emptyList()
    private var shown: List<Item> = emptyList()
    private var catJob: Job? = null
    private var epgJob: Job? = null
    private var searchJob: Job? = null
    private var loaded = false
    private var closing = false
    /** A list under the highlight is being replaced; the menu must not react to the highlight passing through. */
    private var rebuilding = false
    private var show: LoadingShow? = null
    private var skipShow: CompletableDeferred<Unit>? = null
    private var refreshOnResume = false
    private var expanded = false
    private lateinit var navPanel: View
    private var latestRelease: Updater.Release? = null
    private var downloaded: Pair<Int, java.io.File>? = null
    private lateinit var btnUpdate: Button

    private val time = SimpleDateFormat("h:mm a", Locale.US)

    private val setupLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if (Prefs.hasPlaylist) loadPlaylist() else if (!loaded) finish()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Prefs.init(this)
        setContentView(R.layout.activity_main)

        navs = mapOf(
            Section.LIVE to findViewById(R.id.navLive),
            Section.MOVIES to findViewById(R.id.navMovies),
            Section.SERIES to findViewById(R.id.navSeries),
            Section.FAVS to findViewById(R.id.navFavs),
            Section.SEARCH to findViewById(R.id.navSearch),
            Section.SETTINGS to findViewById(R.id.navSettings)
        )
        cats = findViewById(R.id.cats)
        grid = findViewById(R.id.grid)
        header = findViewById(R.id.header)
        epg = findViewById(R.id.epg)
        search = findViewById(R.id.search)
        contentBox = findViewById(R.id.contentBox)
        settingsBox = findViewById(R.id.settingsBox)
        setInfo = findViewById(R.id.setInfo)
        btnFormat = findViewById(R.id.btnFormat)
        navPanel = findViewById(R.id.nav)
        // moving into the grid hides the menus so more posters fit
        grid.viewTreeObserver.addOnGlobalFocusChangeListener { _, now ->
            if (now != null && !expanded && isInGrid(now)) setExpanded(true)
        }
        btnUpdate = findViewById(R.id.btnUpdate)
        btnUpdate.setOnClickListener { updateApp() }

        findViewById<TextView>(R.id.navGuide).setOnClickListener {
            if (loaded) startActivity(Intent(this, GuideActivity::class.java))
        }

        findViewById<TextView>(R.id.navMulti).setOnClickListener {
            if (loaded) startActivity(Intent(this, MultiActivity::class.java))
        }

        for ((s, v) in navs) {
            // Posted: focus can land here in the middle of a list redraw, and changing lists then crashes.
            v.setOnFocusChangeListener { _, f ->
                if (f && loaded && !rebuilding) v.post { if (v.isFocused && loaded && !rebuilding) selectSection(s) }
            }
            v.setOnClickListener {
                if (!loaded && s != Section.SETTINGS) return@setOnClickListener
                selectSection(s)
                moveRightFromNav()
            }
        }

        catAdapter = CatAdapter(
            onFocus = { i ->
                catJob?.cancel()
                catJob = lifecycleScope.launch {
                    delay(250)
                    catAdapter.select(i)
                    showCategory(i)
                }
            },
            onClick = { i ->
                catJob?.cancel()
                catAdapter.select(i)
                showCategory(i)
                focusGrid()
            },
            onLong = { i -> hideCategory(i) }
        )
        cats.layoutManager = LinearLayoutManager(this)
        cats.itemAnimator = null
        cats.adapter = catAdapter

        rowAdapter = ItemAdapter(true, ::onItemClick, ::onItemLong, ::onItemFocus)
        posterAdapter = ItemAdapter(false, ::onItemClick, ::onItemLong, ::onItemFocus)
        grid.itemAnimator = null

        search.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun afterTextChanged(s: Editable?) {
                searchJob?.cancel()
                searchJob = lifecycleScope.launch {
                    delay(350)
                    doSearch(s?.toString()?.trim() ?: "")
                }
            }
        })

        findViewById<Button>(R.id.btnPlaylist).setOnClickListener { openSetup() }
        findViewById<Button>(R.id.btnCats).setOnClickListener {
            refreshOnResume = true
            startActivity(Intent(this, CategoriesActivity::class.java))
        }
        findViewById<Button>(R.id.btnReload).setOnClickListener { loadPlaylist(force = true) }
        findViewById<Button>(R.id.btnCopyTo).setOnClickListener { Transfer.showSend(this) }
        findViewById<Button>(R.id.btnCopyFrom).setOnClickListener { Transfer.showReceive(this) { loadPlaylist(force = true) } }
        findViewById<Button>(R.id.btnClose).setOnClickListener { closing = true; finishAndRemoveTask() }
        btnFormat.setOnClickListener {
            Prefs.liveFormat = if (Prefs.liveFormat == "ts") "m3u8" else "ts"
            Toast.makeText(this, "Live format set to ${Prefs.liveFormat.uppercase()}. Reloading…", Toast.LENGTH_SHORT).show()
            loadPlaylist(force = true)
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (show != null) { if (loaded) skipShow?.complete(Unit) else finish(); return }
                if (expanded) { setExpanded(false); return }
                when {
                    grid.hasFocus() && cats.visibility == View.VISIBLE -> focusCats()
                    grid.hasFocus() || search.hasFocus() || cats.hasFocus() || settingsBox.hasFocus() ->
                        navs[section ?: Section.LIVE]?.requestFocus()
                    else -> finish()
                }
            }
        })

        if (Prefs.hasPlaylist) loadPlaylist() else openSetup()
    }

    override fun saverAllowed() = show == null

    override fun onResume() {
        super.onResume()
        if (fromSaver) return   // leave the highlight where it was
        // refresh favourite stars after returning from the player
        if (loaded && (section == Section.FAVS || refreshOnResume)) {
            refreshOnResume = false
            section?.let { selectSection(it, true) }
            restoreFocus()
        } else if (loaded) {
            // refresh stars in place (keeps the highlight) and go back to what was watched
            grid.adapter?.let { it.notifyItemRangeChanged(0, it.itemCount) }
            restoreFocus()
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        // Close app really closes it: frees the memory, and the next start is a fresh one
        if (closing) android.os.Process.killProcess(android.os.Process.myPid())
    }

    private fun openSetup() = setupLauncher.launch(Intent(this, SetupActivity::class.java))

    private fun showLoaded() {
        loaded = true
        selectSection(Section.LIVE, true)
        navs[Section.LIVE]?.requestFocus()
        checkForUpdate()
    }

    private fun checkForUpdate() {
        lifecycleScope.launch {
            val rel = Updater.latest() ?: return@launch
            if (rel.build > Updater.currentBuild(this@MainActivity)) {
                latestRelease = rel
                btnUpdate.text = "⬇  Update app  (new version ready)"
                Toast.makeText(this@MainActivity, "An update for The Watcher is ready.  Go to Settings → Update app.", Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun updateApp() {
        lifecycleScope.launch {
            val current = Updater.currentBuild(this@MainActivity)
            btnUpdate.isEnabled = false
            btnUpdate.text = "Checking for updates…"
            val rel = Updater.latest().also { latestRelease = it }
            if (rel == null) {
                btnUpdate.isEnabled = true
                btnUpdate.text = "Check for app updates"
                Toast.makeText(this@MainActivity, "Couldn't check for updates. Check the internet connection.", Toast.LENGTH_LONG).show()
                return@launch
            }
            if (rel.build <= current) {
                btnUpdate.isEnabled = true
                btnUpdate.text = "Check for app updates"
                Toast.makeText(this@MainActivity, "You already have the newest version.", Toast.LENGTH_LONG).show()
                return@launch
            }
            try {
                val have = downloaded
                val file = if (have != null && have.first == rel.build && have.second.exists()) have.second
                    else Updater.download(this@MainActivity, rel.apkUrl) { pct -> btnUpdate.text = "Downloading update…  $pct%" }
                downloaded = rel.build to file
                btnUpdate.isEnabled = true
                btnUpdate.text = "⬇  Install update"
                if (!Updater.install(this@MainActivity, file)) {
                    Toast.makeText(this@MainActivity,
                        "One-time step: allow The Watcher to install apps, then come back and click Install update.\n" +
                        "Fire TV: Settings → My Fire TV → Developer Options → Install Unknown Apps → The Watcher → On",
                        Toast.LENGTH_LONG).show()
                }
            } catch (e: Exception) {
                btnUpdate.isEnabled = true
                btnUpdate.text = "⬇  Update app  (try again)"
                Toast.makeText(this@MainActivity, "Update download failed: ${e.message}", Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun startShow(message: String) {
        show?.finish(fade = false)
        skipShow = CompletableDeferred()
        show = LoadingShow(this).also { v ->
            v.setMessage(message)
            v.setOnClickListener { if (loaded) skipShow?.complete(Unit) }
            findViewById<android.view.ViewGroup>(android.R.id.content).addView(v)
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
        lifecycleScope.launch {
            if (!force && Repo.isLoaded) { showLoaded(); return@launch }
            loaded = false
            startShow("Loading…")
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
                    try { Repo.load(); Repo.saveCache(filesDir) } catch (e: Exception) { }
                }
                return@launch
            }
            show?.setMessage("Loading your playlist…\nThis only happens the first time, or when you change or reload it.")
            try {
                Repo.load()
                Repo.saveCache(filesDir)
                showLoaded()
                endShow()
                LoadingPicks.refresh(applicationContext)
            } catch (e: Exception) {
                endShow()
                selectSection(Section.SETTINGS, true)
                setInfo.text = "Couldn't load your playlist.\n\n${e.message ?: e.javaClass.simpleName}\n\n" + playlistInfo()
                findViewById<Button>(R.id.btnPlaylist).requestFocus()
                loaded = false
            }
        }
    }

    private fun selectSection(s: Section, force: Boolean = false) {
        if (s == section && !force) return
        section = s
        if (s == Section.SEARCH || s == Section.SETTINGS) rebuilding = false   // no category list here to wait for
        if (expanded) { expanded = false; navPanel.visibility = View.VISIBLE }
        for ((k, v) in navs) v.isSelected = k == s
        epg.visibility = View.GONE
        settingsBox.visibility = if (s == Section.SETTINGS) View.VISIBLE else View.GONE
        contentBox.visibility = if (s == Section.SETTINGS) View.INVISIBLE else View.VISIBLE
        search.visibility = if (s == Section.SEARCH) View.VISIBLE else View.GONE
        cats.visibility = if (s == Section.SEARCH || s == Section.SETTINGS) View.GONE else View.VISIBLE
        when (s) {
            Section.LIVE -> setCats(Repo.visible(Repo.live))
            Section.MOVIES -> setCats(Repo.visible(Repo.movies))
            Section.SERIES -> setCats(Repo.visible(Repo.series))
            Section.FAVS -> setFavCats()
            Section.SEARCH -> doSearch(search.text.toString().trim())
            Section.SETTINGS -> updateSettings()
        }
    }

    /** Replace the category list. If the highlight was in it, put it back on [sel] once the new rows exist. */
    private fun setCatList(list: List<Pair<String, Int>>, sel: Int) {
        val hadFocus = cats.hasFocus()
        if (hadFocus) rebuilding = true
        catAdapter.set(list, sel)
        if (!hadFocus) return
        cats.scrollToPosition(sel)
        cats.doOnNextLayout {
            cats.post {
                val row = cats.layoutManager?.findViewByPosition(sel)
                if (row != null) row.requestFocus() else section?.let { navs[it]?.requestFocus() }
                rebuilding = false
            }
        }
    }

    private fun setCats(list: List<Item>, select: Int = 0) {
        sourceList = list
        val groups = listOf("All" to list.size) + Repo.groups(list)
        val sel = select.coerceIn(0, groups.size - 1)
        setCatList(if (list.isEmpty()) emptyList() else groups, sel)
        showCategory(sel)
    }

    private fun setFavCats() {
        val favs = Prefs.favorites()
        val recent = Prefs.recent().mapNotNull { Repo.byKey(it) }
        val names = listOf("Recently watched", "Favorite channels", "Favorite movies", "Favorite series")
        favLists = listOf(
            recent,
            Repo.live.filter { it.key in favs },
            Repo.movies.filter { it.key in favs },
            Repo.series.filter { it.key in favs }
        )
        setCatList(names.zip(favLists.map { it.size }), 0)
        showCategory(0)
    }

    private fun showCategory(i: Int) {
        if (section == Section.FAVS) {
            val name = catAdapter.cats.getOrNull(i)?.first ?: return
            showItems(name, favLists.getOrElse(i) { emptyList() })
            return
        }
        if (sourceList.isEmpty()) {
            showItems(if (section == Section.LIVE) "No live channels" else "Nothing here", emptyList())
            return
        }
        val name = catAdapter.cats.getOrNull(i)?.first ?: return
        showItems(name, if (i == 0) sourceList else sourceList.filter { it.group == name })
    }

    private fun showItems(title: String, items: List<Item>) {
        shown = items
        header.text = if (items.isEmpty()) "$title  ·  empty" else "$title  ·  ${NumberFormat.getInstance().format(items.size)}"
        epg.visibility = View.GONE
        val rows = items.isEmpty() || items.count { it.kind == Kind.LIVE } * 2 >= items.size
        val adapter = if (rows) rowAdapter else posterAdapter
        val span = spanFor(rows)
        val lm = grid.layoutManager
        if (grid.adapter !== adapter || lm !is GridLayoutManager || lm.spanCount != span) {
            grid.layoutManager = GridLayoutManager(this, span)
            grid.adapter = adapter
        }
        adapter.items = items
        grid.scrollToPosition(0)
    }

    private fun doSearch(q: String) {
        if (section != Section.SEARCH) return
        if (q.length < 2) { showItems("Type at least 2 letters", emptyList()); return }
        searchJob?.cancel()
        searchJob = lifecycleScope.launch {
            val results = withContext(Dispatchers.Default) {
                (Repo.live.asSequence() + Repo.movies.asSequence() + Repo.series.asSequence())
                    .filter { it.name.contains(q, ignoreCase = true) && !Prefs.isHidden(it) }
                    .take(500).toList()
            }
            showItems("Results for \"$q\"", results)
        }
    }

    private fun spanFor(rows: Boolean) = if (rows) (if (expanded) 3 else 2) else (if (expanded) 6 else 4)

    private fun isInGrid(v: View): Boolean {
        var p: Any? = v
        while (p is View) { if (p === grid) return true; p = p.parent }
        return false
    }

    /** Full-screen grid (menus hidden) or normal layout. */
    private fun setExpanded(on: Boolean) {
        if (expanded == on) return
        expanded = on
        navPanel.visibility = if (on) View.GONE else View.VISIBLE
        val showCats = !on && section != Section.SEARCH && section != Section.SETTINGS
        cats.visibility = if (showCats) View.VISIBLE else View.GONE
        val lm = grid.layoutManager as? GridLayoutManager
        if (lm != null) {
            val focused = grid.focusedChild?.let { grid.getChildAdapterPosition(it) } ?: RecyclerView.NO_POSITION
            lm.spanCount = spanFor(grid.adapter === rowAdapter)
            if (focused != RecyclerView.NO_POSITION) grid.post { lm.scrollToPosition(focused) }
        }
        if (!on) {
            if (section == Section.SEARCH) search.requestFocus() else focusCats()
        }
    }

    override fun dispatchKeyEvent(event: android.view.KeyEvent): Boolean {
        // the loading screen covers everything: any button skips it once the app is ready
        if (show != null && event.keyCode in SHOW_KEYS) {
            if (loaded && event.action == android.view.KeyEvent.ACTION_DOWN && event.repeatCount == 0) skipShow?.complete(Unit)
            return true
        }
        // Left on the first column brings the menus back
        if (expanded && event.action == android.view.KeyEvent.ACTION_DOWN &&
            event.keyCode == android.view.KeyEvent.KEYCODE_DPAD_LEFT) {
            val child = grid.focusedChild
            val lm = grid.layoutManager as? GridLayoutManager
            if (child != null && lm != null) {
                val pos = grid.getChildAdapterPosition(child)
                if (pos != RecyclerView.NO_POSITION && pos % lm.spanCount == 0) { setExpanded(false); return true }
            }
        }
        return super.dispatchKeyEvent(event)
    }

    /** Put the highlight back on the last channel / movie opened. */
    private fun restoreFocus() {
        val key = Repo.lastOpenedKey ?: return
        val pos = shown.indexOfFirst { it.key == key }
        if (pos < 0) return
        grid.scrollToPosition(pos)
        grid.post {
            val v = grid.layoutManager?.findViewByPosition(pos)
            if (v != null) v.requestFocus()
            else grid.post { grid.layoutManager?.findViewByPosition(pos)?.requestFocus() }
        }
    }

    private fun onItemClick(pos: Int) {
        val item = shown.getOrNull(pos) ?: return
        Repo.lastOpenedKey = item.key
        if (item.kind != Kind.LIVE && Repo.byKey(item.key) != null) {
            startActivity(Intent(this, DetailActivity::class.java).putExtra("key", item.key))
            return
        }
        if (item.url == null) return
        val queue = if (item.kind == Kind.LIVE) shown.filter { it.kind == Kind.LIVE }
                    else shown.filter { it.kind != Kind.LIVE && it.url != null }
        Repo.queue = queue
        startActivity(Intent(this, PlayerActivity::class.java).putExtra("index", queue.indexOf(item).coerceAtLeast(0)))
    }

    private fun onItemLong(pos: Int) {
        val item = shown.getOrNull(pos) ?: return
        if (item.kind != Kind.LIVE || section == Section.FAVS) { toggleFavAt(pos, item); return }
        val favLabel = if (Prefs.isFav(item.key)) "Remove from Favorites" else "★ Add to Favorites"
        androidx.appcompat.app.AlertDialog.Builder(this)
            .setTitle(item.name)
            .setItems(arrayOf(favLabel, "Watch in multi-screen", "Hide this channel")) { _, which ->
                if (which == 0) toggleFavAt(pos, item)
                else if (which == 1) startActivity(Intent(this, MultiActivity::class.java).putExtra("add", item.key))
                else {
                    Prefs.hideChannel(item.key)
                    Toast.makeText(this, "Hid \"${item.name}\". Undo in Settings → Choose categories.", Toast.LENGTH_LONG).show()
                    sourceList = sourceList.filter { it.key != item.key }
                    shown = shown.filterIndexed { i, _ -> i != pos }
                    (grid.adapter as? ItemAdapter)?.let { a -> a.items = shown }
                    header.text = header.text.toString().substringBeforeLast("·").trimEnd() + "  ·  ${NumberFormat.getInstance().format(shown.size)}"
                    val next = pos.coerceAtMost(shown.size - 1)
                    if (next >= 0) grid.post { grid.scrollToPosition(next); grid.post { grid.layoutManager?.findViewByPosition(next)?.requestFocus() } }
                }
            }
            .show()
    }

    private fun toggleFavAt(pos: Int, item: Item) {
        val added = Prefs.toggleFav(item.key)
        Toast.makeText(this, if (added) "★ Added to Favorites" else "Removed from Favorites", Toast.LENGTH_SHORT).show()
        grid.adapter?.notifyItemChanged(pos)
    }

    private fun onItemFocus(pos: Int) {
        val item = shown.getOrNull(pos) ?: return
        epgJob?.cancel()
        if (item.kind != Kind.LIVE || !Repo.hasGuide) { epg.visibility = View.GONE; return }
        epgJob = lifecycleScope.launch {
            delay(450)
            val list = Repo.epg(item).take(2)
            if (list.isEmpty()) { epg.visibility = View.GONE; return@launch }
            epg.text = list.mapIndexed { i, e ->
                val label = if (i == 0) "NOW" else "NEXT"
                val t = if (e.start > 0) "${time.format(Date(e.start * 1000))} – ${time.format(Date(e.end * 1000))}" else ""
                "$label   $t   ${e.title}"
            }.joinToString("\n")
            epg.visibility = View.VISIBLE
        }
    }

    private fun hideCategory(i: Int) {
        val kind = when (section) {
            Section.LIVE -> Kind.LIVE; Section.MOVIES -> Kind.MOVIE; Section.SERIES -> Kind.SERIES
            else -> return
        }
        if (i == 0) {
            Toast.makeText(this, "To hide many at once, go to Settings → Choose categories", Toast.LENGTH_LONG).show()
            return
        }
        val name = catAdapter.cats.getOrNull(i)?.first ?: return
        Prefs.toggleHidden(kind, name)
        Toast.makeText(this, "Hid \"$name\". Undo in Settings → Choose categories.", Toast.LENGTH_LONG).show()
        catJob?.cancel()
        // stay in the same spot: the next category moves up into it
        setCats(Repo.visible(when (kind) { Kind.LIVE -> Repo.live; Kind.MOVIE -> Repo.movies; Kind.SERIES -> Repo.series }), i)
    }

    private fun playlistInfo(): String {
        return if (Prefs.mode == "xtream") "Playlist: Xtream login\nServer: ${Prefs.server}\nUser: ${Prefs.user}"
        else "Playlist: M3U link\n${Prefs.m3uUrl}"
    }

    private fun updateSettings() {
        val nf = NumberFormat.getInstance()
        setInfo.text = playlistInfo() +
            "\n\n${nf.format(Repo.live.size)} channels  ·  ${nf.format(Repo.movies.size)} movies  ·  ${nf.format(Repo.series.size)} series" +
            "\n\nVersion ${packageManager.getPackageInfo(packageName, 0).versionName}"
        btnFormat.visibility = if (Repo.isXtream) View.VISIBLE else View.GONE
        btnFormat.text = "Live stream format: ${Prefs.liveFormat.uppercase()}  (switch if channels won't play)"
    }

    private fun moveRightFromNav() {
        when (section) {
            Section.SEARCH -> search.requestFocus()
            Section.SETTINGS -> findViewById<Button>(R.id.btnPlaylist).requestFocus()
            else -> focusCats()
        }
    }

    private fun focusCats() {
        // rows about to be replaced can't hold the highlight: wait for the new ones
        if (cats.hasPendingAdapterUpdates()) {
            rebuilding = true
            cats.doOnNextLayout { cats.post { rebuilding = false; focusCats() } }
            return
        }
        val lm = cats.layoutManager as LinearLayoutManager
        val v = lm.findViewByPosition(catAdapter.selected)
        if (v != null) v.requestFocus() else {
            cats.scrollToPosition(catAdapter.selected)
            cats.post { lm.findViewByPosition(catAdapter.selected)?.requestFocus() ?: cats.requestFocus() }
        }
    }

    private fun focusGrid() {
        grid.post { grid.layoutManager?.findViewByPosition(0)?.requestFocus() ?: grid.requestFocus() }
    }

    companion object {
        /** How long the loading screen stays up when the app was ready sooner. */
        private const val SHOW_MS = 9000L
        private val SHOW_KEYS = setOf(
            android.view.KeyEvent.KEYCODE_DPAD_CENTER, android.view.KeyEvent.KEYCODE_ENTER, android.view.KeyEvent.KEYCODE_NUMPAD_ENTER,
            android.view.KeyEvent.KEYCODE_DPAD_UP, android.view.KeyEvent.KEYCODE_DPAD_DOWN,
            android.view.KeyEvent.KEYCODE_DPAD_LEFT, android.view.KeyEvent.KEYCODE_DPAD_RIGHT,
            android.view.KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, android.view.KeyEvent.KEYCODE_MENU,
            android.view.KeyEvent.KEYCODE_SPACE, android.view.KeyEvent.KEYCODE_BUTTON_A
        )
    }
}
