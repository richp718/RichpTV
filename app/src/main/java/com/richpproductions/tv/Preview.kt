package com.richpproductions.tv

import android.content.Context
import android.view.View
import android.widget.TextView
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.PlayerView

/** Builds the player and hands a running one from the preview box to the full screen. */
@OptIn(UnstableApi::class)
object Players {
    class Running(val key: String, val player: ExoPlayer, val attempt: Int)
    private var waiting: Running? = null

    fun build(c: Context): ExoPlayer {
        val app = c.applicationContext
        val http = DefaultHttpDataSource.Factory().setUserAgent(Repo.UA)
            .setAllowCrossProtocolRedirects(true).setConnectTimeoutMs(15000).setReadTimeoutMs(20000)
        return ExoPlayer.Builder(app).setMediaSourceFactory(DefaultMediaSourceFactory(DefaultDataSource.Factory(app, http))).build()
    }

    fun leave(r: Running) { waiting?.player?.release(); waiting = r }

    /** The waiting player if it is on [key]; any other one is shut down. */
    fun take(key: String?): Running? {
        val r = waiting ?: return null
        waiting = null
        if (r.key == key) return r
        r.player.release()
        return null
    }
}

/** One small live picture. Only ever one stream, so logins with a single connection keep working. */
@OptIn(UnstableApi::class)
class Preview(private val view: PlayerView, private val hint: TextView, private val idleText: String,
              /** Channel logo shown while nothing is playing. */ private val cover: View) {
    private var player: ExoPlayer? = null
    var key: String? = null
        private set
    private var urls: List<Pair<String, Boolean>> = emptyList()
    private var attempt = 0

    private val listener = object : Player.Listener {
        override fun onPlaybackStateChanged(state: Int) { if (state == Player.STATE_READY) { hint.visibility = View.GONE; cover.visibility = View.INVISIBLE } }
        override fun onPlayerError(error: PlaybackException) {
            attempt++
            if (attempt < urls.size) open() else say("This channel isn't playing right now.\nPress OK to try again.").also { release() }
        }
    }

    init { say(idleText) }

    private fun say(t: String) { hint.text = t; hint.visibility = View.VISIBLE; cover.visibility = View.VISIBLE }

    private var name = ""
    /** Tells which channel is on in the box when the highlight has moved to another one. */
    fun mark(focused: Item) {
        val label = (view.parent as View).findViewById<TextView>(R.id.previewName) ?: return
        label.text = "Playing: $name"
        label.show(key != null && key != focused.key)
    }

    fun start(ch: Item) {
        val p = player ?: Players.build(view.context).also { it.addListener(listener); view.player = it; player = it }
        key = ch.key
        name = ch.name
        mark(ch)
        urls = Repo.streamCandidates(ch)
        attempt = 0
        say("Loading ${ch.name}…")
        p.playWhenReady = true
        open()
    }

    private fun open() {
        val (url, hls) = urls.getOrNull(attempt) ?: return
        val b = MediaItem.Builder().setUri(url)
        if (hls) b.setMimeType(MimeTypes.APPLICATION_M3U8)
        player?.setMediaItem(b.build())
        player?.prepare()
    }

    private fun release() { view.player = null; player?.release(); player = null; key = null
        (view.parent as View).findViewById<View>(R.id.previewName)?.show(false) }

    fun stop() { release(); say(idleText) }

    /** Full screen: keep the same stream running if it is this channel, so it doesn't load twice. */
    fun handOver(ch: Item) {
        val p = player
        if (p != null && key == ch.key && p.playbackState == Player.STATE_READY) {
            p.removeListener(listener)
            view.player = null
            Players.leave(Players.Running(ch.key, p, attempt))
            player = null
            key = null
        }
        stop()
    }
}
