package com.richpproductions.tv

import android.graphics.Bitmap
import android.graphics.Color
import android.text.InputType
import android.view.Gravity
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import org.json.JSONObject
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.random.Random

/**
 * Copy the whole app setup (playlist login, hidden categories and channels, favorites,
 * recently watched, resume spots) from one TV to another on the same Wi-Fi.
 *
 * Old TV: Settings → Copy to another TV → shows a code like "45-4821".
 * New TV: Copy from another TV → type that code → everything comes over and the playlist loads.
 *
 * Different house: scan the QR on the old TV to save a setup file on the phone,
 * then at the other house scan the new TV's QR and pick that file.
 */
object Transfer {
    private val PORTS = 8097..8100

    /** iPhones warn about every page that comes straight from a TV. */
    const val IPHONE_TIP = "iPhone says \"Not Private\"? Tap Show IP Address. It's just your TV."

    /** What was typed: the other TV's number (or whole address; null = search for it), the 4-digit code, and which port. */
    class Code(val host: String?, val pin: String, val port: Int?)

    /** Reads "361183", and also "36-1183", "36-1183-2" and "192.168.1.36-1183". Fire TV's number pad has no dash. */
    fun readCode(raw: String): Code? {
        val p = raw.trim().split('-', ' ', ':', '/', ',').filter { it.isNotBlank() }
        if (p.size >= 2) return Code(p[0], p[1], p.getOrNull(2)?.toIntOrNull())
        val d = p.firstOrNull() ?: return null
        if (d.length !in 4..7 || !d.all { it in '0'..'9' }) return null
        return Code(d.dropLast(4).ifEmpty { null }, d.takeLast(4), null)
    }

    fun qr(text: String, size: Int): Bitmap {
        val m = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, size, size, mapOf(EncodeHintType.MARGIN to 1))
        val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.RGB_565)
        for (x in 0 until size) for (y in 0 until size) bmp.setPixel(x, y, if (m[x, y]) Color.BLACK else Color.WHITE)
        return bmp
    }

    /** Restore from the text of a setup file. True if it worked. */
    fun restoreText(text: String): Boolean = try {
        val j = JSONObject(text.trim())
        // "RichpTV" is the original app name. It stays as the file marker so older setup files still work.
        if (j.optString("app") != "RichpTV" || !j.has("prefs")) false
        else { Prefs.importAll(j); true }
    } catch (_: Exception) { false }

    // ---------------- sending side ----------------

    private class Server(private val pin: String) {
        private var sock: ServerSocket? = null
        var port = 0; private set

        fun start(): Boolean {
            for (p in PORTS) { try { sock = ServerSocket(p); port = p; break } catch (_: Exception) {} }
            val s = sock ?: return false
            thread(isDaemon = true) {
                while (!s.isClosed) {
                    val c = try { s.accept() } catch (_: Exception) { break }
                    thread(isDaemon = true) { handle(c) }
                }
            }
            return true
        }

        fun stop() { try { sock?.close() } catch (_: Exception) {} }

        private fun handle(c: Socket) {
            try {
                c.soTimeout = 15000
                val first = c.getInputStream().bufferedReader().readLine() ?: return
                // TVs ask for /richptv-backup (older versions only know that one); phones use /setup-file.
                val ok = listOf("richptv-backup", "setup-file").any {
                    first.startsWith("GET /$it?pin=$pin ") || first.startsWith("GET /$it?pin=$pin&")
                }
                val download = ok && first.contains("&file=1")
                val body = (if (ok) Prefs.exportAll().toString(1) else """{"error":"wrong code"}""").toByteArray(Charsets.UTF_8)
                val out = c.getOutputStream()
                val disp = if (download) "Content-Disposition: attachment; filename=\"TheWatcher-setup.json\"\r\n" else ""
                out.write(("HTTP/1.1 ${if (ok) "200 OK" else "403 Forbidden"}\r\nContent-Type: application/json; charset=utf-8\r\n" +
                        disp + "Content-Length: ${body.size}\r\nConnection: close\r\n\r\n").toByteArray())
                out.write(body)
                out.flush()
            } catch (_: Exception) {
            } finally { try { c.close() } catch (_: Exception) {} }
        }
    }

    /** Shows the code for the other TV. Sharing stops when the box is closed. */
    fun showSend(a: AppCompatActivity) {
        if (!Prefs.hasPlaylist) { Toast.makeText(a, "Set up a playlist first.", Toast.LENGTH_LONG).show(); return }
        val ip = PhoneServer.localIp()
        val pin = Random.nextInt(1000, 10000).toString()
        val server = Server(pin)
        if (ip == null || !server.start()) {
            AlertDialog.Builder(a).setTitle("Copy to another TV")
                .setMessage("This TV needs to be on Wi-Fi (or the same network as the other TV) to copy its setup.")
                .setPositiveButton("OK", null).show()
            return
        }
        val last = ip.substringAfterLast('.')
        val portPart = if (server.port == PORTS.first) "" else "-${server.port - PORTS.first + 1}"
        val code = "$last-$pin$portPart"
        val fileUrl = "http://$ip:${server.port}/setup-file?pin=$pin&file=1"
        val same = TextView(a).apply {
            text = "SAME HOUSE\n\nOn the other TV choose\n\"Copy from another TV\" and enter:\n\n$last$pin\n\nIf that TV has an older version\nof the app, enter:  $code"
            textSize = 18f
            gravity = Gravity.CENTER
        }
        val qrImg = ImageView(a).apply { setImageBitmap(qr(fileUrl, 360)) }
        val other = TextView(a).apply {
            text = "ANOTHER HOUSE\nScan with your phone to save a setup file, then text it to the other house.\n$IPHONE_TIP"
            textSize = 16f
            gravity = Gravity.CENTER
        }
        val otherCol = LinearLayout(a).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            addView(other)
            addView(qrImg, LinearLayout.LayoutParams(360, 360).apply { topMargin = 16 })
        }
        val msg = LinearLayout(a).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(40, 30, 40, 10)
            addView(same, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
            addView(otherCol, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        }
        AlertDialog.Builder(a)
            .setTitle("Copy to another TV  ·  keep this open until it's done")
            .setView(msg)
            .setPositiveButton("Done", null)
            .setOnDismissListener { server.stop() }
            .show()
    }

    // ---------------- receiving side ----------------

    /** Asks for the code, copies everything over, then calls [onDone] (load the playlist there). */
    fun showReceive(a: AppCompatActivity, onDone: () -> Unit) {
        val input = EditText(a).apply {
            hint = "Code, like 454821"
            // Number pad (some have a dash, Fire TV's doesn't); Done key set before the keyboard opens, and no
            // full-screen keyboard so the Copy button stays visible.
            inputType = InputType.TYPE_CLASS_PHONE
            imeOptions = android.view.inputmethod.EditorInfo.IME_ACTION_DONE or
                         android.view.inputmethod.EditorInfo.IME_FLAG_NO_EXTRACT_UI or
                         android.view.inputmethod.EditorInfo.IME_FLAG_NO_FULLSCREEN
            textSize = 22f
            setSingleLine()
        }
        val box = LinearLayout(a).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 24, 48, 0)
            addView(TextView(a).apply {
                text = "SAME HOUSE: on your other TV go to Settings → Copy to another TV, then type the code it shows."
                textSize = 16f
            })
            addView(input)
        }
        // Another house: the phone uploads the setup file through this TV's phone page.
        var dialog: AlertDialog? = null
        val phone = PhoneServer { form ->
            a.runOnUiThread {
                val b = form["backup"] ?: return@runOnUiThread
                if (restoreText(b)) {
                    dialog?.dismiss()
                    Toast.makeText(a, "✓ Copied! Loading your channels…", Toast.LENGTH_LONG).show()
                    onDone()
                } else Toast.makeText(a, "That setup file didn't work.", Toast.LENGTH_LONG).show()
            }
        }
        val ip = PhoneServer.localIp()
        if (ip != null && phone.start()) {
            val url = "http://$ip:${phone.port}"
            box.addView(TextView(a).apply {
                text = "\nANOTHER HOUSE: scan this with the phone that has the setup file, then tap \"Choose setup file\".  ($url)\n$IPHONE_TIP"
                textSize = 16f
            })
            box.addView(ImageView(a).apply { setImageBitmap(qr(url, 300)) },
                LinearLayout.LayoutParams(300, 300).apply { topMargin = 10; gravity = Gravity.CENTER_HORIZONTAL })
        }
        dialog = AlertDialog.Builder(a)
            .setTitle("Copy from another TV  ·  replaces this TV's setup")
            .setView(android.widget.ScrollView(a).apply { addView(box) })
            .setPositiveButton("Copy") { _, _ -> fetch(a, input.text.toString(), onDone) }
            .setNegativeButton("Cancel", null)
            .setOnDismissListener { phone.stop() }
            .show()
        // Pressing Done / Next / Enter on the TV keyboard starts the copy right away.
        var started = false
        fun go() {
            if (started) return
            started = true
            val code = input.text.toString()
            dialog?.dismiss()
            fetch(a, code, onDone)
        }
        input.setOnEditorActionListener { _, _, _ -> go(); true }
        input.setOnKeyListener { _, keyCode, e ->
            if (e.action == android.view.KeyEvent.ACTION_UP &&
                (keyCode == android.view.KeyEvent.KEYCODE_ENTER || keyCode == android.view.KeyEvent.KEYCODE_NUMPAD_ENTER) &&
                input.text.isNotBlank()) { go(); true } else false
        }
        // If the keyboard is closed with Back, pressing Down from the box lands on Copy.
        dialog?.getButton(AlertDialog.BUTTON_POSITIVE)?.let { b ->
            b.id = android.view.View.generateViewId()
            input.nextFocusDownId = b.id
            b.setOnClickListener { go() }
        }
        input.requestFocus()
    }

    private fun fetch(a: AppCompatActivity, raw: String, onDone: () -> Unit) {
        val code = readCode(raw)
        if (code == null) {
            AlertDialog.Builder(a).setTitle("Copy didn't work")
                .setMessage("That code doesn't look right. Type it exactly like it shows on the other TV, for example 454821.")
                .setPositiveButton("OK", null).show()
            return
        }
        val hostPart = code.host
        val pin = code.pin
        val portIdx = code.port
        val mine = PhoneServer.localIp()
        if (mine == null && hostPart?.contains('.') != true) {
            AlertDialog.Builder(a).setTitle("Copy didn't work").setMessage("Connect this TV to Wi-Fi first.")
                .setPositiveButton("OK", null).show()
            return
        }
        val prefix = mine?.substringBeforeLast('.')
        val host = if (hostPart == null || hostPart.contains('.')) hostPart else "$prefix.$hostPart"
        val ports = if (portIdx != null) listOf(PORTS.first + portIdx - 1) else PORTS.toList()

        val progress = AlertDialog.Builder(a).setTitle("Copying…")
            .setMessage("Looking for the other TV. Keep its code box open.\n\nThis can take up to 30 seconds.")
            .setCancelable(false).show()
        a.lifecycleScope.launch {
            val result = withContext(Dispatchers.IO) {
                val http = OkHttpClient.Builder().connectTimeout(3, TimeUnit.SECONDS).readTimeout(15, TimeUnit.SECONDS).build()
                var wrongPin = false
                fun tryHost(h: String, ps: List<Int>): JSONObject? {
                    for (p in ps) {
                        try {
                            http.newCall(Request.Builder().url("http://$h:$p/richptv-backup?pin=$pin").build()).execute().use { r ->
                                if (r.code == 403) wrongPin = true
                                if (r.isSuccessful) {
                                    val j = JSONObject(r.body?.string() ?: "")
                                    if (j.optString("app") == "RichpTV") return j
                                }
                            }
                        } catch (_: Exception) { }
                    }
                    return null
                }
                if (host != null) tryHost(host, ports)?.let { return@withContext it }
                if (wrongPin) return@withContext "Wrong code. Check the last 4 numbers on the other TV."

                // Not where the code said: look for the other TV anywhere on this network.
                if (prefix != null) {
                    val quick = OkHttpClient.Builder().connectTimeout(700, TimeUnit.MILLISECONDS).readTimeout(10, TimeUnit.SECONDS).build()
                    val found = java.util.concurrent.atomic.AtomicReference<JSONObject?>(null)
                    val pool = java.util.concurrent.Executors.newFixedThreadPool(48)
                    for (i in 1..254) for (p in ports) pool.execute {
                        if (found.get() != null) return@execute
                        try {
                            quick.newCall(Request.Builder().url("http://$prefix.$i:$p/richptv-backup?pin=$pin").build()).execute().use { r ->
                                if (r.code == 403) wrongPin = true
                                if (r.isSuccessful) {
                                    val j = JSONObject(r.body?.string() ?: "")
                                    if (j.optString("app") == "RichpTV") found.compareAndSet(null, j)
                                }
                            }
                        } catch (_: Exception) { }
                    }
                    pool.shutdown()
                    pool.awaitTermination(40, TimeUnit.SECONDS)
                    found.get()?.let { return@withContext it }
                    if (wrongPin) return@withContext "Wrong code. Check the last 4 numbers on the other TV."
                }
                "Couldn't find the other TV.\n\n" +
                    "• Make sure its \"Copy to another TV\" box is still open.\n" +
                    "• Both TVs must be on the same Wi-Fi (this TV is $mine).\n" +
                    "• Open the box on the other TV again and type the new code.\n\n" +
                    "Another way: use the QR code and a setup file (works even on different Wi-Fi)."
            }
            progress.dismiss()
            if (result is JSONObject) {
                Prefs.importAll(result)
                Toast.makeText(a, "✓ Copied! Loading your channels…", Toast.LENGTH_LONG).show()
                onDone()
            } else {
                AlertDialog.Builder(a).setTitle("Copy didn't work").setMessage(result.toString())
                    .setPositiveButton("OK", null).show()
            }
        }
    }
}
