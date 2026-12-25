package com.richpproductions.tv

import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.drawable.BitmapDrawable
import android.util.AttributeSet
import android.view.Gravity
import android.view.KeyEvent
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import coil.imageLoader
import coil.request.ImageRequest
import coil.request.SuccessResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

enum class Section { HOME, LIVE, MOVIES, SERIES, GUIDE, FAVS, SEARCH, SETTINGS }

fun View.dp(v: Int): Int = (v * resources.displayMetrics.density + 0.5f).toInt()
fun View.show(on: Boolean) { visibility = if (on) View.VISIBLE else View.GONE }
fun View.contains(v: View?): Boolean {
    var p: Any? = v
    while (p is View) { if (p === this) return true; p = p.parent }
    return false
}

/** "8:15 PM" from unix seconds. */
fun clock(sec: Long): String = SimpleDateFormat("h:mm a", Locale.US).format(Date(sec * 1000))

fun leftText(ms: Long): String {
    val m = ((ms + 59_999) / 60_000).coerceAtLeast(1)
    return if (m >= 60) "${m / 60}h ${m % 60}m left" else "${m}m left"
}

/** The screens are drawn for a 540-high canvas (any TV). Phones and odd sizes are scaled to match. */
fun fitScreen(base: Context): Configuration? {
    val dm = base.resources.displayMetrics
    val want = minOf(dm.widthPixels, dm.heightPixels) / 540f * 160f
    val cfg = base.resources.configuration
    if (want < 80 || (kotlin.math.abs(want - cfg.densityDpi) / want < 0.08f && cfg.fontScale <= 1.1f)) return null
    return Configuration().apply { densityDpi = want.toInt(); fontScale = minOf(cfg.fontScale, 1.1f) }
}

/** Highlight row [pos] as soon as it is on screen (lists draw their rows a moment after they change). */
fun RecyclerView.focusAt(pos: Int, tries: Int = 14) {
    if (pos < 0 || pos >= (adapter?.itemCount ?: 0)) return
    if (tries == 14) scrollToPosition(pos)
    val v = if (hasPendingAdapterUpdates() || isLayoutRequested) null else layoutManager?.findViewByPosition(pos)
    if (v != null) { v.requestFocus(); return }
    if (tries > 0) postDelayed({ if (isShown) focusAt(pos, tries - 1) }, 16)
}

fun RecyclerView.focusedPos(): Int = focusedChild?.let { getChildAdapterPosition(it) } ?: RecyclerView.NO_POSITION

val DIRS = mapOf(KeyEvent.KEYCODE_DPAD_UP to View.FOCUS_UP, KeyEvent.KEYCODE_DPAD_DOWN to View.FOCUS_DOWN,
    KeyEvent.KEYCODE_DPAD_LEFT to View.FOCUS_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT to View.FOCUS_RIGHT)

/** At the end of a row or list the highlight stops instead of jumping somewhere unrelated. */
fun stayInList(f: View, dir: Int): Boolean {
    var p: Any? = f.parent
    while (p is View && p !is RecyclerView) p = p.parent
    val rv = p as? RecyclerView ?: return false
    val lm = rv.layoutManager as? LinearLayoutManager ?: return false
    val along = if (lm.orientation == RecyclerView.HORIZONTAL) dir == View.FOCUS_LEFT || dir == View.FOCUS_RIGHT
                else dir == View.FOCUS_DOWN || lm is GridLayoutManager && dir != View.FOCUS_UP
    if (!along) return false
    val next = f.focusSearch(dir)
    if (next != null && rv.contains(next)) next.requestFocus()
    return true
}

/** Hold OK on a channel. */
fun Context.channelDialog(item: Item, fav: () -> Unit, multi: () -> Unit, hid: () -> Unit) {
    val first = if (Prefs.isFav(item.key)) "Remove from Favorites" else "Add to Favorites"
    AlertDialog.Builder(this).setTitle(item.name).setItems(arrayOf(first, "Watch in multi-screen", "Hide this channel")) { _, w ->
        when (w) {
            0 -> {
                val on = Prefs.toggleFav(item.key)
                Toast.makeText(this, if (on) "★ Added to Favorites" else "Removed from Favorites", Toast.LENGTH_SHORT).show()
                fav()
            }
            1 -> multi()
            else -> {
                Prefs.hideChannel(item.key)
                Toast.makeText(this, "Hid \"${item.name}\". Undo in Settings → Choose categories.", Toast.LENGTH_LONG).show()
                hid()
            }
        }
    }.show()
}

/** One adapter for every row, list and grid. */
class Cards<T>(
    private val layout: Int,
    private val bind: (View, T, Int) -> Unit,
    private val onClick: (T, Int) -> Unit = { _, _ -> },
    private val onLong: ((T, Int) -> Unit)? = null,
    private val onFocus: ((T, Int) -> Unit)? = null
) : RecyclerView.Adapter<Cards.VH>() {
    class VH(v: View) : RecyclerView.ViewHolder(v)

    var items: List<T> = emptyList()
        set(v) { field = v; notifyDataSetChanged() }
    /** The chosen row (cyan), separate from the highlight. */
    var selected = -1
        set(v) {
            val old = field
            field = v
            if (old != v) { if (old in items.indices) notifyItemChanged(old, "sel"); if (v in items.indices) notifyItemChanged(v, "sel") }
        }

    override fun getItemCount() = items.size

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
        val v = LayoutInflater.from(parent.context).inflate(layout, parent, false)
        val h = VH(v)
        fun at(f: (T, Int) -> Unit) { val p = h.bindingAdapterPosition; items.getOrNull(p)?.let { f(it, p) } }
        v.setOnClickListener { at(onClick) }
        if (onLong != null) v.setOnLongClickListener { at(onLong); true }
        v.setOnFocusChangeListener { _, f -> if (f && onFocus != null) at(onFocus) }
        return h
    }

    override fun onBindViewHolder(h: VH, position: Int) {
        h.itemView.isSelected = position == selected
        bind(h.itemView, items[position], position)
    }

    override fun onBindViewHolder(h: VH, position: Int, payloads: MutableList<Any>) {
        if (payloads.isEmpty()) onBindViewHolder(h, position) else h.itemView.isSelected = position == selected
    }
}

/** Logo, tabs, search and profile. The underline marks the open page; the white ring is the remote. */
class TopBar @JvmOverloads constructor(context: Context, attrs: AttributeSet? = null) : LinearLayout(context, attrs) {
    private val tabs = LinkedHashMap<Section, View>()
    var onPick: (Section) -> Unit = {}
    var active: Section = Section.HOME
        set(v) {
            field = v
            for ((s, t) in tabs) {
                t.isSelected = s == v
                t.findViewById<View>(R.id.underline)?.visibility = if (s == v) View.VISIBLE else View.INVISIBLE
            }
        }

    init {
        LayoutInflater.from(context).inflate(R.layout.top_bar, this, true)
        gravity = Gravity.CENTER_VERTICAL
        for ((s, id) in listOf(Section.HOME to R.id.tabHome, Section.LIVE to R.id.tabLive, Section.MOVIES to R.id.tabMovies,
            Section.SERIES to R.id.tabSeries, Section.GUIDE to R.id.tabGuide, Section.FAVS to R.id.tabFavs,
            Section.SEARCH to R.id.tabSearch, Section.SETTINGS to R.id.tabProfile)) {
            val v = findViewById<View>(id)
            tabs[s] = v
            v.setOnClickListener { onPick(s) }
        }
        val names = mapOf(R.id.tabHome to "Home", R.id.tabLive to "Live TV", R.id.tabMovies to "Movies",
            R.id.tabSeries to "Series", R.id.tabGuide to "TV Guide", R.id.tabFavs to "Favorites")
        for ((id, n) in names) findViewById<View>(id).findViewById<TextView>(R.id.tabText).text = n
        active = Section.HOME
    }

    fun focusActive() { tabs[active]?.requestFocus() }

    /** From a page that is its own screen, go back to the main one with [s] open. */
    fun openInMain(from: Context, s: Section) {
        from.startActivity(Intent(from, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP).putExtra("section", s.name))
    }

    /** Up from the page always lands on the open tab, and Down from the tabs always lands on the page's main button. */
    fun handleKey(e: KeyEvent, focused: View?, enterPage: () -> Unit): Boolean {
        if (e.action != KeyEvent.ACTION_DOWN || focused == null) return false
        if (e.keyCode == KeyEvent.KEYCODE_DPAD_DOWN && contains(focused)) { enterPage(); return true }
        if (contains(focused) && (e.keyCode == KeyEvent.KEYCODE_DPAD_LEFT || e.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT)) {
            // stop at the ends instead of dropping into the page
            focused.focusSearch(DIRS[e.keyCode]!!)?.takeIf { contains(it) }?.requestFocus()
            return true
        }
        if (e.keyCode == KeyEvent.KEYCODE_DPAD_UP && !contains(focused)) {
            val next = focused.focusSearch(View.FOCUS_UP)
            if (next == null || contains(next)) { if (e.repeatCount == 0) focusActive(); return true }
        }
        return false
    }
}

/** Big picture behind the title: a wide photo fills it; a poster or logo sits on a soft blur of itself. */
class HeroArt @JvmOverloads constructor(context: Context, attrs: AttributeSet? = null) : FrameLayout(context, attrs) {
    private val back = ImageView(context).apply { scaleType = ImageView.ScaleType.CENTER_CROP }
    private val front = ImageView(context).apply { scaleType = ImageView.ScaleType.FIT_CENTER }
    /** The picture before, fading away over the new one. */
    private val old = ImageView(context).apply { scaleType = ImageView.ScaleType.CENTER_CROP }
    private var job: Job? = null
    private var shown: String? = null

    init {
        addView(back, LayoutParams(-1, -1))
        addView(front, LayoutParams(-1, -1).apply { setMargins(dp(150), dp(14), dp(24), dp(26)) })
        addView(old, LayoutParams(-1, -1))
        addView(View(context).apply { setBackgroundResource(R.drawable.shade_left) }, LayoutParams(-1, -1))
        addView(View(context).apply { setBackgroundResource(R.drawable.shade_bottom) }, LayoutParams(-1, dp(110), Gravity.BOTTOM))
    }

    /** Shows the first of [urls] that loads. [logo] pictures are kept small instead of filling the space. */
    fun load(scope: CoroutineScope, urls: List<String?>, logo: Boolean = false) {
        val list = urls.filter { !it.isNullOrBlank() }.map { it!! }.distinct()
        val id = list.firstOrNull()
        if (id != null && id == shown) return
        job?.cancel()
        shown = id
        job = scope.launch {
            for (u in list) {
                val bmp = fetch(u) ?: continue
                val wide = !logo && bmp.width > bmp.height * 1.25f && bmp.width >= 400
                val soft = if (wide) null else withContext(Dispatchers.Default) { LoadingShow.blurred(bmp) }
                put(bmp, soft, logo)
                return@launch
            }
            shown = null
            back.setImageDrawable(null); front.setImageDrawable(null)
        }
    }

    private suspend fun fetch(u: String): Bitmap? {
        val r = context.imageLoader.execute(ImageRequest.Builder(context).data(u).size(1280, 720).allowHardware(false).build())
        return ((r as? SuccessResult)?.drawable as? BitmapDrawable)?.bitmap
    }

    /** Download a picture ahead of time. False when it can't be shown. */
    suspend fun prepare(u: String?): Boolean = !u.isNullOrBlank() && fetch(u) != null

    private fun put(bmp: Bitmap, soft: Bitmap?, logo: Boolean) {
        old.animate().cancel()
        old.setImageDrawable(back.drawable)
        old.alpha = back.alpha
        old.animate().alpha(0f).setDuration(600).withEndAction { old.setImageDrawable(null) }.start()
        front.alpha = 0f
        front.animate().alpha(1f).setDuration(600).start()
        back.setImageBitmap(soft ?: bmp)
        back.alpha = if (soft == null) 1f else 0.5f
        front.setImageBitmap(if (soft == null) null else bmp)
        (front.layoutParams as LayoutParams).let {
            val v = if (logo) dp(70) else dp(14)
            it.topMargin = v; it.bottomMargin = if (logo) dp(80) else dp(26)
        }
        front.requestLayout()
    }
}

/** Rounds the corners of whatever is inside. */
class RoundBox @JvmOverloads constructor(context: Context, attrs: AttributeSet? = null) : FrameLayout(context, attrs) {
    init { setBackgroundResource(R.drawable.rounded_card); clipToOutline = true }
}
fun android.app.Activity.focusedView(): View? = currentFocus ?: window.decorView.findFocus()
