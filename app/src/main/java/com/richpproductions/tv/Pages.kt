package com.richpproductions.tv

import android.text.Editable
import android.text.TextWatcher
import android.view.KeyEvent
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.core.widget.TextViewCompat
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import coil.dispose
import coil.load
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.NumberFormat

fun num(n: Int): String = NumberFormat.getInstance().format(n)
fun Button.icon(res: Int) = TextViewCompat.setCompoundDrawablesRelativeWithIntrinsicBounds(this, res, 0, 0, 0)

/** Picture with the name underneath it, so a missing or broken picture still says what it is. */
fun bindArt(img: ImageView, name: TextView?, url: String?, text: String) {
    name?.text = text
    name?.show(true)
    img.dispose()
    img.setImageDrawable(null)
    if (url.isNullOrBlank()) return
    img.load(url) { listener(onSuccess = { _, _ -> name?.show(false) }) }
}

/** Change a row's cards; if the highlight was in it, keep it at the same place. False when nothing is left to hold it. */
fun <T> RecyclerView.swap(ad: Cards<T>, items: List<T>): Boolean {
    val pos = if (hasFocus()) focusedPos() else -1
    ad.items = items
    if (pos < 0) return true
    if (items.isEmpty()) return false
    focusAt(pos.coerceAtMost(items.size - 1))
    return true
}

/** Where a series carries on: the unfinished episode, or the one after a finished one. */
object Episodes {
    fun next(series: Item, seasons: List<Pair<String, List<Item>>>): Pair<Int, Int> {
        val last = Prefs.lastEpisode(series.key)
        seasons.forEachIndexed { s, (_, eps) ->
            val e = eps.indexOfFirst { it.key == last }
            if (e >= 0) return when {
                !Prefs.watched(last) || Prefs.position(last) > 0 -> s to e
                e + 1 < eps.size -> s to e + 1
                s + 1 < seasons.size -> s + 1 to 0
                else -> s to e
            }
        }
        return 0 to 0
    }
}

abstract class Page(protected val a: MainActivity, val view: View) {
    protected fun <T : View> id(i: Int): T = view.findViewById(i)
    /** The page was picked in the menu ([fresh]: the playlist changed too). */
    abstract fun open(fresh: Boolean)
    /** Put the highlight on the page's main button. */
    abstract fun enter()
    /** Coming back from the player or another screen. */
    open fun resume() {}
    open fun stop() {}
    open fun back(): Boolean = false
    /** Remote presses that need a set destination. */
    open fun key(code: Int, focused: View): Boolean = false

    protected fun row(rv: RecyclerView, ad: RecyclerView.Adapter<*>, horizontal: Boolean = true) {
        rv.layoutManager = LinearLayoutManager(a, if (horizontal) RecyclerView.HORIZONTAL else RecyclerView.VERTICAL, false)
        rv.itemAnimator = null
        rv.adapter = ad
    }

    protected fun favButton(b: Button, item: Item?, add: String) {
        val on = item != null && Prefs.isFav(item.key)
        b.text = if (on) "Added" else add
        b.icon(if (on) R.drawable.ic_check else R.drawable.ic_plus)
    }
}

// ------------------------------------------------------------------ Home

class HomePage(a: MainActivity, v: View) : Page(a, v) {
    private class Card(val item: Item, val sub: String, val percent: Int?)

    private val art: HeroArt = id(R.id.heroArt)
    private val live: View = id(R.id.heroLive)
    private val tag: TextView = id(R.id.heroTag)
    private val plot: TextView = id(R.id.heroPlot)
    private val dots: LinearLayout = id(R.id.heroDots)
    private val title: TextView = id(R.id.heroTitle)
    private val meta: TextView = id(R.id.heroMeta)
    private val watch: Button = id(R.id.heroPlay)
    private val fav: Button = id(R.id.heroFav)
    private val cards: RecyclerView = id(R.id.resumeRow)
    private val cardsTitle: TextView = id(R.id.resumeTitle)
    private val chans: RecyclerView = id(R.id.channelRow)
    private var hero: Item? = null
    private var resuming = true

    private val cardAd: Cards<Card> = Cards<Card>(R.layout.item_resume, bind = { v, c, _ -> bindCard(v, c) },
        onClick = { c, _ -> if (resuming) a.resumeItem(c.item) else a.openDetail(c.item) },
        onLong = { c, _ -> a.toggleFav(c.item) })
    private val chanAd: Cards<Item> = Cards<Item>(R.layout.item_logo, bind = { v, c, _ ->
        bindArt(v.findViewById(R.id.img), v.findViewById(R.id.name), c.logo, c.name); v.contentDescription = c.name
    }, onClick = { c, _ -> a.playLive(chanItems(), c) }, onLong = { c, _ -> a.channelMenu(c) { open(true) } })

    private fun chanItems(): List<Item> = chanAd.items

    init {
        row(cards, cardAd); row(chans, chanAd)
        watch.setOnClickListener {
            val h = pressed()
            when {
                h == null -> a.goTo(Section.SETTINGS)
                h.kind == Kind.LIVE -> a.playLive(chanItems(), h)
                h.kind == Kind.SERIES && h.url == null && Prefs.lastEpisode(h.key).isBlank() -> a.openDetail(h)
                else -> a.resumeItem(h)
            }
        }
        fav.setOnClickListener { pressed()?.let { a.toggleFav(it) }; updateButtons() }
    }

    private fun bindCard(v: View, c: Card) {
        val img = v.findViewById<ImageView>(R.id.img)
        v.findViewById<TextView>(R.id.title).text = c.item.name
        v.findViewById<TextView>(R.id.sub).apply { text = c.sub; show(c.sub.isNotBlank()) }
        v.findViewById<ProgressBar>(R.id.bar).apply { show(c.percent != null); progress = c.percent ?: 0 }
        v.tag = c.item.key
        val known = Repo.infoCached(c.item)
        bindArt(img, null, known?.backdrop ?: c.item.logo, c.item.name)
        if (known == null) a.scope.launch {
            val wide = Repo.info(c.item).backdrop
            if (wide != null && v.tag == c.item.key) img.load(wide) { crossfade(true) }
        }
    }

    override fun open(fresh: Boolean) {
        fillCards()
        fillChannels()
        updateButtons()
        startSlides()
    }

    override fun resume() = open(false)

    private fun fillCards() {
        val going = Prefs.recent().mapNotNull { Repo.byKey(it) }.filter { it.kind != Kind.LIVE && !Prefs.isHidden(it) }.mapNotNull { i ->
            val series = i.kind == Kind.SERIES && i.url == null
            val key = if (series) Prefs.lastEpisode(i.key) else i.key
            if (key.isBlank()) return@mapNotNull null
            val pos = Prefs.position(key)
            val dur = Prefs.duration(key)
            val left = if (pos > 0 && dur > pos) leftText(dur - pos) else ""
            when {
                series -> Card(i, listOf(Prefs.lastCode(i.key), if (pos == 0L && Prefs.watched(key)) "Next episode" else left)
                    .filter { it.isNotBlank() }.joinToString("  ·  "), if (pos > 0) Prefs.percent(key) else null)
                pos > 0 -> Card(i, left, Prefs.percent(key))
                else -> null
            }
        }.take(12)
        resuming = going.isNotEmpty()
        cardsTitle.text = if (resuming) "Continue watching" else "Movies"
        val list = going.ifEmpty { firstMovies() }
        cardsTitle.show(list.isNotEmpty())
        cards.show(list.isNotEmpty())
        if (!cards.swap(cardAd, list)) enter()
    }

    private var starters: List<Card> = emptyList()
    private var startersFor = 0L
    /** A new user has nothing to continue, so the row offers movies instead. */
    private fun firstMovies(): List<Card> {
        if (startersFor != Repo.loadedAt || starters.any { Prefs.isHidden(it.item) }) {
            startersFor = Repo.loadedAt
            starters = Repo.visible(Repo.movies).asSequence()
                .filter { it.logo != null && !LoadingPicks.ADULT.containsMatchIn(it.group) }.take(400).toList().shuffled().take(12)
                .map { Card(it, "", null) }
        }
        return starters
    }

    private fun fillChannels() {
        val live = Repo.visible(Repo.live)
        val favs = Prefs.favorites()
        val list = (recentLive() + live.filter { it.key in favs }.take(30) +
            live.asSequence().filter { !LoadingPicks.ADULT.containsMatchIn(it.group) }.take(40)).distinctBy { it.key }.take(40)
        id<View>(R.id.channelTitle).show(list.isNotEmpty())
        chans.show(list.isNotEmpty())
        if (list.map { it.key } != chanAd.items.map { it.key } && !chans.swap(chanAd, list)) enter()
    }

    private fun recentLive() = Prefs.recent().asSequence().mapNotNull { Repo.byKey(it) }
        .filter { it.kind == Kind.LIVE && !Prefs.isHidden(it) }.take(6).toList()

    // ---------- slideshow of movies and shows ----------

    private val slides = ArrayList<Item>()
    private var at = 0
    private var slidesFor = ""
    private var pickedAt = 0L
    private var pickJob: Job? = null
    private var turnJob: Job? = null
    private var turnedAt = 0L
    private var touchedAt = 0L
    /** The slide before an automatic change, so an OK pressed at that very moment opens what was on screen. */
    private var before: Item? = null
    private var flip: Job? = null
    private fun ms() = android.os.SystemClock.elapsedRealtime()

    private fun pressed(): Item? = before?.takeIf { ms() - turnedAt < 700 } ?: hero

    private fun startSlides() {
        val id = "${Repo.loadedAt}/${Prefs.hiddenChanges}"
        if (id != slidesFor || ms() - pickedAt > 3 * 3600_000L) {
            slidesFor = id
            pickedAt = ms()
            pickSlides()
        }
        turnJob?.cancel()
        turnJob = a.scope.launch {
            touchedAt = ms()
            while (true) {
                val wait = maxOf(turnedAt, touchedAt) + SLIDE_MS - ms()
                if (wait > 0) { delay(wait); continue }
                if (slides.size > 1) turn(1, auto = true) else delay(1000)
            }
        }
    }

    /** Newest titles first, movies and shows taking turns, only ones with a wide picture when there are enough. */
    private fun pickSlides() {
        pickJob?.cancel()
        pickJob = a.scope.launch {
            val pool = withContext(Dispatchers.Default) {
                val year = java.util.Calendar.getInstance().get(java.util.Calendar.YEAR)
                fun some(all: List<Item>): List<Item> {
                    val ok = Repo.visible(all).filter { it.logo != null && !LoadingPicks.ADULT.containsMatchIn(it.group) && !it.name.contains("xxx", true) }
                    val new = ok.filter { it.name.contains("$year") || it.name.contains("${year - 1}") }
                    return (new.shuffled().take(20) + ok.shuffled().take(20)).distinctBy { it.key }.take(20)
                }
                val m = some(Repo.movies); val t = some(Repo.series)
                (0 until 20).flatMap { listOfNotNull(m.getOrNull(it), t.getOrNull(it)) }
            }
            slides.clear()
            at = 0
            if (pool.isEmpty()) { noSlides(); return@launch }
            if (hero == null || hero !in pool) showSlide(pool[0], withArt = false)
            val spare = ArrayList<Item>()
            for (i in pool.take(24)) {
                val d = Repo.info(i)
                if (d.backdrop != null && art.prepare(d.backdrop)) add(i) else spare.add(i)
                if (slides.size >= MAX_SLIDES) break
            }
            // playlists without wide pictures: use the posters
            for (i in spare) { if (slides.size >= 5) break; add(i) }
        }
    }

    private fun add(i: Item) {
        slides.add(i)
        if (slides.size == 1) showSlide(i) else drawDots()
    }

    private suspend fun turn(by: Int, auto: Boolean) {
        val to = Math.floorMod(at + by, slides.size)
        val i = slides[to]
        art.prepare(Repo.info(i).backdrop ?: i.logo)
        if (slides.getOrNull(to) !== i) { turnedAt = ms(); return }   // picked anew meanwhile
        before = if (auto) hero else null
        at = to
        showSlide(i)
    }

    private fun showSlide(i: Item, withArt: Boolean = true) {
        hero = i
        turnedAt = ms()
        val d = Repo.infoCached(i)
        live.show(false)
        tag.show(true)
        tag.text = if (i.kind == Kind.MOVIE) "MOVIE" else "SERIES"
        title.text = (d?.title ?: i.name).replace(YEAR, "").ifBlank { i.name }
        meta.text = d?.meta?.ifBlank { null } ?: i.group
        plot.text = d?.plot ?: ""
        plot.show(plot.text.isNotBlank())
        updateButtons()
        drawDots()
        if (withArt) art.load(a.scope, listOf(d?.backdrop, d?.poster, i.logo))
    }

    private fun updateButtons() {
        val h = hero
        watch.text = when {
            h == null -> "Settings"
            h.kind == Kind.LIVE -> "Watch live"
            h.kind == Kind.SERIES && h.url == null -> if (Prefs.lastEpisode(h.key).isBlank()) "See episodes" else "Continue"
            Prefs.position(h.key) > 0 -> "Resume"
            else -> "Play"
        }
        fav.show(h != null)
        favButton(fav, h, if (h?.kind == Kind.LIVE) "Favorite" else "My list")
    }

    private fun drawDots() {
        while (dots.childCount > slides.size) dots.removeViewAt(0)
        while (dots.childCount < slides.size) dots.addView(View(a), LinearLayout.LayoutParams(0, 0))
        for (n in 0 until dots.childCount) dots.getChildAt(n).apply {
            setBackgroundResource(if (n == at) R.drawable.dot_on else R.drawable.dot_off)
            layoutParams = LinearLayout.LayoutParams(dp(if (n == at) 18 else 6), dp(6)).apply { marginStart = dp(6) }
        }
        dots.show(slides.size > 1)
    }

    /** A playlist with only channels: feature the first one, with what the guide says is on. */
    private suspend fun noSlides() {
        val c = chanAd.items.firstOrNull()
        hero = c
        drawDots()
        tag.show(false); live.show(false); plot.show(false)
        title.text = c?.name ?: "Add your playlist"
        meta.text = c?.group ?: "Open Settings to get started"
        updateButtons()
        art.load(a.scope, listOf(c?.logo), logo = true)
        val on = c?.let { Repo.airing(it) } ?: return
        title.text = on.title
        meta.text = "${clock(on.start)} – ${clock(on.end)}  •  ${c.name}"
        live.show(true)
    }

    override fun stop() { turnJob?.cancel() }

    override fun enter() { watch.requestFocus() }

    override fun key(code: Int, focused: View): Boolean {
        touchedAt = ms()
        // past either end of the buttons: previous or next slide
        val by = if (code == KeyEvent.KEYCODE_DPAD_RIGHT && focused === fav) 1 else if (code == KeyEvent.KEYCODE_DPAD_LEFT && focused === watch) -1 else 0
        if (by != 0) { if (slides.size > 1) { flip?.cancel(); flip = a.scope.launch { turn(by, auto = false) } }; return true }
        if (code == KeyEvent.KEYCODE_DPAD_DOWN && (focused === watch || focused === fav)) {
            val r = if (cards.visibility == View.VISIBLE) cards else chans
            if (r.adapter!!.itemCount > 0) r.focusAt((r.layoutManager as LinearLayoutManager).findFirstCompletelyVisibleItemPosition().coerceAtLeast(0))
            return true
        }
        if (code == KeyEvent.KEYCODE_DPAD_UP && cards.contains(focused)) { watch.requestFocus(); return true }
        if (code == KeyEvent.KEYCODE_DPAD_UP && chans.contains(focused) && cards.visibility != View.VISIBLE) { watch.requestFocus(); return true }
        return false
    }

    companion object {
        private const val SLIDE_MS = 8000L
        private const val MAX_SLIDES = 8
        private val YEAR = Regex("\\s*\\((19|20)\\d\\d\\)\\s*$")
    }
}

// ------------------------------------------------------------------ Live TV

class LivePage(a: MainActivity, v: View) : Page(a, v) {
    private class Cat(val name: String, val count: Int, val icon: Int = 0, val group: String? = null)

    private val cats: RecyclerView = id(R.id.cats)
    private val list: RecyclerView = id(R.id.channels)
    private val head: TextView = id(R.id.catTitle)
    private val full: Button = id(R.id.btnFull)
    private val fav: Button = id(R.id.btnFav)
    private val multi: Button = id(R.id.btnMulti)
    private val preview = Preview(id(R.id.preview), id(R.id.previewHint), "Press OK on a channel to preview it here.\nPress OK again to watch full screen.", id(R.id.previewLogo))
    private var catJob: Job? = null
    private var infoJob: Job? = null
    private var current: Item? = null
    private var wanted: String? = null    // category to keep by name when the list is rebuilt

    private val catAd: Cards<Cat> = Cards<Cat>(R.layout.item_cat_row, bind = { v, c, _ ->
        v.findViewById<TextView>(R.id.name).text = c.name
        v.findViewById<TextView>(R.id.count).text = num(c.count)
        v.findViewById<ImageView>(R.id.icon).apply { show(c.icon != 0); if (c.icon != 0) setImageResource(c.icon) }
    }, onClick = { _, i -> catJob?.cancel(); choose(i); if (chanItems().isNotEmpty()) list.focusAt(0) },
        onLong = { c, i -> hide(c, i) },
        onFocus = { _, i -> catJob?.cancel(); catJob = a.scope.launch { delay(300); choose(i) } })

    private val chanAd: Cards<Item> = Cards<Item>(R.layout.item_live, bind = { v, c, _ -> bindChannel(v, c) },
        onClick = { c, _ -> if (preview.key == c.key) fullScreen(c) else preview.start(c) },
        onLong = { c, i -> a.channelMenu(c) { hid ->
            if (hid) { if (preview.key == c.key) preview.stop(); rebuild(); if (chanItems().isEmpty()) enter() else list.focusAt(i.coerceAtMost(chanItems().size - 1)) }
            else { chanNotify(i); favButton(fav, current, "Favorite") }
        } },
        onFocus = { c, _ -> showInfo(c) })

    private fun chanItems(): List<Item> = chanAd.items
    private fun chanNotify(i: Int): Unit = chanAd.notifyItemChanged(i, "sel")

    init {
        row(cats, catAd, false); row(list, chanAd, false)
        full.setOnClickListener { current?.let { fullScreen(it) } }
        fav.setOnClickListener { current?.let { a.toggleFav(it) }; favButton(fav, current, "Favorite") }
        multi.setOnClickListener { preview.stop(); a.openMulti(current) }
    }

    private fun bindChannel(v: View, c: Item) {
        bindArt(v.findViewById(R.id.img), v.findViewById(R.id.logoName), c.logo, c.name)
        v.findViewById<TextView>(R.id.name).text = c.name
        val on = v.findViewById<TextView>(R.id.now)
        v.tag = c.key
        on.show(false)
        if (Repo.hasGuide) a.scope.launch {
            val e = Repo.airing(c)
            if (v.tag == c.key) { on.text = e?.title ?: ""; on.show(e != null) }
        }
    }

    override fun open(fresh: Boolean) {
        rebuild()
        if (current == null || fresh) chanItems().firstOrNull()?.let { showInfo(it) }
    }

    private fun rebuild() {
        val live = Repo.visible(Repo.live)
        val favs = Prefs.favorites()
        val items = listOf(Cat("All channels", live.size, R.drawable.ic_multi), Cat("Favorites", live.count { it.key in favs }, R.drawable.ic_star),
            Cat("Recently watched", recents().size, R.drawable.ic_history)) + Repo.groups(live).map { Cat(it.first, it.second, 0, it.first) }
        catAd.items = items
        choose(items.indexOfFirst { it.name == wanted }.coerceAtLeast(0), true)
    }

    private fun recents() = Prefs.recent().mapNotNull { Repo.byKey(it) }.filter { it.kind == Kind.LIVE && !Prefs.isHidden(it) }

    private fun choose(i: Int, force: Boolean = false) {
        val c = catAd.items.getOrNull(i) ?: return
        if (!force && c.name == wanted && catAd.selected == i) return
        wanted = c.name
        catAd.selected = i
        head.text = c.name
        val live = Repo.visible(Repo.live)
        chanAd.items = when {
            c.group != null -> live.filter { it.group == c.group }
            i == 1 -> Prefs.favorites().let { f -> live.filter { it.key in f } }
            i == 2 -> recents()
            else -> live
        }
        list.scrollToPosition(0)
        id<TextView>(R.id.empty).show(chanItems().isEmpty())
    }

    private fun hide(c: Cat, i: Int) {
        if (c.group == null) return
        catJob?.cancel()
        a.hideCategory(Kind.LIVE, c.group)
        wanted = catAd.items.getOrNull(i + 1)?.name ?: catAd.items.getOrNull(i - 1)?.name
        rebuild()
        cats.focusAt(catAd.selected)
    }

    private fun showInfo(c: Item) {
        current = c
        favButton(fav, c, "Favorite")
        infoJob?.cancel()
        val title = id<TextView>(R.id.liveTitle); val times = id<TextView>(R.id.liveTime)
        val next = id<TextView>(R.id.liveNext); val bar = id<ProgressBar>(R.id.liveBar)
        title.text = c.name; times.text = c.group; next.text = ""
        bar.visibility = View.INVISIBLE
        id<View>(R.id.liveBadge).show(false)
        preview.mark(c)
        bindArt(id(R.id.previewLogo), null, c.logo, c.name)
        if (!Repo.hasGuide) return
        infoJob = a.scope.launch {
            delay(200)
            val all = Repo.epg(c)
            val on = Repo.airing(c) ?: return@launch
            title.text = on.title
            times.text = "${clock(on.start)} – ${clock(on.end)}   •   ${c.name}"
            id<View>(R.id.liveBadge).show(true)
            all.firstOrNull { it.start >= on.end }?.let { next.text = "Up next  •  ${it.title}" }
            bar.visibility = View.VISIBLE
            while (true) {
                val now = System.currentTimeMillis() / 1000
                bar.progress = ((now - on.start) * 100 / (on.end - on.start).coerceAtLeast(1)).toInt().coerceIn(0, 100)
                delay(30_000)
            }
        }
    }

    private fun fullScreen(c: Item) {
        preview.handOver(c)
        a.playLive(if (chanItems().any { it.key == c.key }) chanItems() else listOf(c), c)
    }

    override fun stop() { preview.stop() }

    override fun resume() {
        // the player may have moved to another channel with up / down
        val key = Repo.lastOpenedKey
        val i = chanItems().indexOfFirst { it.key == key }
        if (i >= 0) { showInfo(chanItems()[i]); if (view.hasFocus()) list.focusAt(i) } else favButton(fav, current, "Favorite")
    }

    override fun enter() { if (chanItems().isEmpty()) cats.focusAt(catAd.selected.coerceAtLeast(0)) else list.focusAt(posOfCurrent()) }

    private fun posOfCurrent() = chanItems().indexOfFirst { it.key == current?.key }.coerceAtLeast(0)

    override fun back(): Boolean {
        if (list.hasFocus() || full.isFocused || fav.isFocused || multi.isFocused) { cats.focusAt(catAd.selected.coerceAtLeast(0)); return true }
        return false
    }

    override fun key(code: Int, focused: View): Boolean {
        val inCats = cats.contains(focused); val inList = list.contains(focused)
        when (code) {
            KeyEvent.KEYCODE_DPAD_RIGHT -> {
                if (inCats) {
                    if (catJob?.isActive == true) { catJob?.cancel(); choose(cats.focusedPos()) }
                    if (chanItems().isNotEmpty()) list.focusAt(posOfCurrent())
                    return true
                }
                if (inList) { full.requestFocus(); return true }
            }
            KeyEvent.KEYCODE_DPAD_LEFT -> {
                if (inList) { cats.focusAt(catAd.selected.coerceAtLeast(0)); return true }
                if (focused === full) { if (chanItems().isEmpty()) cats.focusAt(catAd.selected) else list.focusAt(posOfCurrent()); return true }
            }
        }
        return false
    }
}

// ------------------------------------------------------------------ Movies and Series

class VodPage(a: MainActivity, v: View, private val kind: Kind) : Page(a, v) {
    private val art: HeroArt = id(R.id.heroArt)
    private val tag: TextView = id(R.id.vodTag)
    private val title: TextView = id(R.id.heroTitle)
    private val meta: TextView = id(R.id.heroMeta)
    private val plot: TextView = id(R.id.heroPlot)
    private val play: Button = id(R.id.heroPlay)
    private val fav: Button = id(R.id.heroFav)
    private val browse: Button = id(R.id.btnBrowse)
    private val chips: RecyclerView = id(R.id.chips)
    private val grid: RecyclerView = id(R.id.grid)
    private var current: Item? = null
    private var gridPos = 0
    private var wanted = ALL
    private var infoJob: Job? = null

    private val chipAd: Cards<String> = Cards<String>(R.layout.item_chip, bind = { v, n, _ -> (v as TextView).text = n },
        onClick = { _, i -> choose(i) },
        onLong = { n, i -> hide(n, i) })
    private val gridAd: Cards<Item> = Cards<Item>(R.layout.item_vposter, bind = { v, m, _ ->
        bindArt(v.findViewById(R.id.img), v.findViewById(R.id.name), m.logo, m.name)
        v.findViewById<View>(R.id.star).show(Prefs.isFav(m.key))
        v.contentDescription = m.name
    }, onClick = { m, _ -> a.openDetail(m) },
        onLong = { m, i -> a.toggleFav(m); star(i); favButton(fav, current, "My list") },
        onFocus = { m, i -> gridPos = i; feature(m) })

    private fun star(i: Int) { grid.layoutManager?.findViewByPosition(i)?.findViewById<View>(R.id.star)?.show(Prefs.isFav(gridAd.items[i].key)) }

    init {
        row(chips, chipAd)
        grid.layoutManager = GridLayoutManager(a, 7)
        grid.itemAnimator = null
        grid.adapter = gridAd
        play.setOnClickListener { current?.let { if (kind == Kind.SERIES && it.url == null) a.openDetail(it) else a.resumeItem(it) } }
        fav.setOnClickListener {
            val c = current ?: return@setOnClickListener
            a.toggleFav(c); favButton(fav, c, "My list")
            gridAd.items.indexOfFirst { it.key == c.key }.let { if (it >= 0) star(it) }
        }
        browse.setOnClickListener {
            val groups = Repo.groups(all())
            a.pickOne("Choose a category", listOf("$ALL  (${num(all().size)})") + groups.map { "${it.first}  (${num(it.second)})" }) { i ->
                choose(i); chips.scrollToPosition(i); if (gridAd.items.isNotEmpty()) grid.focusAt(0)
            }
        }
    }

    private fun all() = Repo.visible(if (kind == Kind.MOVIE) Repo.movies else Repo.series)

    override fun open(fresh: Boolean) {
        if (!fresh && gridAd.items.isNotEmpty()) { resume(); return }
        rebuild()
    }

    private fun rebuild() {
        val names = listOf(ALL) + Repo.groups(all()).map { it.first }
        chipAd.items = names
        choose(names.indexOf(wanted).coerceAtLeast(0))
    }

    private fun choose(i: Int) {
        val n = chipAd.items.getOrNull(i) ?: return
        wanted = n
        chipAd.selected = i
        val items = all().let { l -> if (i == 0) l else l.filter { it.group == n } }
        gridPos = 0
        gridAd.items = items
        grid.scrollToPosition(0)
        id<TextView>(R.id.gridTitle).text = "${if (i == 0) (if (kind == Kind.MOVIE) "All movies" else "All series") else n}  ·  ${num(items.size)}"
        val f = items.firstOrNull()
        if (f != null) feature(f) else {
            current = null
            tag.text = ""; meta.text = ""
            title.text = if (kind == Kind.MOVIE) "No movies here" else "No series here"
            plot.text = "Your playlist has none, or they are hidden. See Settings → Choose categories."
            art.load(a.scope, emptyList())
        }
        play.show(f != null); fav.show(f != null)
    }

    /** Fill the top of the page with the highlighted title; the details follow once the highlight rests. */
    private fun feature(m: Item) {
        if (m.key == current?.key) return
        current = m
        infoJob?.cancel()
        val d = Repo.infoCached(m)
        show(m, d)
        if (d == null) infoJob = a.scope.launch { delay(450); val got = Repo.info(m); if (current?.key == m.key) show(m, got) }
    }

    private fun show(m: Item, d: Details?) {
        tag.text = if (kind == Kind.MOVIE) "MOVIE" else "SERIES"
        title.text = d?.title ?: m.name
        meta.text = d?.meta?.ifBlank { null } ?: m.group
        plot.text = d?.plot ?: ""
        updateButtons()
        if (d != null) art.load(a.scope, listOf(d.backdrop, d.poster, m.logo))
    }

    private fun updateButtons() {
        val m = current ?: return
        play.text = when {
            kind == Kind.SERIES && m.url == null -> if (Prefs.lastEpisode(m.key).isBlank()) "See episodes" else "Continue"
            Prefs.position(m.key) > 0 -> "Resume"
            else -> "Play"
        }
        favButton(fav, m, "My list")
    }

    private fun hide(n: String, i: Int) {
        if (i == 0) return
        a.hideCategory(kind, n)
        wanted = chipAd.items.getOrNull(i + 1) ?: chipAd.items.getOrNull(i - 1) ?: ALL
        rebuild()
        chips.focusAt(chipAd.selected)
    }

    override fun resume() {
        updateButtons()
        gridAd.items.indices.let { if (gridPos in it) star(gridPos) }
        // back from a movie: keep the same poster highlighted
        if (grid.hasFocus()) grid.focusAt(gridPos)
    }

    override fun enter() { if (play.visibility == View.VISIBLE) play.requestFocus() else browse.requestFocus() }

    override fun back(): Boolean {
        if (grid.hasFocus() && gridPos >= 7) { grid.focusAt(0); return true }   // long lists: first back to the top
        return false
    }

    override fun key(code: Int, focused: View): Boolean {
        val inChips = chips.contains(focused) || focused === browse
        when (code) {
            KeyEvent.KEYCODE_DPAD_DOWN -> {
                if (focused === play || focused === fav) { chips.focusAt(chipAd.selected.coerceAtLeast(0)); return true }
                if (inChips) { if (gridAd.items.isNotEmpty()) grid.focusAt(gridPos); return true }
            }
            KeyEvent.KEYCODE_DPAD_UP -> {
                if (inChips && play.visibility == View.VISIBLE) { play.requestFocus(); return true }
                if (grid.contains(focused) && grid.focusedPos() in 0..6) { chips.focusAt(chipAd.selected.coerceAtLeast(0)); return true }
            }
            KeyEvent.KEYCODE_DPAD_LEFT -> if (chips.contains(focused) && chips.focusedPos() == 0) { browse.requestFocus(); return true }
            KeyEvent.KEYCODE_DPAD_RIGHT -> if (focused === browse) {
                chips.focusAt((chips.layoutManager as LinearLayoutManager).findFirstCompletelyVisibleItemPosition().coerceAtLeast(0)); return true
            }
        }
        return false
    }

    companion object { private const val ALL = "All" }
}

// ------------------------------------------------------------------ Favorites and Search

/** Tabs over one grid: channels as cards, movies and series as posters. */
class GridPage(a: MainActivity, v: View, private val searching: Boolean) : Page(a, v) {
    private class Tab(val name: String, val items: List<Item>, val live: Boolean)

    private val field: EditText = id(R.id.search)
    private val chips: RecyclerView = id(R.id.chips)
    private val grid: RecyclerView = id(R.id.grid)
    private val empty: TextView = id(R.id.empty)
    private var tabs: List<Tab> = emptyList()
    private var job: Job? = null
    private var pos = 0

    private val chipAd: Cards<Tab> = Cards<Tab>(R.layout.item_chip, bind = { v, t, _ -> (v as TextView).text = "${t.name}  ·  ${num(t.items.size)}" }, onClick = { _, i -> choose(i) })
    private val liveAd: Cards<Item> = Cards<Item>(R.layout.item_channel, bind = { v, c, _ ->
        bindArt(v.findViewById(R.id.img), null, c.logo, c.name)
        v.findViewById<TextView>(R.id.name).text = c.name
        v.findViewById<View>(R.id.star).show(Prefs.isFav(c.key))
    }, onClick = { c, _ -> click(c) }, onLong = { c, _ -> if (c.kind == Kind.LIVE) a.channelMenu(c) { reload() } else { a.toggleFav(c); reload() } }, onFocus = { _, i -> pos = i })
    private val postAd: Cards<Item> = Cards<Item>(R.layout.item_vposter, bind = { v, m, _ ->
        bindArt(v.findViewById(R.id.img), v.findViewById(R.id.name), m.logo, m.name)
        v.findViewById<View>(R.id.star).show(Prefs.isFav(m.key))
        v.contentDescription = m.name
    }, onClick = { m, _ -> click(m) }, onLong = { m, _ -> a.toggleFav(m); reload() }, onFocus = { _, i -> pos = i })

    init {
        row(chips, chipAd)
        grid.itemAnimator = null
        field.show(searching)
        id<View>(R.id.pageTitle).show(!searching)
        field.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun afterTextChanged(s: Editable?) { find(350) }
        })
    }

    private fun click(i: Item) {
        if (i.kind == Kind.LIVE) a.playLive(tabs.getOrNull(chipAd.selected)?.items?.filter { it.kind == Kind.LIVE } ?: listOf(i), i) else a.openDetail(i)
    }

    override fun open(fresh: Boolean) { if (searching) find(0) else favorites() }
    override fun resume() = if (searching) reload() else favorites()
    private fun reload() { if (searching) find(0) else favorites() }

    private fun favorites() {
        val f = Prefs.favorites()
        val recent = Prefs.recent().mapNotNull { Repo.byKey(it) }.filter { !Prefs.isHidden(it) }
        put(listOf(Tab("Channels", Repo.live.filter { it.key in f }, true), Tab("Movies", Repo.movies.filter { it.key in f }, false),
            Tab("Series", Repo.series.filter { it.key in f }, false),
            Tab("Recent channels", recent.filter { it.kind == Kind.LIVE }, true), Tab("Recent movies & series", recent.filter { it.kind != Kind.LIVE }, false)))
    }

    private fun find(wait: Long) {
        job?.cancel()
        val q = field.text.toString().trim()
        if (q.length < 2) { put(emptyList()); empty.text = "Type at least 2 letters to search channels, movies and series"; return }
        job = a.scope.launch {
            delay(wait)
            val found = withContext(Dispatchers.Default) {
                listOf(Repo.live, Repo.movies, Repo.series).map { l -> l.asSequence().filter { it.name.contains(q, true) && !Prefs.isHidden(it) }.take(300).toList() }
            }
            put(listOf(Tab("Channels", found[0], true), Tab("Movies", found[1], false), Tab("Series", found[2], false)))
        }
    }

    private fun put(t: List<Tab>) {
        val keep = tabs.getOrNull(chipAd.selected)?.name
        val inGrid = grid.hasFocus(); val inChips = chips.hasFocus(); val at = pos
        tabs = t
        chipAd.items = t
        chips.show(t.isNotEmpty())
        val i = t.indexOfFirst { it.name == keep && it.items.isNotEmpty() }.takeIf { it >= 0 } ?: t.indexOfFirst { it.items.isNotEmpty() }.coerceAtLeast(0)
        choose(i)
        val n = grid.adapter?.itemCount ?: 0
        if (inGrid && n > 0) grid.focusAt(at.coerceIn(0, n - 1)) else if (inGrid || inChips) { if (t.isEmpty()) field.requestFocus() else chips.focusAt(i) }
    }

    private fun choose(i: Int) {
        val t = tabs.getOrNull(i)
        chipAd.selected = i
        pos = 0
        val ad = if (t == null || t.live) liveAd else postAd
        val span = if (ad === liveAd) 4 else 7
        if (grid.adapter !== ad || grid.layoutManager == null) { grid.layoutManager = GridLayoutManager(a, span); grid.adapter = ad }
        ad.items = t?.items ?: emptyList()
        grid.scrollToPosition(0)
        empty.show(ad.items.isEmpty())
        empty.text = if (searching) "Nothing found" else "Nothing here yet.\nHold OK on any channel, movie or series to add it."
    }

    override fun enter() {
        if (searching) { field.requestFocus(); return }
        if ((grid.adapter?.itemCount ?: 0) > 0) grid.focusAt(0) else chips.focusAt(chipAd.selected.coerceAtLeast(0))
    }

    override fun key(code: Int, focused: View): Boolean {
        val n = grid.adapter?.itemCount ?: 0
        val span = (grid.layoutManager as? GridLayoutManager)?.spanCount ?: 1
        when (code) {
            KeyEvent.KEYCODE_DPAD_DOWN -> {
                if (focused === field) { if (tabs.isNotEmpty()) chips.focusAt(chipAd.selected.coerceAtLeast(0)); return true }
                if (chips.contains(focused)) { if (n > 0) grid.focusAt(pos.coerceIn(0, n - 1)); return true }
            }
            KeyEvent.KEYCODE_DPAD_UP -> {
                if (grid.contains(focused) && grid.focusedPos() in 0 until span) { chips.focusAt(chipAd.selected.coerceAtLeast(0)); return true }
                if (chips.contains(focused) && searching) { field.requestFocus(); return true }
            }
        }
        return false
    }
}

// ------------------------------------------------------------------ Settings

class SettingsPage(a: MainActivity, v: View) : Page(a, v) {
    override fun open(fresh: Boolean) = a.updateSettings()
    override fun enter() { view.findViewById<View>(if (a.loadFailed) R.id.btnReload else R.id.btnUpdate).requestFocus() }
}
