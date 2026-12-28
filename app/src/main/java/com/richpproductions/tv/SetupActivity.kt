package com.richpproductions.tv

import android.graphics.Bitmap
import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter

class SetupActivity : AppCompatActivity() {

    private var mode = "xtream"
    /** The playlist being changed, or null when adding one. */
    private var editing: Prefs.Playlist? = null
    private lateinit var name: EditText
    private lateinit var m3u: EditText
    private lateinit var epgUrl: EditText
    private lateinit var server: EditText
    private lateinit var user: EditText
    private lateinit var pass: EditText
    private lateinit var err: TextView
    private lateinit var btnX: Button
    private lateinit var btnM: Button
    private var phone: PhoneServer? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Prefs.init(this)
        setContentView(R.layout.activity_setup)
        m3u = findViewById(R.id.m3uUrl)
        epgUrl = findViewById(R.id.epgUrl)
        server = findViewById(R.id.server)
        user = findViewById(R.id.user)
        pass = findViewById(R.id.pass)
        err = findViewById(R.id.err)
        btnX = findViewById(R.id.btnXtream)
        btnM = findViewById(R.id.btnM3u)

        name = findViewById(R.id.plName)

        if (Prefs.hasPlaylist) {
            // copying a whole setup replaces every playlist, so here it is only offered on a fresh TV (Settings has it too)
            findViewById<View>(R.id.copyFrom).visibility = View.GONE
            if (intent.getBooleanExtra(EXTRA_EDIT, false)) {
                val e = Prefs.playlist().also { editing = it }
                mode = e.mode
                name.setText(e.name)
                findViewById<TextView>(R.id.setupTitle).text = "Change this playlist"
                // the saved login isn't shown: anything left empty stays as it was
                fun keep(f: EditText, what: String, saved: String) { if (saved.isNotEmpty()) f.hint = "$what  (leave empty to keep the saved one)" }
                keep(m3u, "M3U link", Prefs.m3uUrl)
                keep(epgUrl, "TV guide link", Prefs.epgUrl)
                keep(server, "Server", Prefs.server)
                keep(user, "Username", Prefs.user)
                keep(pass, "Password", Prefs.pass)
            } else findViewById<TextView>(R.id.setupTitle).text = "Add another playlist"
        }
        setMode(mode)

        btnX.setOnClickListener { setMode("xtream") }
        btnM.setOnClickListener { setMode("m3u") }
        findViewById<Button>(R.id.save).setOnClickListener { save() }
        findViewById<Button>(R.id.copyFrom).setOnClickListener {
            Transfer.showReceive(this) { setResult(RESULT_OK); finish() }
        }

        startPhoneServer()
        btnX.requestFocus()
    }

    private fun setMode(m: String) {
        mode = m
        btnX.isSelected = m == "xtream"
        btnM.isSelected = m == "m3u"
        m3u.visibility = if (m == "m3u") View.VISIBLE else View.GONE
        epgUrl.visibility = m3u.visibility
        val x = if (m == "xtream") View.VISIBLE else View.GONE
        server.visibility = x; user.visibility = x; pass.visibility = x
        err.text = ""
    }

    private fun save() {
        fun value(f: EditText, saved: String) = f.text.toString().trim().ifEmpty { if (editing != null) saved else "" }
        val link = value(m3u, Prefs.m3uUrl); val guide = value(epgUrl, Prefs.epgUrl)
        val srv = value(server, Prefs.server); val usr = value(user, Prefs.user); val pw = value(pass, Prefs.pass)
        if (mode == "m3u" && link.isEmpty()) { err.text = "Please enter your M3U link."; return }
        if (mode == "xtream" && (srv.isEmpty() || usr.isEmpty())) { err.text = "Please enter the server and username."; return }
        if (editing == null) {
            val same = if (Prefs.hasPlaylist) Prefs.findPlaylist(mode, link, srv, usr, pw) else null
            if (same != null) Prefs.usePlaylist(same) else Prefs.addPlaylist()
        }
        if (mode == "m3u") { Prefs.m3uUrl = link; Prefs.epgUrl = guide }
        else { Prefs.server = srv; Prefs.user = usr; Prefs.pass = pw }
        Prefs.mode = mode
        val n = name.text.toString().trim()
        if (n.isNotEmpty() || editing != null) Prefs.playlistName = n
        setResult(RESULT_OK)
        finish()
    }

    companion object { const val EXTRA_EDIT = "edit" }

    private fun startPhoneServer() {
        val urlView = findViewById<TextView>(R.id.phoneUrl)
        val qr = findViewById<ImageView>(R.id.qr)
        val ip = PhoneServer.localIp()
        val fresh = !Prefs.hasPlaylist
        val s = PhoneServer(setupFile = fresh) { form ->
            runOnUiThread {
                if (isFinishing) return@runOnUiThread
                if (fresh) form["backup"]?.let { b ->
                    if (Transfer.restoreText(b)) { setResult(RESULT_OK); finish() }
                    else err.text = "That setup file didn't work. Try saving it again from the other TV."
                    return@runOnUiThread
                }
                val m = form["mode"] ?: "xtream"
                setMode(m)
                form["m3u"]?.let { m3u.setText(it) }
                form["epg"]?.let { epgUrl.setText(it) }
                form["server"]?.let { server.setText(it) }
                form["user"]?.let { user.setText(it) }
                form["pass"]?.let { pass.setText(it) }
                form["name"]?.takeIf { it.isNotBlank() }?.let { name.setText(it) }
                save()
            }
        }
        if (ip == null || !s.start()) {
            qr.visibility = View.GONE
            urlView.text = "Connect the TV to Wi-Fi to set up with your phone."
            return
        }
        phone = s
        val url = "http://$ip:${s.port}"
        urlView.text = "Scan with your phone camera, or open\n$url\n(phone and TV on the same Wi-Fi)\n\n${Transfer.IPHONE_TIP}" +
            if (fresh) "\n\nGot a setup file from another TV? Scan this too, then choose the file." else ""
        qr.setImageBitmap(Transfer.qr(url, 400))
    }

    override fun onDestroy() {
        phone?.stop()
        super.onDestroy()
    }
}
