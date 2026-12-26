package com.richpproductions.tv

enum class Kind { LIVE, MOVIE, SERIES }

data class Item(
    val key: String,
    val name: String,
    val logo: String?,
    val group: String,
    /** Where it plays from. Big playlists have hundreds of thousands of these, so the address is only written out when needed. */
    val src: String?,
    val kind: Kind,
    val streamId: String? = null,
    val seriesId: String? = null,
    val epgId: String? = null,
    /** Episodes only: "3. The Witness", "48m  ·  Aired Mar 4, 2025" and "S2 E3". */
    val epTitle: String = "",
    val epInfo: String = "",
    val epCode: String = ""
) {
    val url: String? get() = when {
        src == IN_KEY -> key.substring(2)
        src != null && src.startsWith(BUILT) -> Repo.builtUrl(kind, streamId, src.substring(BUILT.length))
        else -> src
    }

    companion object {
        /** The key already holds the address ("L:http://…"). */
        const val IN_KEY = "="
        /** Followed by the file ending; the rest comes from the login. */
        const val BUILT = "~"
    }
}

data class EpgEntry(val title: String, val start: Long, val end: Long, val desc: String = "", val icon: String? = null)

data class Details(
    val title: String,
    val poster: String?,
    val backdrop: String?,
    val plot: String,
    val meta: String,
    val cast: String
)
