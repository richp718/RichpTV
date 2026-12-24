package com.richpproductions.tv

import android.content.Intent
import android.os.Bundle
import android.text.TextUtils
import android.view.Gravity
import android.view.KeyEvent
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AlertDialog
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import coil.load
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.Calendar

/** TV guide: channels down the side, two hours across, every programme its own button.
 *  OK on something that is on now previews it, OK again opens it full screen. Hold OK: favorite, multi-screen, hide. */
class GuideActivity : BrowseActivity() {

    /** What a cell in the grid stands for. [e] is null when the guide has nothing for the channel. */
    private class Cell(val row: Int, val ch: Item, val e: EpgEntry?)

    private lateinit var topBar: TopBar
    private lateinit var rows: RecyclerView
    private lateinit var btnWatch: Button
    private lateinit var btnCat: Button
    private lateinit var btnDay: Button
    private lateinit var preview: Preview
    private lateinit var park: View
    private val rowAdapter = RowAdapter()

    private var channels: List<Item> = emptyList()
    private var groups: List<Pair<String, Int>> = emptyList()
    private var group: String? = null          // null = all channels
    private var base = 0L                      // the half hour we are in now (unix seconds)
    private var winStart = 0L                  // left edge of the grid
    private var anchor = 0L                    // the time the highlight is on, kept while moving up and down
    private var current: Cell? = null
    private var pxPerMin = 1f
    private var artJob: Job? = null
    private var stopped = false

    private fun now() = System.currentTimeMillis() / 1000
    private fun halfHour(t: Long) = t - t % 1800
    private val winEnd get() = winStart + WINDOW * 60

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Prefs.init(this)
        if (!Repo.isLoaded) { finish(); return }
        setContentView(R.layout.activity_guide)
        topBar = findViewById(R.id.topBar)
        rows = findViewById(R.id.rows)
        btnWatch = findViewById(R.id.btnWatch)
        btnCat = findViewById(R.id.btnCat)
        btnDay = findViewById(R.id.btnDay)
        park = findViewById(R.id.park)
        preview = Preview(findViewById(R.id.preview), findViewById(R.id.previewHint), "OK to preview", findViewById(R.id.previewLogo))
        topBar.active = Section.GUIDE
        topBar.onPick = { s -> if (s == Section.GUIDE) enter() else topBar.openInMain(this, s) }

        base = halfHour(now())
        winStart = base
        anchor = now()
        val w = resources.displayMetrics.widthPixels - rows.dp(LEFT) - rows.dp(12)
        pxPerMin = w / WINDOW.toFloat()

        rows.layoutManager = LinearLayoutManager(this)
        rows.itemAnimator = null
        rows.adapter = rowAdapter

        btnWatch.setOnClickListener { current?.let { fullScreen(it.ch) } }
        btnCat.setOnClickListener { pickCategory() }
        btnDay.setOnClickListener { pickTime() }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() { if (topBar.hasFocus()) finish() else topBar.focusActive() }
        })

        groups = Repo.groups(Repo.visible(Repo.live))
        group = groups.firstOrNull()?.first
        showChannels()
        header()
        enter()
        lifecycleScope.launch { while (true) { delay(15_000); tick() } }
    }

    // ---------------- time ----------------

    private fun header() {
        val box = findViewById<FrameLayout>(R.id.timeHeader)
        box.removeAllViews()
        for (m in 0 until WINDOW step 30) {
            val tv = androidx.appcompat.widget.AppCompatTextView(this)
            tv.text = clock(winStart + m * 60)
            tv.textSize = 15.5f
            tv.setTypeface(tv.typeface, android.graphics.Typeface.BOLD)
            tv.setTextColor(ContextCompat.getColor(this, R.color.text))
            tv.gravity = Gravity.CENTER_VERTICAL
            box.addView(tv, FrameLayout.LayoutParams(-2, -1).apply { leftMargin = (m * pxPerMin).toInt() + box.dp(10) })
            if (m > 0) box.addView(View(this).apply { setBackgroundResource(R.color.line) },
                FrameLayout.LayoutParams(box.dp(1), box.dp(20), Gravity.CENTER_VERTICAL).apply { leftMargin = (m * pxPerMin).toInt() })
        }
        val day = Calendar.getInstance()
        val shown = Calendar.getInstance().apply { timeInMillis = winStart * 1000 }
        btnDay.text = if (day.get(Calendar.DAY_OF_YEAR) == shown.get(Calendar.DAY_OF_YEAR)) "Today" else "Tomorrow"
        placeLine()
    }

    private fun placeLine() {
        val n = now()
        val on = n in winStart until winEnd && channels.isNotEmpty()
        val x = rows.dp(LEFT) + (n - winStart) / 60f * pxPerMin
        findViewById<View>(R.id.nowLine).apply { show(on); translationX = x - dp(1) }
        findViewById<TextView>(R.id.nowTime).apply {
            show(on)
            text = clock(n)
            measure(0, 0)
            translationX = (x - measuredWidth / 2f).coerceAtLeast(rows.dp(LEFT).toFloat())
        }
    }

    /** Every few seconds: move the line, and roll the grid on when a new half hour starts. */
    private fun tick() {
        val b = halfHour(now())
        if (b != base) {
            val following = winStart == base
            base = b
            if (following || winStart < base) moveTo(base, maxOf(anchor, now()))
        }
        placeLine()
        current?.let { if (it.e != null) showInfo(it) }
    }

    private fun moveTo(start: Long, at: Long) {
        winStart = maxOf(start, base)
        anchor = at
        header()
        for (i in 0 until rows.childCount) (rows.getChildViewHolder(rows.getChildAt(i)) as RowAdapter.VH).let { rowAdapter.fill(it) }
        // rows waiting just off the screen were drawn for the old time
        val first = (rows.layoutManager as LinearLayoutManager).findFirstVisibleItemPosition()
        val last = (rows.layoutManager as LinearLayoutManager).findLastVisibleItemPosition()
        if (first > 0) rowAdapter.notifyItemRangeChanged(0, first)
        if (last in 0 until channels.size - 1) rowAdapter.notifyItemRangeChanged(last + 1, channels.size - last - 1)
    }

    private fun pickTime() {
        val times = listOf(base) + (1..11).map { base + it * 7200L }
        val today = Calendar.getInstance().get(Calendar.DAY_OF_YEAR)
        val names = times.mapIndexed { i, t ->
            val c = Calendar.getInstance().apply { timeInMillis = t * 1000 }
            if (i == 0) "Now" else (if (c.get(Calendar.DAY_OF_YEAR) == today) "Today  " else "Tomorrow  ") + clock(t)
        }
        AlertDialog.Builder(this).setTitle("Jump to").setItems(names.toTypedArray()) { _, i ->
            moveTo(times[i], if (i == 0) now() else times[i])
            focusCell((rows.layoutManager as LinearLayoutManager).findFirstCompletelyVisibleItemPosition().coerceAtLeast(0))
        }.show()
    }

    // ---------------- channels ----------------

    private fun pickCategory() {
        val live = Repo.visible(Repo.live)
        val favs = Prefs.favorites()
        val names = listOf("All channels  (${num(live.size)})", "Favorites  (${num(live.count { it.key in favs })})") +
            groups.map { "${it.first}  (${num(it.second)})" }
        AlertDialog.Builder(this).setTitle("Choose a category").setItems(names.toTypedArray()) { _, i ->
            group = when (i) { 0 -> null; 1 -> FAVS; else -> groups[i - 2].first }
            showChannels()
            enter()
        }.show()
    }

    private fun showChannels() {
        val live = Repo.visible(Repo.live)
        channels = when (val g = group) {
            null -> live
            FAVS -> Prefs.favorites().let { f -> live.filter { it.key in f } }
            else -> live.filter { it.group == g }
        }
        btnCat.text = when (group) { null -> "All channels"; FAVS -> "Favorites"; else -> group }
        rowAdapter.notifyDataSetChanged()
        rows.scrollToPosition(0)
        current = null
        findViewById<TextView>(R.id.status).apply {
            show(channels.isEmpty() || !Repo.hasGuide)
            text = if (channels.isEmpty()) (if (group == FAVS) "No favorite channels yet." else "No live channels to show.")
                else "Your playlist didn't include a TV guide. You can add a TV guide link in Settings → Change playlist."
        }
        val first = channels.firstOrNull()
        if (first != null) showInfo(Cell(0, first, null)) else {
            findViewById<TextView>(R.id.infoTitle).text = "Nothing here"
            findViewById<TextView>(R.id.infoChannel).text = ""
            findViewById<TextView>(R.id.infoTime).text = ""
            findViewById<TextView>(R.id.infoDesc).text = ""
            findViewById<View>(R.id.infoLive).show(false)
            btnWatch.visibility = View.INVISIBLE
        }
        placeLine()
    }

    private fun showInfo(c: Cell) {
        val same = current?.ch?.key == c.ch.key && current?.e == c.e
        current = c
        val e = c.e
        val live = e == null || now() in e.start until e.end
        findViewById<TextView>(R.id.infoTitle).text = e?.title?.ifBlank { null } ?: c.ch.name
        findViewById<TextView>(R.id.infoChannel).text = if (e == null) c.ch.group else c.ch.name
        findViewById<View>(R.id.infoLive).show(e != null && live)
        findViewById<TextView>(R.id.infoTime).text =
            if (e == null) (if (Repo.hasGuide) "No schedule for this channel" else "") else "${clock(e.start)} – ${clock(e.end)}"
        findViewById<TextView>(R.id.infoDesc).text = e?.desc ?: ""
        btnWatch.visibility = if (live) View.VISIBLE else View.INVISIBLE
        preview.mark(c.ch)
        if (same) return
        artJob?.cancel()
        artJob = lifecycleScope.launch { delay(200); findViewById<ImageView>(R.id.previewLogo).load(e?.icon ?: c.ch.logo) }
    }

    private fun click(c: Cell) {
        val e = c.e
        if (e != null && now() !in e.start until e.end) {
            Toast.makeText(this, if (e.start > now()) "Starts at ${clock(e.start)}" else "This has ended", Toast.LENGTH_SHORT).show()
            return
        }
        if (preview.key == c.ch.key) fullScreen(c.ch) else preview.start(c.ch)
    }

    private fun menu(c: Cell) = channelDialog(c.ch, fav = {}, multi = {
        preview.stop()
        startActivity(Intent(this, MultiActivity::class.java).putExtra("add", c.ch.key))
    }, hid = {
        if (preview.key == c.ch.key) preview.stop()
        groups = Repo.groups(Repo.visible(Repo.live))
        if (group != null && group != FAVS && groups.none { it.first == group }) group = groups.firstOrNull()?.first
        showChannels()
        if (channels.isEmpty()) btnCat.requestFocus() else focusCell(c.row.coerceAtMost(channels.size - 1))
    })

    private fun fullScreen(ch: Item) {
        val i = channels.indexOfFirst { it.key == ch.key }
        if (i < 0) return
        preview.handOver(ch)
        Repo.lastOpenedKey = ch.key
        Repo.queue = channels
        startActivity(Intent(this, PlayerActivity::class.java).putExtra("index", i))
    }

    override fun onStop() {
        stopped = true
        if (::preview.isInitialized) preview.stop()
        super.onStop()
    }

    override fun onResume() {
        super.onResume()
        val was = stopped
        stopped = false
        if (!was || fromSaver || channels.isEmpty()) return
        tick()
        // the player may have moved to another channel
        val i = channels.indexOfFirst { it.key == Repo.lastOpenedKey }
        if (i >= 0 && rows.hasFocus()) focusCell(i)
    }

    // ---------------- moving around ----------------

    private fun enter() {
        if (channels.isEmpty()) { btnCat.requestFocus(); return }
        focusCell((current?.row ?: 0).coerceIn(0, channels.size - 1))
    }

    /** Highlight the programme of row [pos] at the anchor time, as soon as the row is on screen. */
    private fun focusCell(pos: Int, tries: Int = 14) {
        if (pos !in channels.indices) return
        if (tries == 14) (rows.layoutManager as LinearLayoutManager).let {
            if (pos !in it.findFirstCompletelyVisibleItemPosition()..it.findLastCompletelyVisibleItemPosition()) rows.scrollToPosition(pos)
        }
        val v = if (rows.hasPendingAdapterUpdates() || rows.isLayoutRequested) null else rows.layoutManager?.findViewByPosition(pos)
        val c = v?.let { cellAt(it.findViewById(R.id.timeline)) }
        if (c != null) { c.requestFocus(); return }
        if (tries > 0) rows.postDelayed({ if (!isFinishing) focusCell(pos, tries - 1) }, 16)
    }

    private fun cellAt(line: ViewGroup): View? {
        var best: View? = null
        var off = Long.MAX_VALUE
        for (i in 0 until line.childCount) {
            val v = line.getChildAt(i)
            val e = (v.tag as? Cell)?.e
            val d = if (e == null) 0L else if (anchor < e.start) e.start - anchor else if (anchor >= e.end) anchor - e.end + 1 else 0L
            if (d < off) { off = d; best = v }
        }
        return best
    }

    private fun timeOf(e: EpgEntry): Long = if (now() in e.start until e.end && now() >= winStart) now() else maxOf(e.start, winStart)

    private fun sideways(c: Cell, right: Boolean) {
        val e = c.e
        if (e == null) { if (!right) btnDay.requestFocus(); return }
        val list = Repo.epgCached(c.ch) ?: return
        val to = if (right) list.firstOrNull { it.start >= e.end } else list.lastOrNull { it.end <= e.start && it.end > base }
        if (to == null) {
            if (!right) { if (winStart > base) { moveTo(base, now()); focusCell(c.row) } else btnDay.requestFocus() }
            return
        }
        if (right && to.start > winEnd - 900) moveTo(halfHour(to.start) - 1800, to.start)
        else if (!right && to.end <= winStart + 300 || !right && to.start < winStart && winStart > base) moveTo(halfHour(to.start), to.start)
        anchor = timeOf(to)
        focusCell(c.row)
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val f = focusedView()
        if (event.action == KeyEvent.ACTION_DOWN && f != null && event.keyCode in DIRS) {
            onUserInteraction()
            val c = f.tag as? Cell
            when (event.keyCode) {
                KeyEvent.KEYCODE_DPAD_DOWN -> {
                    if (c != null) { focusCell(c.row + 1); return true }
                    if (f === btnWatch) { btnCat.requestFocus(); return true }
                    if (f === btnCat || f === btnDay) { if (channels.isNotEmpty()) enter(); return true }
                }
                KeyEvent.KEYCODE_DPAD_UP -> {
                    if (c != null) { if (c.row > 0) focusCell(c.row - 1) else if (btnWatch.visibility == View.VISIBLE) btnWatch.requestFocus() else btnCat.requestFocus(); return true }
                    if (f === btnCat && btnWatch.visibility == View.VISIBLE) { btnWatch.requestFocus(); return true }
                    if (f === btnDay) { btnCat.requestFocus(); return true }
                }
                KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent.KEYCODE_DPAD_LEFT -> {
                    val right = event.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT
                    if (c != null) { sideways(c, right); return true }
                    if (f === btnDay && right) { if (channels.isNotEmpty()) enter(); return true }
                    if (!topBar.contains(f)) return true
                }
            }
            if (topBar.handleKey(event, f) { enter() }) return true
        }
        return super.dispatchKeyEvent(event)
    }

    // ---------------- rows ----------------

    inner class RowAdapter : RecyclerView.Adapter<RowAdapter.VH>() {
        inner class VH(v: View) : RecyclerView.ViewHolder(v) {
            val img: ImageView = v.findViewById(R.id.img)
            val name: TextView = v.findViewById(R.id.name)
            val timeline: FrameLayout = v.findViewById(R.id.timeline)
            var ch: Item? = null
            var row = 0
        }

        override fun getItemCount() = channels.size

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) =
            VH(LayoutInflater.from(parent.context).inflate(R.layout.item_guide_row, parent, false))

        override fun onBindViewHolder(h: VH, position: Int) {
            val ch = channels[position]
            h.ch = ch
            h.row = position
            bindArt(h.img, h.name, ch.logo, ch.name)
            fill(h)
            if (Repo.hasGuide) lifecycleScope.launch {
                val had = Repo.epgCached(ch)
                val got = Repo.epg(ch)
                if (h.ch?.key == ch.key && got !== had) fill(h)
            }
        }

        /** Draw the row's programmes for the hours on screen, keeping the highlight if it was in this row. */
        fun fill(h: VH) {
            val ch = h.ch ?: return
            val focused = h.timeline.hasFocus()
            if (focused) { park.isFocusable = true; park.requestFocus() }
            h.timeline.removeAllViews()
            val known = Repo.epgCached(ch)
            for (e in known ?: emptyList()) {
                if (e.end <= winStart || e.start >= winEnd) continue
                val s = maxOf(e.start, winStart); val en = minOf(e.end, winEnd)
                val sub = e.desc.lineSequence().firstOrNull()?.trim()?.ifBlank { null } ?: "${clock(e.start)} – ${clock(e.end)}"
                add(h, Cell(h.row, ch, e), e.title.ifBlank { ch.name }, sub, (s - winStart) / 60f, (en - s) / 60f)
            }
            if (h.timeline.childCount == 0)
                add(h, Cell(h.row, ch, null), if (known == null && Repo.hasGuide) "Loading…" else "No schedule", if (known == null && Repo.hasGuide) "" else "You can still watch this channel", 0f, WINDOW.toFloat())
            if (focused) { cellAt(h.timeline)?.requestFocus(); park.isFocusable = false }
        }

        private fun add(h: VH, c: Cell, title: String, sub: String, fromMin: Float, mins: Float) {
            val box = LinearLayout(h.timeline.context)
            box.orientation = LinearLayout.VERTICAL
            box.gravity = Gravity.CENTER_VERTICAL
            box.tag = c
            box.isFocusable = true
            box.isClickable = true
            box.contentDescription = title
            val on = c.e != null && now() in c.e.start until c.e.end
            box.setBackgroundResource(if (on) R.drawable.cell_now_bg else R.drawable.cell_bg)
            val out = box.dp(2)
            val w = (mins * pxPerMin).toInt() + 2 * out
            box.setPadding(minOf(box.dp(13), w / 5), 0, minOf(box.dp(8), w / 6), 0)
            for ((i, t) in listOf(title, sub).withIndex()) if (t.isNotBlank()) box.addView(androidx.appcompat.widget.AppCompatTextView(box.context).apply {
                text = t
                setSingleLine()
                ellipsize = TextUtils.TruncateAt.END
                includeFontPadding = false
                textSize = if (i == 0) 14.5f else 11.5f
                if (i == 0) setTypeface(typeface, android.graphics.Typeface.BOLD) else setPadding(0, dp(3), 0, 0)
                setTextColor(ContextCompat.getColor(context, if (i == 0) R.color.text else R.color.soft))
            })
            box.setOnClickListener { click(c) }
            box.setOnLongClickListener { menu(c); true }
            box.setOnFocusChangeListener { _, f -> if (f) { if (c.e != null) anchor = anchor.coerceIn(maxOf(c.e.start, winStart), maxOf(c.e.start, winStart, c.e.end - 1)); showInfo(c) } }
            h.timeline.addView(box, FrameLayout.LayoutParams(w, -1).apply { leftMargin = (fromMin * pxPerMin).toInt() })
        }
    }

    companion object {
        private const val WINDOW = 120          // minutes across
        private const val LEFT = 158            // dp before the first minute
        private const val FAVS = "\u0000favorites"
    }
}
