package com.richpproductions.tv

enum class Kind { LIVE, MOVIE, SERIES }

data class Item(
    val key: String,
    val name: String,
    val logo: String?,
    val group: String,
    val url: String?,
    val kind: Kind,
    val streamId: String? = null,
    val seriesId: String? = null,
    val epgId: String? = null,
    /** Episodes only: "3. The Witness", "48m  ·  Aired Mar 4, 2025" and "S2 E3". */
    val epTitle: String = "",
    val epInfo: String = "",
    val epCode: String = ""
)

data class EpgEntry(val title: String, val start: Long, val end: Long, val desc: String = "", val icon: String? = null)

data class Details(
    val title: String,
    val poster: String?,
    val backdrop: String?,
    val plot: String,
    val meta: String,
    val cast: String
)
