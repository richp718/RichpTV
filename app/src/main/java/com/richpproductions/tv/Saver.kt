package com.richpproductions.tv

import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.WindowManager
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Screens for browsing. After [IDLE_MS] without a button press the poster screen saver comes up. */
abstract class BrowseActivity : AppCompatActivity() {
    override fun attachBaseContext(base: android.content.Context) {
        super.attachBaseContext(base)
        fitScreen(base)?.let { applyOverrideConfiguration(it) }
    }

    private val idle = Handler(Looper.getMainLooper())
    private val idleCheck = Runnable { onIdle() }
    private var saverStarted = false
    /** True during onResume when the screen saver was just closed, so the highlight can stay where it was. */
    protected var fromSaver = false
        private set

    protected open fun saverAllowed() = true

    override fun onResume() {
        super.onResume()
        fromSaver = saverStarted
        saverStarted = false
        restartIdle()
    }

    override fun onPause() {
        idle.removeCallbacks(idleCheck)
        super.onPause()
    }

    override fun onUserInteraction() {
        super.onUserInteraction()
        restartIdle()
    }

    private fun restartIdle() {
        // a TV's own screen saver often starts at 5 minutes, which would beat ours
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        idle.removeCallbacks(idleCheck)
        idle.postDelayed(idleCheck, IDLE_MS)
    }

    private fun onIdle() {
        val posters = Repo.movies.isNotEmpty() || Repo.series.isNotEmpty()
        if (saverAllowed() && posters && hasWindowFocus()) {
            saverStarted = true
            startActivity(Intent(this, SaverActivity::class.java))
        } else {
            // nothing to show, or a box is open: let the TV's own screen saver take over
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    companion object { const val IDLE_MS = 6 * 60_000L }
}

/** The loading screen's drifting posters as a screen saver. Any button closes it. */
class SaverActivity : AppCompatActivity() {
    private lateinit var show: LoadingShow

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Prefs.init(this)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).hide(WindowInsetsCompat.Type.systemBars())
        show = LoadingShow(this, saver = true)
        setContentView(show)
        show.start(lifecycleScope) { withContext(Dispatchers.Default) { LoadingPicks.choose() } }
        // after a while let the TV go to sleep like it normally would
        show.postDelayed({ show.keepScreenOn = false }, AWAKE_MS)
    }

    override fun onStop() {
        super.onStop()
        finish()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        // close when the button comes back up, so the press does nothing on the screen underneath
        if (event.keyCode == KeyEvent.KEYCODE_VOLUME_UP || event.keyCode == KeyEvent.KEYCODE_VOLUME_DOWN ||
            event.keyCode == KeyEvent.KEYCODE_VOLUME_MUTE) return super.dispatchKeyEvent(event)
        if (event.action == KeyEvent.ACTION_UP) finish()
        return true
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.action == MotionEvent.ACTION_UP) finish()
        return true
    }

    companion object { private const val AWAKE_MS = 60 * 60_000L }
}
