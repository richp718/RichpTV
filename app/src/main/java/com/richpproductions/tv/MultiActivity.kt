package com.richpproductions.tv

import android.app.Dialog
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.view.WindowManager
import android.widget.EditText
import android.widget.TextView
import android.widget.Toast
import androidx.annotation.OptIn
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.PlayerView
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Two or four live channels at once. The highlighted one has the sound. */
@OptIn(UnstableApi::class)
class MultiActivity : AppCompatActivity() {

    private val handler = Handler(Looper.getMainLooper())
    private lateinit var tiles: List<Tile>
    private var count = 2
    private var active = 0
    private var running = false
    private var limit = 0

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Prefs.init(this)
        if (!Repo.isLoaded) { finish(); return }
        setContentView(R.layout.activity_multi)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).hide(WindowInsetsCompat.Type.systemBars())

        tiles = listOf(R.id.tile1, R.id.tile2, R.id.tile3, R.id.tile4).mapIndexed { i, id -> Tile(i, findViewById(id)) }
        count = Prefs.multiCount
        val saved = Prefs.multiKeys
        tiles.forEachIndexed { i, t ->
            t.item = saved.getOrNull(i)?.let { Repo.byKey(it) }?.takeIf { it.kind == Kind.LIVE && !Prefs.isHidden(it) }
        }
        intent.getStringExtra("add")?.let { Repo.byKey(it) }?.let { add(it) }
        applyCount()
        tiles[active].box.requestFocus()

        lifecycleScope.launch {
            limit = Repo.maxConnections()
            warnLimit()
        }
    }

    /** Put a channel in the first empty screen (opening four screens if both are taken). */
    private fun add(item: Item) {
        tiles.take(count).firstOrNull { it.item?.key == item.key }?.let { active = it.pos; return }
        var spot = tiles.take(count).firstOrNull { it.item == null }
        if (spot == null && count == 2) {
            count = 4
            spot = tiles.firstOrNull { it.item == null }
        }
        val t = spot ?: tiles[count - 1]
        t.item = item
        active = t.pos
        save()
    }

    private fun save() {
        Prefs.multiKeys = tiles.map { it.item?.key ?: "" }
        Prefs.multiCount = count
    }

    private fun applyCount() {
        findViewById<View>(R.id.row2).visibility = if (count == 4) View.VISIBLE else View.GONE
        if (active >= count) active = 0
        tiles.forEach { it.showIdle() }
    }

    private fun warnLimit() {
        val used = tiles.take(count).count { it.item != null }
        if (limit in 1 until used) Toast.makeText(this,
            "Your TV service allows $limit ${if (limit == 1) "stream" else "streams"} at a time on this login, so some screens may not play.",
            Toast.LENGTH_LONG).show()
    }

    override fun onStart() {
        super.onStart()
        if (!::tiles.isInitialized) return
        running = true
        // one after the other: opening them all at once is hard on a streaming stick
        tiles.take(count).filter { it.item != null }.forEachIndexed { n, t -> handler.postDelayed({ t.start() }, n * 500L) }
    }

    override fun onStop() {
        running = false
        handler.removeCallbacksAndMessages(null)
        if (::tiles.isInitialized) tiles.forEach { it.stop() }
        super.onStop()
    }

    private fun setActive(i: Int) {
        active = i
        tiles.forEach { it.player?.volume = if (it.pos == i) 1f else 0f }
        tiles[i].flashName()
    }

    private fun onTile(t: Tile) {
        val item = t.item
        if (item == null) { pick(t); return }
        val other = if (count == 2) "Show 4 screens" else "Show 2 screens"
        AlertDialog.Builder(this)
            .setTitle(item.name)
            .setItems(arrayOf("Watch full screen", "Change channel", "Remove", other)) { _, which ->
                when (which) {
                    0 -> {
                        val q = tiles.take(count).mapNotNull { it.item }
                        Repo.queue = q
                        startActivity(Intent(this, PlayerActivity::class.java).putExtra("index", q.indexOf(item).coerceAtLeast(0)))
                    }
                    1 -> pick(t)
                    2 -> { t.stop(); t.item = null; t.showIdle(); save() }
                    3 -> {
                        count = if (count == 2) 4 else 2
                        applyCount()
                        save()
                        tiles.drop(count).forEach { it.stop() }
                        tiles.take(count).filter { it.item != null && it.player == null }.forEach { it.start() }
                        tiles[active].box.requestFocus()
                        setActive(active)
                        warnLimit()
                    }
                }
            }.show()
    }

    // ---------------- channel picker ----------------

    private fun pick(t: Tile) {
        val d = Dialog(this, R.style.AppTheme)
        d.setContentView(R.layout.dialog_channels)
        val all = Repo.visible(Repo.live)
        val favs = Prefs.favorites()
        val special = listOf(
            "Recently watched" to Prefs.recent().mapNotNull { Repo.byKey(it) }.filter { it.kind == Kind.LIVE && !Prefs.isHidden(it) },
            "Favorites" to all.filter { it.key in favs }
        ).filter { it.second.isNotEmpty() }
        val groups = special.map { it.first to it.second.size } + ("All" to all.size) + Repo.groups(all)
        fun inGroup(i: Int): List<Item> = when {
            i < special.size -> special[i].second
            i == special.size -> all
            else -> all.filter { it.group == groups[i].first }
        }

        val grid = d.findViewById<RecyclerView>(R.id.pickGrid)
        val cats = d.findViewById<RecyclerView>(R.id.pickCats)
        val search = d.findViewById<EditText>(R.id.pickSearch)
        var job: Job? = null
        lateinit var chans: ItemAdapter
        chans = ItemAdapter(true, onClick = { i ->
            chans.items.getOrNull(i)?.let { item ->
                t.stop()
                t.item = item
                save()
                if (running) t.start()
                warnLimit()
            }
            d.dismiss()
        }, onLong = {}, onFocus = {})
        grid.layoutManager = GridLayoutManager(this, 2)
        grid.itemAnimator = null
        grid.adapter = chans
        chans.items = inGroup(0)

        lateinit var catAdapter: CatAdapter
        fun showCat(i: Int) { catAdapter.select(i); chans.items = inGroup(i); grid.scrollToPosition(0) }
        catAdapter = CatAdapter(
            onFocus = { i -> job?.cancel(); job = lifecycleScope.launch { delay(250); showCat(i) } },
            onClick = { i ->
                job?.cancel(); showCat(i)
                grid.post { grid.layoutManager?.findViewByPosition(0)?.requestFocus() }
            })
        cats.layoutManager = LinearLayoutManager(this)
        cats.itemAnimator = null
        cats.adapter = catAdapter
        catAdapter.set(groups, 0)

        search.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun afterTextChanged(s: Editable?) {
                val q = s?.toString()?.trim() ?: ""
                job?.cancel()
                job = lifecycleScope.launch {
                    delay(350)
                    chans.items = if (q.length < 2) inGroup(catAdapter.selected)
                        else withContext(Dispatchers.Default) { all.asSequence().filter { it.name.contains(q, true) }.take(300).toList() }
                    grid.scrollToPosition(0)
                }
            }
        })
        d.setOnDismissListener { job?.cancel() }
        d.show()
        cats.post { cats.layoutManager?.findViewByPosition(0)?.requestFocus() }
    }

    // ---------------- one screen ----------------

    private inner class Tile(val pos: Int, val box: View) {
        val view: PlayerView = box.findViewById(R.id.tilePlayer)
        val label: TextView = box.findViewById(R.id.tileLabel)
        val name: TextView = box.findViewById(R.id.tileName)
        var item: Item? = null
        var player: ExoPlayer? = null
        private var candidates: List<Pair<String, Boolean>> = emptyList()
        private var attempt = 0
        private var retries = 0
        private val hideName = Runnable { name.visibility = View.GONE }
        private val stall = Runnable { if (player?.playbackState != Player.STATE_READY) next(null) }
        private val again = Runnable { attempt = 0; open() }

        init {
            box.setOnFocusChangeListener { _, f -> if (f) setActive(pos) }
            box.setOnClickListener { onTile(this) }
        }

        fun showIdle() {
            if (item == null) { label.text = "＋\nAdd a channel"; label.visibility = View.VISIBLE; name.visibility = View.GONE }
        }

        fun flashName() {
            val i = item ?: return
            name.text = "🔊  ${i.name}"
            name.visibility = View.VISIBLE
            handler.removeCallbacks(hideName)
            handler.postDelayed(hideName, 4000)
        }

        fun start() {
            val i = item ?: return
            if (!running || pos >= count) return
            stop()
            label.text = "Loading ${i.name}…"
            label.visibility = View.VISIBLE
            val http = DefaultHttpDataSource.Factory().setUserAgent(Repo.UA)
                .setAllowCrossProtocolRedirects(true).setConnectTimeoutMs(15000).setReadTimeoutMs(20000)
            // small buffers and picture sizes: several videos share one little stick
            val load = DefaultLoadControl.Builder()
                .setBufferDurationsMs(8_000, 15_000, 1_500, 3_000)
                .setTargetBufferBytes(10 * 1024 * 1024)
                .setPrioritizeTimeOverSizeThresholds(false).build()
            val p = ExoPlayer.Builder(this@MultiActivity, DefaultRenderersFactory(this@MultiActivity).setEnableDecoderFallback(true))
                .setMediaSourceFactory(DefaultMediaSourceFactory(DefaultDataSource.Factory(this@MultiActivity, http)))
                .setLoadControl(load).build()
            p.trackSelectionParameters = p.trackSelectionParameters.buildUpon().setMaxVideoSize(1280, 720).build()
            p.volume = if (pos == active) 1f else 0f
            p.playWhenReady = true
            p.addListener(object : Player.Listener {
                override fun onPlaybackStateChanged(state: Int) {
                    if (player !== p) return
                    if (state == Player.STATE_READY) {
                        handler.removeCallbacks(stall)
                        retries = 0
                        label.visibility = View.GONE
                    } else if (state == Player.STATE_ENDED) next(null)
                }
                override fun onPlayerError(error: PlaybackException) { if (player === p) next(error) }
            })
            player = p
            view.player = p
            candidates = Repo.streamCandidates(i)
            attempt = 0
            retries = 0
            open()
            if (pos == active) flashName()
        }

        private fun open() {
            val p = player ?: return
            val (url, hls) = candidates.getOrNull(attempt) ?: return
            val b = MediaItem.Builder().setUri(url)
            if (hls) b.setMimeType(MimeTypes.APPLICATION_M3U8)
            p.setMediaItem(b.build())
            p.prepare()
            handler.removeCallbacks(stall)
            handler.postDelayed(stall, 15_000)
        }

        private fun next(error: PlaybackException?) {
            handler.removeCallbacks(stall)
            val decoder = error != null && error.errorCode in 4000..4999
            if (!decoder && attempt + 1 < candidates.size) { attempt++; open(); return }
            if (!decoder && retries < 2) { retries++; handler.postDelayed(again, 2500); return }
            stop()
            label.text = when {
                decoder -> "This TV can't play this many at once.\nTry 2 screens."
                limit in 1 until count -> "Won't play.\nYour TV service allows $limit at a time."
                else -> "This channel won't play right now.\nPress OK to change it."
            }
            label.visibility = View.VISIBLE
        }

        fun stop() {
            handler.removeCallbacks(stall)
            handler.removeCallbacks(again)
            view.player = null
            player?.release()
            player = null
        }
    }
}
