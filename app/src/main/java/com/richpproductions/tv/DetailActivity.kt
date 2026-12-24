package com.richpproductions.tv

import android.content.Intent
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.widget.Button
import android.widget.ImageView
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Page for one movie or series: artwork, description, Play, and the seasons and episodes. */
class DetailActivity : BrowseActivity() {

    private lateinit var item: Item
    private lateinit var topBar: TopBar
    private lateinit var btnPlay: Button
    private lateinit var btnRestart: Button
    private lateinit var btnFav: Button
    private lateinit var chips: RecyclerView
    private lateinit var episodes: RecyclerView
    private var seasons: List<Pair<String, List<Item>>> = emptyList()
    private var details: Details? = null
    private var seasonJob: Job? = null
    private var failed = false
    private val isSeries get() = item.kind == Kind.SERIES && item.seriesId != null

    private val chipAd: Cards<Pair<String, List<Item>>> = Cards<Pair<String, List<Item>>>(R.layout.item_chip, bind = { v, s, _ -> (v as TextView).text = s.first },
        onClick = { _, i -> seasonJob?.cancel(); showSeason(i); episodes.focusAt(0) },
        onFocus = { _, i -> seasonJob?.cancel(); seasonJob = lifecycleScope.launch { delay(250); showSeason(i) } })

    private val epAd: Cards<Item> = Cards<Item>(R.layout.item_episode, bind = { v, e, _ -> bindEpisode(v, e) },
        onClick = { _, i -> playEpisode(chipAd.selected, i) },
        onLong = { e, i ->
            Prefs.savePosition(e.key, 0)
            episodes.layoutManager?.findViewByPosition(i)?.let { bindEpisode(it, e) }
            Toast.makeText(this, "This episode will start from the beginning", Toast.LENGTH_SHORT).show()
        })

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Prefs.init(this)
        val found = Repo.byKey(intent.getStringExtra("key") ?: "")
        if (found == null) { finish(); return }
        item = found
        setContentView(R.layout.activity_detail)
        topBar = findViewById(R.id.topBar)
        btnPlay = findViewById(R.id.btnPlay)
        btnRestart = findViewById(R.id.btnRestart)
        btnFav = findViewById(R.id.btnFav)
        chips = findViewById(R.id.seasons)
        episodes = findViewById(R.id.episodes)
        topBar.active = if (item.kind == Kind.SERIES) Section.SERIES else Section.MOVIES
        topBar.onPick = { topBar.openInMain(this, it) }

        for ((rv, ad) in listOf(chips to chipAd, episodes to epAd)) {
            rv.layoutManager = LinearLayoutManager(this, RecyclerView.HORIZONTAL, false)
            rv.itemAnimator = null
            rv.adapter = ad
        }
        btnFav.setOnClickListener {
            val added = Prefs.toggleFav(item.key)
            updateFav()
            Toast.makeText(this, if (added) "★ Added to Favorites" else "Removed from Favorites", Toast.LENGTH_SHORT).show()
        }
        btnPlay.setOnClickListener {
            when {
                !isSeries -> playMovie()
                failed -> loadSeries()
                seasons.isNotEmpty() -> Episodes.next(item, seasons).let { (s, e) -> playEpisode(s, e) }
            }
        }
        btnRestart.setOnClickListener { Prefs.savePosition(item.key, 0); playMovie() }

        show(Repo.infoCached(item) ?: Details(item.name, item.logo, null, "Loading details…", item.group, ""))
        updateFav()
        findViewById<View>(R.id.seriesBox).show(isSeries)
        findViewById<TextView>(R.id.plot).maxLines = if (isSeries) 2 else 6
        if (isSeries) loadSeries() else {
            // a movie has no episode row, so its details get the whole page
            for (id in listOf(R.id.detailText, R.id.heroArt)) findViewById<View>(id).apply {
                layoutParams = layoutParams.apply { height = dp(if (id == R.id.heroArt) 470 else 400) }
            }
            updateMoviePlay()
            lifecycleScope.launch { show(Repo.info(item)) }
        }
        btnPlay.requestFocus()
    }

    override fun onResume() {
        super.onResume()
        if (!::item.isInitialized || fromSaver) return
        updateFav()
        if (!isSeries) { updateMoviePlay(); return }
        if (seasons.isEmpty()) return
        updateSeriesPlay()
        // the player may have gone on to later episodes
        val last = Prefs.lastEpisode(item.key)
        val s = seasons.indexOfFirst { (_, eps) -> eps.any { it.key == last } }
        val had = episodes.hasFocus()
        if (s >= 0) {
            val e = seasons[s].second.indexOfFirst { it.key == last }
            showSeason(s, redraw = true)
            if (had) episodes.focusAt(e) else episodes.scrollToPosition(e)
        }
    }

    private fun show(d: Details) {
        details = d
        findViewById<TextView>(R.id.title).text = d.title
        findViewById<TextView>(R.id.meta).text = meta()
        findViewById<TextView>(R.id.plot).text = d.plot
        findViewById<TextView>(R.id.cast).apply { text = d.cast; show(d.cast.isNotBlank() && !isSeries) }
        findViewById<HeroArt>(R.id.heroArt).load(lifecycleScope, listOf(d.backdrop, d.poster, item.logo))
    }

    private fun meta() = listOf(details?.meta?.ifBlank { null } ?: item.group,
        if (seasons.isEmpty()) "" else if (seasons.size == 1) "1 season" else "${seasons.size} seasons").filter { it.isNotBlank() }.joinToString("  •  ")

    private fun updateFav() {
        val on = Prefs.isFav(item.key)
        btnFav.text = if (on) "In my list" else "My list"
        btnFav.icon(if (on) R.drawable.ic_check else R.drawable.ic_plus)
    }

    // ---------- Movie ----------

    private fun updateMoviePlay() {
        val pos = Prefs.position(item.key)
        btnPlay.text = if (pos > 0) "Resume" else "Play"
        if (pos <= 0 && btnRestart.isFocused) btnPlay.requestFocus()
        btnRestart.show(pos > 0)
        val left = Prefs.duration(item.key) - pos
        findViewById<View>(R.id.leftBox).show(pos > 0 && left > 0)
        findViewById<ProgressBar>(R.id.leftBar).progress = Prefs.percent(item.key) ?: 0
        findViewById<TextView>(R.id.leftText).text = if (left > 0) leftText(left) else ""
    }

    private fun playMovie() {
        if (item.url == null) return
        Repo.queue = listOf(item)
        startActivity(Intent(this, PlayerActivity::class.java).putExtra("index", 0))
    }

    // ---------- Series ----------

    private fun loadSeries() {
        failed = false
        btnPlay.text = "Loading…"
        lifecycleScope.launch {
            try {
                val (d, list) = Repo.seriesFull(item)
                seasons = list
                show(d)
                if (list.isEmpty()) { btnPlay.text = "No episodes yet"; return@launch }
                chipAd.items = list
                val (s, e) = Episodes.next(item, list)
                showSeason(s)
                chips.scrollToPosition(s)
                episodes.scrollToPosition(e)
                updateSeriesPlay()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                failed = true
                btnPlay.text = "Try again"
                findViewById<TextView>(R.id.plot).text = "Couldn't load the episodes. Check the internet connection and try again."
            }
        }
    }

    private fun updateSeriesPlay() {
        val (s, e) = Episodes.next(item, seasons)
        val ep = seasons[s].second[e]
        btnPlay.text = (if (Prefs.position(ep.key) > 0) "Resume " else "Play ") + ep.epCode.ifBlank { "episode ${e + 1}" }
    }

    private fun showSeason(i: Int, redraw: Boolean = false) {
        val list = seasons.getOrNull(i)?.second ?: return
        chipAd.selected = i
        if (epAd.items !== list) { epAd.items = list; episodes.scrollToPosition(0) } else if (redraw) epAd.items = list
    }

    private fun bindEpisode(v: View, e: Item) {
        bindArt(v.findViewById(R.id.img), null, e.logo ?: details?.backdrop, e.name)
        v.findViewById<TextView>(R.id.title).text = e.epTitle.ifBlank { e.name }
        val pos = Prefs.position(e.key)
        val left = Prefs.duration(e.key) - pos
        v.findViewById<TextView>(R.id.sub).apply { text = if (pos > 0 && left > 0) leftText(left) else e.epInfo; show(text.isNotBlank()) }
        v.findViewById<ProgressBar>(R.id.bar).apply { show(pos > 0 && left > 0); progress = Prefs.percent(e.key) ?: 0 }
        v.findViewById<View>(R.id.check).show(Prefs.watched(e.key))
    }

    private fun playEpisode(season: Int, index: Int) {
        val list = seasons.getOrNull(season)?.second ?: return
        if (index !in list.indices) return
        Repo.queue = list
        Repo.queueSeriesKey = item.key
        startActivity(Intent(this, PlayerActivity::class.java).putExtra("index", index))
    }

    // ---------- remote ----------

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val f = focusedView()
        val dir = DIRS[event.keyCode]
        if (event.action == KeyEvent.ACTION_DOWN && f != null && dir != null) {
            onUserInteraction()
            val inButtons = f === btnPlay || f === btnFav || f === btnRestart
            if (dir == View.FOCUS_DOWN) {
                if (inButtons) { if (seasons.isNotEmpty()) chips.focusAt(chipAd.selected.coerceAtLeast(0)); return true }
                if (chips.contains(f)) {
                    if (seasonJob?.isActive == true) {
                        seasonJob?.cancel()
                        val s = chips.focusedPos()
                        if (s != chipAd.selected) { showSeason(s); episodes.focusAt(0); return true }
                    }
                    val first = (episodes.layoutManager as LinearLayoutManager).findFirstCompletelyVisibleItemPosition()
                    episodes.focusAt(first.coerceAtLeast(0)); return true
                }
                if (episodes.contains(f)) return true
            }
            if (dir == View.FOCUS_UP) {
                if (episodes.contains(f)) { chips.focusAt(chipAd.selected.coerceAtLeast(0)); return true }
                if (chips.contains(f)) { btnPlay.requestFocus(); return true }
            }
            if (topBar.handleKey(event, f) { btnPlay.requestFocus() }) return true
            if (stayInList(f, dir)) return true
        }
        return super.dispatchKeyEvent(event)
    }
}
