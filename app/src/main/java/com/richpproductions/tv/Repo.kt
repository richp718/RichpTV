package com.richpproductions.tv

import android.util.Base64
import android.util.JsonReader
import android.util.JsonToken
import android.util.Xml
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.EOFException
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPInputStream
import org.xmlpull.v1.XmlPullParser

object Repo {
    const val UA = "VLC/3.0.20 LibVLC/3.0.20"

    val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(90, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build()

    @Volatile var live: List<Item> = emptyList()
    @Volatile var movies: List<Item> = emptyList()
    @Volatile var series: List<Item> = emptyList()
    private var order: Map<Kind, List<String>> = emptyMap()
    private var index: Map<String, Item> = emptyMap()

    /** Items the player is working through (channel list or episodes). */
    var queue: List<Item> = emptyList()
        set(v) { field = v; queueSeriesKey = null }

    /** The channel/movie/series the user last opened, so lists can put the highlight back on it. */
    @Volatile var lastOpenedKey: String? = null

    /** Set when the queue is a series' episodes, so the player can remember progress. */
    var queueSeriesKey: String? = null

    fun byKey(k: String): Item? = index[k]

    // ---------------- Saved copy of the playlist (fast start) ----------------

    private const val CACHE_VERSION = 1
    /** What the data in memory belongs to; empty when nothing is loaded. */
    @Volatile var loadedIdentity = ""
        private set
    @Volatile var loadedAt = 0L
        private set

    fun identity() = listOf(Prefs.mode, Prefs.m3uUrl, Prefs.server, Prefs.user, Prefs.pass).joinToString("|")

    /** True when the playlist in memory is the current one. */
    val isLoaded: Boolean get() = loadedIdentity.isNotEmpty() && loadedIdentity == identity()

    /** Every playlist keeps its own saved copy, so switching back is quick. */
    private fun cacheFile(dir: File, id: String = Prefs.playlistId) = File(dir, if (id == "0") "playlist.bin" else "playlist-$id.bin")

    fun removeCache(dir: File, id: String) { cacheFile(dir, id).delete() }

    /** Forget what is in memory, to make room for another playlist. */
    fun clear() {
        loadedIdentity = ""
        live = emptyList(); movies = emptyList(); series = emptyList()
        order = emptyMap(); index = emptyMap()
        queue = emptyList(); lastOpenedKey = null
        epgCache.clear(); infoCache.clear(); seriesCache.clear()
        xmltv = null
    }

    @Volatile private var loadCall: Call? = null
    /** Throws when the running load isn't wanted anymore. */
    @Volatile private var checkWanted: () -> Unit = {}

    /** Breaks off the download of a load whose job was just cancelled. */
    fun stopLoading() { loadCall?.cancel() }

    private fun open(url: String): Response {
        val c = http.newCall(Request.Builder().url(url).header("User-Agent", UA).build())
        loadCall = c
        checkWanted()
        return c.execute()
    }

    /** Network errors name the server, which shouldn't be readable on the TV. */
    fun safeMessage(e: Exception): String {
        val m = e.message ?: return e.javaClass.simpleName
        val h = Prefs.host(if (isXtream) Prefs.server else Prefs.m3uUrl)
        return if (h.isNotEmpty() && m.contains(h, true)) "Couldn't reach the server. Check the internet connection and the server address." else m
    }

    suspend fun saveCache(dir: File) = withContext(Dispatchers.IO) {
        try {
            val file = cacheFile(dir)
            val tmp = File(dir, "playlist.tmp")
            DataOutputStream(BufferedOutputStream(FileOutputStream(tmp), 1 shl 16)).use { o ->
                o.writeInt(CACHE_VERSION)
                o.writeUTF(loadedIdentity)
                o.writeLong(loadedAt)
                o.writeUTF(m3uEpgUrl)
                for (k in Kind.values()) {
                    val ord = order[k] ?: emptyList()
                    o.writeInt(ord.size); for (g in ord) o.writeUTF(g)
                }
                for (list in listOf(live, movies, series)) {
                    o.writeInt(list.size)
                    for (i in list) {
                        o.writeUTF(i.key); o.writeUTF(i.name); o.writeUTF(i.logo ?: ""); o.writeUTF(i.group)
                        o.writeUTF(i.src ?: ""); o.writeInt(i.kind.ordinal); o.writeUTF(i.streamId ?: "")
                        o.writeUTF(i.seriesId ?: ""); o.writeUTF(i.epgId ?: "")
                    }
                }
            }
            tmp.renameTo(file)
        } catch (e: Exception) { } catch (e: OutOfMemoryError) { }
    }

    /** Load the saved playlist if it belongs to the current login. */
    suspend fun loadCache(dir: File): Boolean = withContext(Dispatchers.IO) {
        val f = cacheFile(dir)
        if (!f.exists()) return@withContext false
        try {
            DataInputStream(BufferedInputStream(FileInputStream(f), 1 shl 16)).use { r ->
                if (r.readInt() != CACHE_VERSION) return@withContext false
                val id = r.readUTF()
                if (id != identity()) return@withContext false
                val at = r.readLong()
                val epgUrl = r.readUTF()
                val ord = HashMap<Kind, List<String>>()
                for (k in Kind.values()) { val n = r.readInt(); ord[k] = List(n) { r.readUTF() } }
                val kinds = Kind.values()
                fun e(v: String) = v.ifEmpty { null }
                val lists = List(3) {
                    val n = r.readInt()
                    val out = ArrayList<Item>(n)
                    repeat(n) {
                        val key = r.readUTF(); val name = r.readUTF(); val logo = e(r.readUTF()); val group = r.readUTF()
                        val url = e(r.readUTF()); val kind = kinds[r.readInt()]; val sid = e(r.readUTF())
                        val ser = e(r.readUTF()); val epg = e(r.readUTF())
                        out.add(Item(key, name, logo, group, url, kind, sid, ser, epg))
                    }
                    out
                }
                live = lists[0]; movies = lists[1]; series = lists[2]
                order = ord
                m3uEpgUrl = epgUrl
                index = (live + movies + series).associateBy { it.key }
                epgCache.clear()
                infoCache.clear(); seriesCache.clear()
                xmltv = null
                loadedIdentity = id
                loadedAt = at
            }
            true
        } catch (e: Exception) {
            false
        } catch (e: OutOfMemoryError) {
            false
        }
    }

    /** Told how far the download is ("Movies: 12,000"). Called from a background thread. */
    @Volatile var onProgress: ((String) -> Unit)? = null
    private fun progress(what: String, n: Int) { if (n % 1000 == 0) { checkWanted(); onProgress?.invoke(if (n == 0) "$what…" else "$what: ${num(n)}") } }

    /** Parts of the playlist the last load couldn't get ("movies"). The rest still works. */
    @Volatile var missing: List<String> = emptyList()
        private set

    /** Everything a load produced, put in place in one go so a failed load never leaves half a playlist. */
    private class Loaded(val live: List<Item>, val movies: List<Item>, val series: List<Item>,
                         val order: Map<Kind, List<String>>, val epgUrl: String = "", val missing: List<String> = emptyList())

    suspend fun load() = withContext(Dispatchers.IO) {
        val id = identity()
        val job = coroutineContext[Job]
        val check = { job?.ensureActive(); if (identity() != id) throw CancellationException("Another playlist was picked") }
        checkWanted = check
        val d = try {
            if (Prefs.mode == "xtream") loadXtream(id == loadedIdentity) else loadM3u()
        } catch (e: OutOfMemoryError) {
            throw IOException("This playlist is too big for this device's memory.")
        }
        check()
        live = d.live; movies = d.movies; series = d.series
        order = d.order
        m3uEpgUrl = d.epgUrl
        missing = d.missing
        index = (live + movies + series).associateBy { it.key }
        epgCache.clear(); infoCache.clear(); seriesCache.clear()
        xmltv = null
        loadedIdentity = id
        // with a part missing, count it as old so the next start tries again
        loadedAt = System.currentTimeMillis() - if (d.missing.isEmpty()) 0L else 13L * 3600 * 1000
    }

    /** Items whose category (or single channel) the user hasn't hidden. */
    fun visible(list: List<Item>): List<Item> {
        val kind = list.firstOrNull()?.kind ?: return list
        val hid = Prefs.hidden(kind)
        val hidCh = if (kind == Kind.LIVE) Prefs.hiddenChannels() else emptySet()
        return if (hid.isEmpty() && hidCh.isEmpty()) list
               else list.filter { it.group !in hid && it.key !in hidCh }
    }

    private fun swapExt(url: String, from: String, to: String): String? {
        val q = url.indexOf('?')
        val path = if (q >= 0) url.substring(0, q) else url
        val rest = if (q >= 0) url.substring(q) else ""
        if (!path.endsWith(from, true)) return null
        return path.substring(0, path.length - from.length) + to + rest
    }

    /** Different ways to open the same stream (url, isHls): TS, HLS, as-is. Tried in order until one plays. */
    fun streamCandidates(item: Item): List<Pair<String, Boolean>> {
        val url = item.url ?: return emptyList()
        val out = LinkedHashSet<Pair<String, Boolean>>()
        if (item.kind == Kind.LIVE) {
            val tsUrl = swapExt(url, ".m3u8", ".ts") ?: (if (swapExt(url, ".ts", ".ts") != null) url else null)
            val hlsUrl = swapExt(url, ".ts", ".m3u8") ?: (if (swapExt(url, ".m3u8", ".m3u8") != null) url else null)
            val ts = tsUrl?.let { it to false }
            val hls = hlsUrl?.let { it to true }
            if (Prefs.liveFormat == "m3u8") { hls?.let { out.add(it) }; ts?.let { out.add(it) } }
            else { ts?.let { out.add(it) }; hls?.let { out.add(it) } }
        }
        out.add(url to false)
        out.add(url to true)
        return out.toList()
    }

    /** Every category for a kind (hidden ones included), in the provider's order. */
    fun allGroups(kind: Kind): List<Pair<String, Int>> = groups(
        when (kind) { Kind.LIVE -> live; Kind.MOVIE -> movies; Kind.SERIES -> series })

    /** Categories with item counts, in the provider's order. */
    fun groups(list: List<Item>): List<Pair<String, Int>> {
        val counts = LinkedHashMap<String, Int>()
        for (i in list) counts[i.group] = (counts[i.group] ?: 0) + 1
        val kind = list.firstOrNull()?.kind ?: return emptyList()
        val wanted = order[kind] ?: return counts.toList()
        val out = ArrayList<Pair<String, Int>>()
        for (g in wanted) counts[g]?.let { out.add(g to it) }
        for ((g, c) in counts) if (g !in wanted) out.add(g to c)
        return out
    }

    private fun fetch(url: String): String {
        val req = Request.Builder().url(url).header("User-Agent", UA).build()
        http.newCall(req).execute().use { r ->
            if (!r.isSuccessful) throw IOException("The server answered with error ${r.code}")
            return r.body?.string() ?: ""
        }
    }

    // ---------------- M3U ----------------

    /** Value of name="…" in a playlist line. */
    private fun attr(line: String, name: String): String? {
        var i = line.indexOf(name, ignoreCase = true)
        while (i >= 0) {
            val v = i + name.length
            if (line.startsWith("=\"", v) && (i == 0 || line[i - 1] == ' ' || line[i - 1] == '\t' || line[i - 1] == '"')) {
                val end = line.indexOf('"', v + 2)
                return if (end < 0) null else line.substring(v + 2, end)
            }
            i = line.indexOf(name, v, ignoreCase = true)
        }
        return null
    }

    private val MOVIE_GROUP = Regex("\\b(vod|movies?|films?|cinema)\\b", RegexOption.IGNORE_CASE)
    private val SERIES_GROUP = Regex("\\b(series|tv shows?|seasons?)\\b", RegexOption.IGNORE_CASE)

    private fun groupKind(group: String): Kind = when {
        SERIES_GROUP.containsMatchIn(group) -> Kind.SERIES
        MOVIE_GROUP.containsMatchIn(group) -> Kind.MOVIE
        else -> Kind.LIVE
    }

    private fun guessKind(url: String, byGroup: Kind): Kind {
        if (url.contains("/series/", true)) return Kind.SERIES
        if (url.contains("/movie/", true)) return Kind.MOVIE
        val path = url.substringBefore('?')
        val file = path.endsWith(".mp4", true) || path.endsWith(".mkv", true) || path.endsWith(".avi", true)
        return if (file && byGroup != Kind.SERIES) Kind.MOVIE else byGroup
    }

    private fun loadM3u(): Loaded {
        var url = Prefs.m3uUrl.trim()
        if (!url.startsWith("http", true)) url = "http://$url"
        val l = ArrayList<Item>(); val m = ArrayList<Item>(); val s = ArrayList<Item>()
        val groupOrder = HashMap<Kind, LinkedHashSet<String>>()
        // group names repeat thousands of times: keep one copy, and work out its kind once
        val groups = HashMap<String, Pair<String, Kind>>()
        var guide = ""
        var count = 0
        onProgress?.invoke("Playlist…")
        open(url).use { r ->
            if (!r.isSuccessful) throw IOException("The server answered with error ${r.code}")
            val body = r.body ?: throw IOException("The playlist is empty")
            var name: String? = null
            var logo: String? = null
            var group = ""
            var epg = ""
            var sawHeader = false
            body.charStream().buffered().forEachLine { raw ->
                val line = raw.trim()
                when {
                    line.startsWith("#EXTM3U", true) -> {
                        sawHeader = true
                        guide = (attr(line, "url-tvg") ?: attr(line, "x-tvg-url") ?: "").split(',').first().trim()
                    }
                    line.startsWith("#EXTINF", true) -> {
                        sawHeader = true
                        val q = line.lastIndexOf('"')
                        val c = line.indexOf(',', if (q >= 0) q else 0)
                        name = if (c >= 0) line.substring(c + 1).trim() else "Channel"
                        logo = attr(line, "tvg-logo")?.takeIf { it.isNotBlank() }
                        group = attr(line, "group-title") ?: group
                        epg = attr(line, "tvg-id") ?: ""
                    }
                    line.startsWith("#EXTGRP:", true) -> group = line.substringAfter(':').trim()
                    line.isNotEmpty() && !line.startsWith("#") -> {
                        val n = name
                        if (n != null) {
                            val (g, byGroup) = group.ifBlank { "Other" }.let { x -> groups.getOrPut(x) { x to groupKind(x) } }
                            val kind = guessKind(line, byGroup)
                            progress("Playlist", ++count)
                            val item = Item("${kind.name[0]}:$line", n.ifBlank { "Channel" }, logo, g, Item.IN_KEY, kind, epgId = epg.ifEmpty { null })
                            when (kind) {
                                Kind.LIVE -> l.add(item)
                                Kind.MOVIE -> m.add(item)
                                Kind.SERIES -> s.add(item)
                            }
                            groupOrder.getOrPut(kind) { LinkedHashSet() }.add(g)
                        }
                        name = null; logo = null; group = ""; epg = ""
                    }
                }
            }
            if (!sawHeader) throw IOException("That link didn't return an M3U playlist. Check the link.")
        }
        if (l.isEmpty() && m.isEmpty() && s.isEmpty()) throw IOException("The playlist loaded but has no channels in it.")
        return Loaded(l, m, s, groupOrder.mapValues { it.value.toList() }, guide)
    }

    // ---------------- Xtream ----------------

    private fun base(): String {
        var s = Prefs.server.trim().trimEnd('/')
        if (!s.startsWith("http", true)) s = "http://$s"
        return s
    }

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
    private fun u() = Prefs.user.trim()
    private fun p() = Prefs.pass.trim()

    private fun api(action: String? = null, extra: String = ""): String {
        val a = if (action != null) "&action=$action" else ""
        return "${base()}/player_api.php?username=${enc(u())}&password=${enc(p())}$a$extra"
    }

    private fun js(o: JSONObject, k: String): String = if (o.isNull(k)) "" else o.optString(k, "")

    /** Reads a list from the server one entry at a time (lists can be over 100 MB), giving [each] only the fields it asked for. */
    private fun stream(action: String, fields: List<String>, each: (Array<String>) -> Unit) {
        open(api(action)).use { r ->
            if (!r.isSuccessful) throw IOException("The server answered with error ${r.code}")
            val body = r.body ?: return
            val j = JsonReader(body.charStream().buffered(1 shl 16))
            j.isLenient = true
            val first = try { j.peek() } catch (e: EOFException) { return }
            if (first != JsonToken.BEGIN_ARRAY) return
            j.beginArray()
            while (j.hasNext()) {
                if (j.peek() != JsonToken.BEGIN_OBJECT) { j.skipValue(); continue }
                val v = Array(fields.size) { "" }
                j.beginObject()
                while (j.hasNext()) {
                    val at = fields.indexOf(j.nextName())
                    val t = j.peek()
                    if (at >= 0 && (t == JsonToken.STRING || t == JsonToken.NUMBER)) v[at] = j.nextString() else j.skipValue()
                }
                j.endObject()
                each(v)
            }
            j.endArray()
        }
    }

    /** A whole list, tried twice because long downloads sometimes break off. */
    private fun <T> list(what: String, action: String, fields: List<String>, make: (Array<String>) -> T): List<T> {
        var tries = 0
        while (true) {
            try {
                val out = ArrayList<T>()
                if (what.isNotEmpty()) progress(what, 0)
                stream(action, fields) { out.add(make(it)); if (what.isNotEmpty()) progress(what, out.size) }
                out.trimToSize()
                return out
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (++tries == 2) throw if (e is IOException) e else IOException("The server's answer couldn't be read.")
            }
        }
    }

    private fun cats(action: String): List<Pair<String, String>> =
        list("", action, listOf("category_id", "category_name")) { it[0] to it[1].ifBlank { "Other" } }

    /** How many streams the login may play at once, or 0 when the provider doesn't say. */
    suspend fun maxConnections(): Int = withContext(Dispatchers.IO) {
        if (!isXtream) return@withContext 0
        try { JSONObject(fetch(api())).optJSONObject("user_info")?.optInt("max_connections", 0) ?: 0 } catch (e: Exception) { 0 }
    }

    /** [same]: this login is already loaded, so a part that fails can keep what is there. */
    private fun loadXtream(same: Boolean): Loaded {
        val authText = try { fetch(api()) } catch (e: IOException) {
            throw IOException("Couldn't reach the server. Check the internet connection and the server address.")
        }
        val auth = try { JSONObject(authText) } catch (e: Exception) {
            throw IOException("The server didn't answer like an Xtream server. Check the server address.")
        }
        val ui = auth.optJSONObject("user_info")
        if (ui == null || ui.optInt("auth", 1) == 0) throw IOException("Login failed. Check your username and password.")

        val fmt = Item.BUILT + Prefs.liveFormat
        val newOrder = HashMap<Kind, List<String>>()
        val missing = ArrayList<String>()
        // the same few endings and category names repeat on every entry: keep one copy of each
        val endings = HashMap<String, String>()

        val lc = cats("get_live_categories"); val lcm = lc.toMap(); newOrder[Kind.LIVE] = lc.map { it.second }
        val newLive = list("Channels", "get_live_streams", listOf("stream_id", "name", "stream_icon", "category_id", "epg_channel_id")) { f ->
            Item("L:${f[0]}", f[1], f[2].ifBlank { null }, lcm[f[3]] ?: "Other", fmt, Kind.LIVE, streamId = f[0], epgId = f[4].ifEmpty { null })
        }

        /** Channels still work when the movies or series can't be loaded. */
        fun part(kind: Kind, name: String, old: List<Item>, get: () -> List<Item>): List<Item> = try { get() } catch (e: IOException) {
            missing.add(name)
            if (same) { order[kind]?.let { newOrder[kind] = it }; old } else emptyList()
        }
        val newMovies = part(Kind.MOVIE, "movies", movies) {
            val mc = cats("get_vod_categories"); val mcm = mc.toMap(); newOrder[Kind.MOVIE] = mc.map { it.second }
            list("Movies", "get_vod_streams", listOf("stream_id", "name", "stream_icon", "category_id", "container_extension")) { f ->
                val ext = f[4].ifBlank { "mp4" }
                Item("M:${f[0]}", f[1], f[2].ifBlank { null }, mcm[f[3]] ?: "Other",
                    endings.getOrPut(ext) { Item.BUILT + ext }, Kind.MOVIE, streamId = f[0])
            }
        }
        val newSeries = part(Kind.SERIES, "series", series) {
            val sc = cats("get_series_categories"); val scm = sc.toMap(); newOrder[Kind.SERIES] = sc.map { it.second }
            list("Series", "get_series", listOf("series_id", "name", "cover", "category_id")) { f ->
                Item("S:${f[0]}", f[1], f[2].ifBlank { null }, scm[f[3]] ?: "Other", null, Kind.SERIES, seriesId = f[0])
            }
        }
        if (newLive.isEmpty() && newMovies.isEmpty() && newSeries.isEmpty()) throw IOException("The server sent an empty playlist. Try again in a few minutes.")
        return Loaded(newLive, newMovies, newSeries, newOrder, missing = missing)
    }

    /** Address of a channel or movie on the current login. */
    fun builtUrl(kind: Kind, id: String?, ext: String): String =
        "${base()}/${if (kind == Kind.LIVE) "live" else "movie"}/${u()}/${p()}/$id.$ext"

    // ---------------- Details (movie / series info) ----------------

    private fun firstString(o: JSONObject, vararg keys: String): String {
        for (k in keys) {
            if (o.isNull(k)) continue
            val a = o.optJSONArray(k)
            if (a != null) { if (a.length() > 0) { val v = a.optString(0, ""); if (v.isNotBlank()) return v }; continue }
            val v = o.optString(k, "")
            if (v.isNotBlank()) return v
        }
        return ""
    }

    private fun prettyDuration(raw: String, secs: String = ""): String {
        var total = secs.toLongOrNull() ?: 0L
        if (total <= 0 && raw.contains(":")) {
            val p = raw.split(":").mapNotNull { it.trim().toLongOrNull() }
            total = when (p.size) { 3 -> p[0] * 3600 + p[1] * 60 + p[2]; 2 -> p[0] * 60 + p[1]; else -> 0 }
        }
        if (total <= 0) {
            val mins = raw.filter { it.isDigit() }.toLongOrNull() ?: return ""
            total = mins * 60
        }
        val h = total / 3600; val m = (total % 3600) / 60
        return if (h > 0) "${h}h ${m}m" else "${m}m"
    }

    /** "2025-03-04" → "Mar 4, 2025" (leaves other formats as they are). */
    private fun prettyDate(raw: String): String {
        val v = raw.trim()
        if (v.isEmpty() || v.startsWith("0000")) return ""
        return try {
            val d = SimpleDateFormat("yyyy-MM-dd", Locale.US).parse(v.take(10)) ?: return v
            SimpleDateFormat("MMM d, yyyy", Locale.US).format(d)
        } catch (e: Exception) { v }
    }

    private fun metaLine(year: String, genre: String, duration: String, rating: String): String {
        val r = rating.toDoubleOrNull()?.takeIf { it > 0 }?.let { "★ " + String.format(Locale.US, "%.1f", it) } ?: ""
        return listOf(year.take(4), genre, duration, r).filter { it.isNotBlank() }.joinToString("   ·   ")
    }

    private fun basicDetails(item: Item) = Details(item.name, item.logo, null,
        "No description was provided for this title.", item.group, "")

    suspend fun movieDetails(item: Item): Details = withContext(Dispatchers.IO) {
        if (!isXtream || item.streamId == null) return@withContext basicDetails(item)
        try {
            val o = JSONObject(fetch(api("get_vod_info", "&vod_id=${item.streamId}")))
            val info = o.optJSONObject("info") ?: return@withContext basicDetails(item)
            val plot = firstString(info, "plot", "description").ifBlank { "No description was provided for this title." }
            val cast = firstString(info, "cast", "actors")
            val dir = firstString(info, "director")
            Details(
                title = firstString(info, "name", "o_name").ifBlank { item.name },
                poster = firstString(info, "movie_image", "cover_big").ifBlank { item.logo ?: "" }.ifBlank { null },
                backdrop = firstString(info, "backdrop_path").ifBlank { null },
                plot = plot,
                meta = metaLine(firstString(info, "releasedate", "release_date", "year"), firstString(info, "genre"),
                    prettyDuration(firstString(info, "duration"), firstString(info, "duration_secs")), firstString(info, "rating")),
                cast = listOf(if (cast.isNotBlank()) "Cast: $cast" else "", if (dir.isNotBlank()) "Director: $dir" else "")
                    .filter { it.isNotBlank() }.joinToString("\n")
            )
        } catch (e: Exception) { basicDetails(item) }
    }

    /** Series info plus seasons → episodes (Xtream). */
    suspend fun seriesDetails(item: Item): Pair<Details, List<Pair<String, List<Item>>>> = withContext(Dispatchers.IO) {
        val seriesId = item.seriesId ?: return@withContext basicDetails(item) to emptyList()
        val o = JSONObject(fetch(api("get_series_info", "&series_id=$seriesId")))
        val info = o.optJSONObject("info") ?: JSONObject()
        val cast = firstString(info, "cast")
        val details = Details(
            title = firstString(info, "name").ifBlank { item.name },
            poster = firstString(info, "cover").ifBlank { item.logo ?: "" }.ifBlank { null },
            backdrop = firstString(info, "backdrop_path").ifBlank { null },
            plot = firstString(info, "plot").ifBlank { "No description was provided for this series." },
            meta = metaLine(firstString(info, "releaseDate", "release_date"), firstString(info, "genre"), "", firstString(info, "rating")),
            cast = if (cast.isNotBlank()) "Cast: $cast" else ""
        )
        val eps = o.optJSONObject("episodes") ?: return@withContext details to emptyList()
        val b = base(); val user = u(); val pass = p()
        val seasons = eps.keys().asSequence().toList().sortedBy { it.toIntOrNull() ?: 0 }.map { season ->
            val a = eps.optJSONArray(season) ?: JSONArray()
            val list = (0 until a.length()).mapNotNull { a.optJSONObject(it) }.map { e ->
                val id = js(e, "id")
                val ext = js(e, "container_extension").ifBlank { "mp4" }
                val num = js(e, "episode_num")
                val ei = e.optJSONObject("info") ?: JSONObject()
                val dur = prettyDuration(firstString(ei, "duration"), firstString(ei, "duration_secs"))
                val title = js(e, "title").ifBlank { "Episode $num" }
                val aired = prettyDate(firstString(ei, "air_date", "airdate", "releasedate", "release_date", "releaseDate"))
                val extra = listOf(dur, if (aired.isNotBlank()) "Aired $aired" else "").filter { it.isNotBlank() }
                Item("E:$id", "E$num   ·   $title" + extra.joinToString("") { "   ·   $it" },
                    firstString(ei, "movie_image").ifBlank { null }, "Season $season",
                    "$b/series/$user/$pass/$id.$ext", Kind.MOVIE,
                    epTitle = "$num. $title", epInfo = extra.joinToString("  ·  "), epCode = "S$season E$num")
            }
            "Season $season" to list
        }.filter { it.second.isNotEmpty() }
        details to seasons
    }

    // ---------------- details kept in memory ----------------

    private val infoCache = ConcurrentHashMap<String, Details>()
    private val seriesCache = ConcurrentHashMap<String, Pair<Details, List<Pair<String, List<Item>>>>>()

    fun infoCached(item: Item): Details? = infoCache[item.key]

    /** Description and pictures for a movie or series. Never fails: falls back to what the list knows. */
    suspend fun info(item: Item): Details {
        infoCache[item.key]?.let { return it }
        val d = if (item.kind == Kind.SERIES) {
            try { seriesFull(item).first } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { return basicDetails(item) }
        } else movieDetails(item)
        if (infoCache.size > 300) infoCache.clear()
        if (d.meta != item.group) infoCache[item.key] = d   // don't keep a failed lookup
        return d
    }

    suspend fun seriesFull(item: Item): Pair<Details, List<Pair<String, List<Item>>>> {
        seriesCache[item.key]?.let { return it }
        if (seriesCache.size > 30) seriesCache.clear()
        return seriesDetails(item).also { if (it.second.isNotEmpty()) seriesCache[item.key] = it }
    }

    // ---------------- TV guide ----------------

    private val epgCache = ConcurrentHashMap<String, List<EpgEntry>>()
    private val epgAt = ConcurrentHashMap<String, Long>()
    private val epgGate = Semaphore(4)
    @Volatile private var m3uEpgUrl = ""
    @Volatile private var xmltv: Map<String, List<EpgEntry>>? = null
    private val xmltvLock = Mutex()

    val hasGuide: Boolean get() = isXtream || Prefs.epgUrl.isNotBlank() || m3uEpgUrl.isNotBlank()

    /** What is on right now, or null when the guide doesn't say. */
    suspend fun airing(item: Item): EpgEntry? {
        val now = System.currentTimeMillis() / 1000
        return epg(item).firstOrNull { it.start in 1..now && it.end > now && it.title.isNotBlank() }
    }

    fun epgCached(item: Item): List<EpgEntry>? = epgCache[item.key]

    /** Programmes for a live channel, from now on (cached). */
    suspend fun epg(item: Item): List<EpgEntry> {
        epgCache[item.key]?.let { old ->
            // look again when the schedule ran out, or it couldn't be loaded a while ago
            val t = System.currentTimeMillis() / 1000
            val stale = (old.lastOrNull()?.end ?: 0L) < t + 3600
            if (!stale || t - (epgAt[item.key] ?: 0L) < 600) return old
        }
        val list = epgGate.withPermit {
            if (isXtream && item.streamId != null) shortEpg(item.streamId) else xmltvFor(item)
        }
        val now = System.currentTimeMillis() / 1000
        val upcoming = list.filter { it.end > now }.sortedBy { it.start }
        epgCache[item.key] = upcoming
        epgAt[item.key] = now
        return upcoming
    }

    private suspend fun shortEpg(streamId: String): List<EpgEntry> = withContext(Dispatchers.IO) {
        try {
            val o = JSONObject(fetch(api("get_short_epg", "&stream_id=$streamId&limit=12")))
            val a = o.optJSONArray("epg_listings") ?: return@withContext emptyList()
            (0 until a.length()).mapNotNull { a.optJSONObject(it) }.map { e ->
                EpgEntry(b64(js(e, "title")),
                    js(e, "start_timestamp").toLongOrNull() ?: 0L,
                    js(e, "stop_timestamp").toLongOrNull() ?: 0L,
                    b64(js(e, "description")))
            }
        } catch (e: Exception) {
            emptyList()
        }
    }

    private suspend fun xmltvFor(item: Item): List<EpgEntry> {
        val id = item.epgId?.takeIf { it.isNotBlank() } ?: return emptyList()
        val m = loadXmltv()
        return m[id] ?: m[id.lowercase()] ?: emptyList()
    }

    private suspend fun loadXmltv(): Map<String, List<EpgEntry>> = xmltvLock.withLock {
        xmltv?.let { return@withLock it }
        var url = Prefs.epgUrl.ifBlank { m3uEpgUrl }.trim()
        if (url.isBlank()) return@withLock emptyMap()
        if (!url.startsWith("http", true)) url = "http://$url"
        val parsed = withContext(Dispatchers.IO) {
            try { parseXmltv(url) } catch (e: Exception) { emptyMap() } catch (e: OutOfMemoryError) { emptyMap() }
        }
        xmltv = parsed
        parsed
    }

    private fun parseXmltv(url: String): Map<String, List<EpgEntry>> {
        val wanted = HashSet<String>()
        for (c in live) c.epgId?.takeIf { it.isNotBlank() }?.let { wanted.add(it); wanted.add(it.lowercase()) }
        val fmtZ = SimpleDateFormat("yyyyMMddHHmmss Z", Locale.US)
        val fmt = SimpleDateFormat("yyyyMMddHHmmss", Locale.US)
        fun t(s: String?): Long {
            val v = s?.trim() ?: return 0L
            return try { fmtZ.parse(v)!!.time / 1000 } catch (e: Exception) {
                try { fmt.parse(v.take(14))!!.time / 1000 } catch (e2: Exception) { 0L }
            }
        }
        val now = System.currentTimeMillis() / 1000
        val from = now - 3 * 3600
        val to = now + 14 * 3600
        val map = HashMap<String, ArrayList<EpgEntry>>()
        val req = Request.Builder().url(url).header("User-Agent", UA).build()
        http.newCall(req).execute().use { r ->
            if (!r.isSuccessful) return emptyMap()
            var input: InputStream = BufferedInputStream(r.body!!.byteStream())
            input.mark(4)
            val b1 = input.read(); val b2 = input.read()
            input.reset()
            if (b1 == 0x1f && b2 == 0x8b) input = GZIPInputStream(input)
            val parser = Xml.newPullParser()
            parser.setInput(input, null)
            var ch: String? = null
            var start = 0L; var stop = 0L
            var title = ""; var desc = ""; var tag = ""; var icon: String? = null
            var ev = parser.eventType
            while (ev != XmlPullParser.END_DOCUMENT) {
                when (ev) {
                    XmlPullParser.START_TAG -> {
                        tag = parser.name
                        if (tag == "programme") {
                            ch = parser.getAttributeValue(null, "channel")
                            start = t(parser.getAttributeValue(null, "start"))
                            stop = t(parser.getAttributeValue(null, "stop"))
                            title = ""; desc = ""; icon = null
                        } else if (tag == "icon" && ch != null && icon == null) icon = parser.getAttributeValue(null, "src")
                    }
                    XmlPullParser.TEXT -> if (ch != null) {
                        if (tag == "title" && title.isEmpty()) title = parser.text ?: ""
                        else if (tag == "desc" && desc.isEmpty()) desc = parser.text ?: ""
                    }
                    XmlPullParser.END_TAG -> {
                        if (parser.name == "programme") {
                            val c = ch
                            if (c != null && (c in wanted) && stop > from && start < to)
                                map.getOrPut(c) { ArrayList() }.add(EpgEntry(title.trim(), start, stop, desc.trim(), icon))
                            ch = null
                        }
                        tag = ""
                    }
                }
                ev = parser.next()
            }
        }
        for (l in map.values) l.sortBy { it.start }
        return map
    }

    private fun b64(s: String): String = try {
        String(Base64.decode(s, Base64.DEFAULT), Charsets.UTF_8)
    } catch (e: Exception) { s }

    val isXtream get() = Prefs.mode == "xtream"
}
