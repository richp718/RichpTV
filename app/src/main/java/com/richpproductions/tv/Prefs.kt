package com.richpproductions.tv

import android.content.Context
import android.content.SharedPreferences

object Prefs {
    private lateinit var sp: SharedPreferences
    private var favCache: MutableSet<String>? = null

    fun init(c: Context) {
        if (!::sp.isInitialized) sp = c.applicationContext.getSharedPreferences("richptv", Context.MODE_PRIVATE)
    }

    private fun str(k: String, d: String = "") = sp.getString(k, d) ?: d
    private fun put(k: String, v: String) = sp.edit().putString(k, v).apply()

    var mode: String
        get() = str("mode")
        set(v) = put("mode", v)
    var m3uUrl: String
        get() = str("m3u")
        set(v) = put("m3u", v)
    var server: String
        get() = str("server")
        set(v) = put("server", v)
    var user: String
        get() = str("user")
        set(v) = put("user", v)
    var pass: String
        get() = str("pass")
        set(v) = put("pass", v)
    var liveFormat: String
        get() = str("liveFormat", "ts")
        set(v) = put("liveFormat", v)

    var epgUrl: String
        get() = str("epgUrl")
        set(v) = put("epgUrl", v)

    // ----- hidden categories -----
    private val hiddenCache = HashMap<Kind, MutableSet<String>>()

    fun hidden(kind: Kind): Set<String> =
        hiddenCache.getOrPut(kind) { (sp.getStringSet("hid_" + kind.name, emptySet()) ?: emptySet()).toMutableSet() }

    /** Goes up every time something is hidden or shown, so other screens know to redraw. */
    var hiddenChanges = 0
        private set

    fun setHidden(kind: Kind, groups: Set<String>) {
        hiddenChanges++
        hiddenCache[kind] = groups.toMutableSet()
        sp.edit().putStringSet("hid_" + kind.name, HashSet(groups)).apply()
    }

    fun toggleHidden(kind: Kind, group: String): Boolean {
        val s = hidden(kind).toMutableSet()
        val nowHidden = if (s.remove(group)) false else { s.add(group); true }
        setHidden(kind, s)
        return nowHidden
    }

    fun isHidden(item: Item) = hidden(item.kind).contains(item.group) || hiddenChannels().contains(item.key)

    // ----- hidden single channels -----
    private var hidChCache: MutableSet<String>? = null

    fun hiddenChannels(): Set<String> =
        hidChCache ?: (sp.getStringSet("hid_channels", emptySet()) ?: emptySet()).toMutableSet().also { hidChCache = it }

    fun setHiddenChannels(keys: Set<String>) {
        hiddenChanges++
        hidChCache = keys.toMutableSet()
        sp.edit().putStringSet("hid_channels", HashSet(keys)).apply()
    }

    fun hideChannel(key: String) = setHiddenChannels(hiddenChannels() + key)

    // ----- last episode watched per series -----
    fun lastEpisode(seriesKey: String): String = str("last_$seriesKey")
    fun setLastEpisode(seriesKey: String, episodeKey: String) = put("last_$seriesKey", episodeKey)

    // ----- copy everything to another device -----
    /** Every saved setting (playlist login, hidden categories/channels, favorites, watch spots…) as JSON. */
    fun exportAll(): org.json.JSONObject {
        val out = org.json.JSONObject()
        for ((k, v) in sp.all) {
            val e = org.json.JSONObject()
            when (v) {
                is String -> { e.put("t", "s"); e.put("v", v) }
                is Set<*> -> { e.put("t", "set"); e.put("v", org.json.JSONArray(v.map { it.toString() })) }
                is Long -> { e.put("t", "l"); e.put("v", v) }
                is Int -> { e.put("t", "i"); e.put("v", v) }
                is Boolean -> { e.put("t", "b"); e.put("v", v) }
                is Float -> { e.put("t", "f"); e.put("v", v.toDouble()) }
                else -> continue
            }
            out.put(k, e)
        }
        return org.json.JSONObject().put("app", "RichpTV").put("v", 1).put("prefs", out)
    }

    /** Replace this device's settings with the ones from [json]. */
    fun importAll(json: org.json.JSONObject) {
        val prefs = json.getJSONObject("prefs")
        val ed = sp.edit().clear()
        for (k in prefs.keys()) {
            val e = prefs.getJSONObject(k)
            when (e.optString("t")) {
                "s" -> ed.putString(k, e.getString("v"))
                "set" -> { val a = e.getJSONArray("v"); ed.putStringSet(k, (0 until a.length()).map { a.getString(it) }.toHashSet()) }
                "l" -> ed.putLong(k, e.getLong("v"))
                "i" -> ed.putInt(k, e.getInt("v"))
                "b" -> ed.putBoolean(k, e.getBoolean("v"))
                "f" -> ed.putFloat(k, e.getDouble("v").toFloat())
            }
        }
        ed.commit()
        favCache = null
        hiddenCache.clear()
        hidChCache = null
    }

    // ----- multi-screen -----
    var multiKeys: List<String>
        get() = str("multi").split("\n")
        set(v) = put("multi", v.joinToString("\n"))
    var multiCount: Int
        get() = if (str("multiCount") == "4") 4 else 2
        set(v) = put("multiCount", v.toString())

    val hasPlaylist: Boolean
        get() = (mode == "m3u" && m3uUrl.isNotBlank()) ||
                (mode == "xtream" && server.isNotBlank() && user.isNotBlank())

    fun favorites(): Set<String> {
        val c = favCache ?: (sp.getStringSet("favs", emptySet()) ?: emptySet()).toMutableSet().also { favCache = it }
        return c
    }

    fun isFav(key: String) = favorites().contains(key)

    fun toggleFav(key: String): Boolean {
        val s = favorites().toMutableSet()
        val added = if (s.remove(key)) false else { s.add(key); true }
        favCache = s
        sp.edit().putStringSet("favs", HashSet(s)).apply()
        return added
    }

    fun position(key: String): Long = sp.getLong("pos_" + key.hashCode(), 0L)
    fun savePosition(key: String, pos: Long) = sp.edit().putLong("pos_" + key.hashCode(), pos).apply()

    /** Length of a movie or episode, saved with the watch spot so "time left" can be shown. */
    fun duration(key: String): Long = sp.getLong("dur_" + key.hashCode(), 0L)
    fun watched(key: String): Boolean = sp.getBoolean("done_" + key.hashCode(), false)
    fun saveProgress(key: String, pos: Long, dur: Long) =
        sp.edit().putLong("pos_" + key.hashCode(), pos).putLong("dur_" + key.hashCode(), dur).apply()
    fun setWatched(key: String) = sp.edit().putBoolean("done_" + key.hashCode(), true).putLong("pos_" + key.hashCode(), 0L).apply()
    /** 0–100, or null when unknown. */
    fun percent(key: String): Int? {
        val d = duration(key)
        return if (d <= 0) null else (position(key) * 100 / d).toInt().coerceIn(0, 100)
    }
    /** "S2 E3" of the episode last watched in a series. */
    fun lastCode(seriesKey: String): String = str("code_$seriesKey")
    fun setLastCode(seriesKey: String, code: String) = put("code_$seriesKey", code)

    fun recent(): List<String> = str("recent").split("\n").filter { it.isNotBlank() }
    fun addRecent(key: String) {
        val l = recent().toMutableList()
        l.remove(key)
        l.add(0, key)
        put("recent", l.take(40).joinToString("\n"))
    }
}
