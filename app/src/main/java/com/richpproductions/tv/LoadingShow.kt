package com.richpproductions.tv

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.animation.DecelerateInterpolator
import android.view.animation.LinearInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import coil.imageLoader
import coil.request.ImageRequest
import coil.request.SuccessResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** Movies and series picked for the loading screen, saved so they are there before the playlist is. */
object LoadingPicks {
    class Pick(val name: String, val url: String, val kind: Kind, val group: String)

    private const val COUNT = 40
    /** These are downloaded ahead so the next start has them right away. */
    private const val READY = 6
    /** Friends and family see this screen, so adult categories never show on it. */
    private val ADULT = Regex("adult|xxx|porn|erotic|18\\s*\\+|\\+\\s*18", RegexOption.IGNORE_CASE)

    private fun file(dir: File) = File(dir, "loading_picks.json")

    private fun allowed(kind: Kind, group: String, name: String) =
        group !in Prefs.hidden(kind) && !ADULT.containsMatchIn(group) && !name.contains("xxx", true)

    fun choose(): List<Pick> = (Repo.movies.asSequence() + Repo.series.asSequence())
        .filter { it.logo?.startsWith("http", true) == true && allowed(it.kind, it.group, it.name) }
        .toList().shuffled().distinctBy { it.logo }.take(COUNT)
        .map { Pick(it.name, it.logo!!, it.kind, it.group) }

    fun read(dir: File): List<Pick> = try {
        val o = JSONObject(file(dir).readText())
        if (o.getInt("id") != Repo.identity().hashCode()) emptyList()
        else {
            val a = o.getJSONArray("picks")
            (0 until a.length()).map { a.getJSONObject(it) }
                .map { Pick(it.getString("n"), it.getString("u"), Kind.valueOf(it.getString("k")), it.getString("g")) }
                .filter { allowed(it.kind, it.group, it.name) }
        }
    } catch (e: Exception) { emptyList() }

    /** Pick a fresh set for the next start. */
    suspend fun refresh(ctx: Context) = withContext(Dispatchers.IO) {
        try {
            val picks = choose()
            val a = JSONArray()
            for (p in picks) a.put(JSONObject().put("n", p.name).put("u", p.url).put("k", p.kind.name).put("g", p.group))
            file(ctx.filesDir).writeText(JSONObject().put("id", Repo.identity().hashCode()).put("picks", a).toString())
            for (p in picks.take(READY)) ctx.imageLoader.execute(request(ctx, p.url))
        } catch (e: Exception) { }
    }

    fun request(ctx: Context, url: String): ImageRequest =
        ImageRequest.Builder(ctx).data(url).size(720, 1080).allowHardware(false).build()
}

/** Full-screen loading screen: big posters drift one way while a blurred copy drifts the other. */
@SuppressLint("ViewConstructor", "SetTextI18n")
class LoadingShow(context: Context, private val saver: Boolean = false) : FrameLayout(context) {
    private val slideMs = if (saver) 9000L else SLIDE_MS
    private val slides = FrameLayout(context)
    private val opening: View
    private val corner: View
    private val message: TextView
    private var job: Job? = null
    private var current: View? = null
    private var count = 0

    init {
        setBackgroundColor(Color.parseColor("#05070C"))
        isClickable = true
        keepScreenOn = true
        addView(slides, LayoutParams(-1, -1))
        // darker at the bottom so the words are easy to read
        addView(View(context).apply {
            background = GradientDrawable(GradientDrawable.Orientation.BOTTOM_TOP,
                intArrayOf(Color.parseColor("#E605070C"), Color.TRANSPARENT))
        }, LayoutParams(-1, dp(190), Gravity.BOTTOM))

        opening = wordmark(22f, 64f).also { addView(it, LayoutParams(-2, -2, Gravity.CENTER)) }
        corner = wordmark(11f, 30f).also {
            it.alpha = 0f
            addView(it, LayoutParams(-2, -2, Gravity.BOTTOM or Gravity.START).apply { setMargins(dp(48), 0, 0, dp(32)) })
        }
        message = TextView(context).apply {
            setTextColor(Color.parseColor("#C8D0DC"))
            textSize = 15f
            gravity = Gravity.END
        }
        addView(message, LayoutParams(-2, -2, Gravity.BOTTOM or Gravity.END).apply { setMargins(0, 0, dp(48), dp(34)) })
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun wordmark(small: Float, big: Float) = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
        addView(TextView(context).apply {
            text = "THE"; gravity = Gravity.CENTER; textSize = small; letterSpacing = 0.5f
            setTextColor(Color.parseColor("#22D3EE")); typeface = android.graphics.Typeface.DEFAULT_BOLD
        })
        addView(TextView(context).apply {
            text = "WATCHER"; gravity = Gravity.CENTER; textSize = big; letterSpacing = 0.06f; includeFontPadding = false
            setTextColor(Color.WHITE); typeface = android.graphics.Typeface.DEFAULT_BOLD
        })
    }

    fun setMessage(text: String) { message.text = text }

    /** Keeps showing posters until [finish]. [picks] is asked again until it has some. */
    fun start(scope: CoroutineScope, picks: suspend () -> List<LoadingPicks.Pick>) {
        job = scope.launch {
            var list = emptyList<LoadingPicks.Pick>()
            var i = 0
            while (isActive) {
                if (list.isEmpty()) list = picks()
                if (list.isEmpty()) { delay(700); continue }
                if (i >= list.size) { i = 0; list = emptyList(); continue }   // all seen: ask for a new set
                val pick = list[i++]
                val art = load(pick)
                if (art == null) { delay(200); continue }
                showSlide(pick, art.first, art.second)
                delay(slideMs)
            }
        }
    }

    private suspend fun load(pick: LoadingPicks.Pick): Pair<Bitmap, Bitmap>? = withTimeoutOrNull(6000) {
        val r = context.imageLoader.execute(LoadingPicks.request(context, pick.url)) as? SuccessResult
        val bmp = (r?.drawable as? BitmapDrawable)?.bitmap ?: return@withTimeoutOrNull null
        // skip tiny or wide pictures, they look bad this big
        if (bmp.width < 150 || bmp.height < bmp.width) return@withTimeoutOrNull null
        withContext(Dispatchers.Default) { bmp to blurred(bmp) }
    }

    fun showSlide(pick: LoadingPicks.Pick, poster: Bitmap, back: Bitmap) {
        val w = (if (width > 0) width else resources.displayMetrics.widthPixels).toFloat()
        val h = (if (height > 0) height else resources.displayMetrics.heightPixels).toFloat()
        val right = count++ % 2 == 0          // poster side swaps every time
        val dir = if (right) -1f else 1f

        val slide = FrameLayout(context).apply { alpha = 0f }
        val bg = ImageView(context).apply {
            setImageBitmap(back); scaleType = ImageView.ScaleType.CENTER_CROP
            alpha = 0.45f; scaleX = 1.15f; scaleY = 1.15f; translationX = dir * w * 0.05f
        }
        slide.addView(bg, LayoutParams(-1, -1))

        val ph = (h * 0.74f).toInt()
        val pw = (ph * poster.width / poster.height.toFloat()).toInt()
        val img = ImageView(context).apply {
            setImageBitmap(poster); scaleType = ImageView.ScaleType.FIT_XY
            elevation = dp(16).toFloat(); outlineProvider = android.view.ViewOutlineProvider.BOUNDS
            translationX = -dir * w * 0.035f
        }
        slide.addView(img, LayoutParams(pw, ph, Gravity.CENTER_VERTICAL or (if (right) Gravity.END else Gravity.START)).apply {
            val m = (w * 0.12f).toInt(); setMargins(m, 0, m, (h * 0.10f).toInt())
        })
        val title = TextView(context).apply {
            text = pick.name; textSize = 34f; maxLines = 3
            ellipsize = android.text.TextUtils.TruncateAt.END
            typeface = android.graphics.Typeface.DEFAULT_BOLD
            setTextColor(Color.WHITE); setShadowLayer(12f, 0f, 2f, Color.BLACK)
            gravity = if (right) Gravity.START else Gravity.END
            translationX = dir * w * 0.02f
        }
        slide.addView(title, LayoutParams((w * 0.36f).toInt(), -2,
            Gravity.CENTER_VERTICAL or (if (right) Gravity.START else Gravity.END)).apply {
            val m = (w * 0.10f).toInt(); setMargins(m, 0, m, 0)
        })
        slides.addView(slide, LayoutParams(-1, -1))

        val line = LinearInterpolator()
        val ms = slideMs + FADE_MS + 800
        bg.animate().translationX(-dir * w * 0.05f).setDuration(ms).setInterpolator(line).start()
        img.animate().translationX(dir * w * 0.035f).scaleX(1.05f).scaleY(1.05f).setDuration(ms).setInterpolator(line).start()
        title.animate().translationX(-dir * w * 0.02f).setDuration(ms).setInterpolator(line).start()

        if (saver) {
            message.text = java.text.SimpleDateFormat("h:mm a", java.util.Locale.US).format(java.util.Date())
            message.textSize = 26f
            // nudge the words around so they can't burn into the screen
            for (v in listOf(corner, message)) {
                v.translationX = dp((-20..20).random()).toFloat(); v.translationY = dp((-20..10).random()).toFloat()
            }
        }
        val old = current
        current = slide
        slide.animate().alpha(1f).setDuration(FADE_MS).setInterpolator(DecelerateInterpolator())
            .withEndAction { old?.let { slides.removeView(it) } }.start()
        if (old == null) {
            opening.animate().alpha(0f).setDuration(FADE_MS).start()
            corner.animate().alpha(1f).setDuration(FADE_MS).start()
        }
    }

    /** Fade away and remove itself. */
    fun finish(fade: Boolean = true) {
        job?.cancel()
        isClickable = false
        keepScreenOn = false
        animate().alpha(0f).setDuration(if (fade) 500 else 0)
            .withEndAction { (parent as? ViewGroup)?.removeView(this) }.start()
    }

    companion object {
        const val SLIDE_MS = 4200L
        const val FADE_MS = 900L

        /** Small, soft copy of the poster. Stretched to full screen it reads as a blur, and is cheap on a Fire TV Stick. */
        fun blurred(src: Bitmap): Bitmap {
            val w = 48; val h = 72
            val small = Bitmap.createScaledBitmap(src, w, h, true)
            var a = IntArray(w * h)
            small.getPixels(a, 0, w, 0, 0, w, h)
            repeat(3) {
                val b = IntArray(w * h)
                for (y in 0 until h) for (x in 0 until w) {
                    var r = 0; var g = 0; var bl = 0; var n = 0
                    for (dy in -2..2) for (dx in -2..2) {
                        val c = a[(y + dy).coerceIn(0, h - 1) * w + (x + dx).coerceIn(0, w - 1)]
                        r += Color.red(c); g += Color.green(c); bl += Color.blue(c); n++
                    }
                    b[y * w + x] = Color.rgb(r / n, g / n, bl / n)
                }
                a = b
            }
            return Bitmap.createBitmap(a, w, h, Bitmap.Config.ARGB_8888)
        }
    }
}
