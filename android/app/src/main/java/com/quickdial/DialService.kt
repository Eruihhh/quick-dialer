package com.quickdial

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.provider.CallLog
import android.telecom.TelecomManager
import android.telephony.PhoneStateListener
import android.telephony.TelephonyManager
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 前台服务：在局域网监听 HTTP 端口，收到指令后直接拨出电话。
 *
 * 接口（全部 GET，返回 JSON）：
 *   /ping                         探活
 *   /dial?number=13800138000      直接拨出
 *   /status                       当前通话状态与时长
 *
 * 关于“接通判定”：
 * 系统对外呼只报 OFFHOOK（拨出即触发），振铃和接通分不开，所以通话进行中
 * 只报 elapsed（已拨出秒数），duration 一律为 0；挂断后查系统通话记录
 * （CallLog.DURATION 是接通后的真实通话秒数，未接/拒接为 0）再给出
 * duration / answered。没有「通话记录」权限时退回按时长估算（source=timer）。
 */
class DialService : Service() {

    companion object {
        const val PORT = 8723
        private const val CH_ID = "quickdial"
        private const val NOTI_ID = 1001

        @Volatile var running = false
        @Volatile var lastNumber = ""
        @Volatile var lastState = "idle"          // idle | dialing | ringing（进行中，含振铃/通话）
        @Volatile var lastDuration = 0            // 通话时长（秒）；仅接通后有值，未接为 0
        @Volatile var lastElapsed = 0             // 本次从拨出到挂断的总秒数（含振铃）
        @Volatile var lastAnswered: Boolean? = null
        @Volatile var lastSource = ""             // calllog | timer | ""
        @Volatile var resolving = false           // true = 已挂断，正在查通话记录确认结果
        @Volatile var lastAt = 0L
        @Volatile var lastError = ""
    }

    private var server: ServerSocket? = null
    private val alive = AtomicBoolean(false)
    private var callStartAt = 0L      // OFFHOOK 回调时刻（兜底计时起点）
    private var dialAt = 0L           // /dial 发出时刻
    @Volatile private var seq = 0     // 每次拨号/结束后递增，丢弃过期的查记录结果
    private var tm: TelephonyManager? = null
    private var listener: PhoneStateListener? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        running = true
        startForeground(NOTI_ID, buildNotification())
        watchCallState()
        startServer()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = START_STICKY

    override fun onDestroy() {
        alive.set(false)
        try { server?.close() } catch (_: Exception) {}
        @Suppress("DEPRECATION")
        try { tm?.listen(listener, PhoneStateListener.LISTEN_NONE) } catch (_: Exception) {}
        running = false
        super.onDestroy()
    }

    // ---------------- 通知 ----------------

    private fun buildNotification(): Notification {
        val nm = getSystemService(NotificationManager::class.java)
        if (nm.getNotificationChannel(CH_ID) == null) {
            nm.createNotificationChannel(
                NotificationChannel(CH_ID, "外呼服务", NotificationManager.IMPORTANCE_LOW)
            )
        }
        val open = Intent(this, MainActivity::class.java)
        val pi = PendingIntent.getActivity(
            this, 0, open,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return Notification.Builder(this, CH_ID)
            .setContentTitle("快捷拨号 · 待命")
            .setContentText("监听 $PORT 端口，等待电脑端指令")
            .setSmallIcon(android.R.drawable.sym_action_call)
            .setOngoing(true)
            .setContentIntent(pi)
            .build()
    }

    // ---------------- 通话状态 ----------------

    @Suppress("DEPRECATION")
    private fun watchCallState() {
        tm = getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager ?: return
        val l = object : PhoneStateListener() {
            override fun onCallStateChanged(state: Int, phoneNumber: String?) {
                when (state) {
                    TelephonyManager.CALL_STATE_OFFHOOK -> {
                        // 外呼一拨出就会收到 OFFHOOK，此时可能在振铃也可能已接通，系统不区分。
                        // 所以这里只标记“进行中”，真实结果等挂断后由通话记录确认。
                        if (callStartAt == 0L) callStartAt = System.currentTimeMillis()
                        lastState = "ringing"
                    }
                    TelephonyManager.CALL_STATE_IDLE -> {
                        val ended = System.currentTimeMillis()
                        if (callStartAt > 0L) {
                            val start = if (dialAt > 0L) dialAt else callStartAt
                            lastElapsed = ((ended - start) / 1000).toInt().coerceAtLeast(0)
                            callStartAt = 0L
                            // 状态先保持“进行中”，等通话记录查完再切 idle，
                            // 这样两端客户端都会等最终结果，不会先按 0 秒记成未接
                            resolving = true
                            lastAnswered = null
                            lastSource = ""
                            val my = ++seq
                            Thread({ resolveCall(start, ended, my) }, "qd-resolve").start()
                        } else {
                            dialAt = 0L
                            lastState = "idle"
                            lastAt = ended
                        }
                    }
                    TelephonyManager.CALL_STATE_RINGING -> lastState = "ringing"
                }
            }
        }
        listener = l
        try { tm?.listen(l, PhoneStateListener.LISTEN_CALL_STATE) } catch (_: Exception) {}
    }

    private fun digitsOf(s: String?): String {
        val d = (s ?: "").filter { it.isDigit() }
        // 手机号按后 11 位比，兼容 +86 / 区号写法
        return if (d.length > 11) d.takeLast(11) else d
    }

    /**
     * 查系统通话记录，取刚才这通电话的真实通话秒数。
     * CallLog.DURATION 只算接通后的时间，对方拒接/没人接为 0。
     * 查不到（无权限 / 系统还没写入）返回 null。
     */
    private fun lookupCallLog(startAt: Long, endedAt: Long): Int? {
        if (checkSelfPermission(Manifest.permission.READ_CALL_LOG)
            != PackageManager.PERMISSION_GRANTED) return null
        val want = digitsOf(lastNumber)
        val since = startAt - 2000L
        repeat(4) { attempt ->
            if (attempt > 0) Thread.sleep(350L)
            try {
                val cur = contentResolver.query(
                    CallLog.Calls.CONTENT_URI,
                    arrayOf(CallLog.Calls.NUMBER, CallLog.Calls.DURATION, CallLog.Calls.DATE),
                    CallLog.Calls.DATE + " >= ?",
                    arrayOf(since.toString()),
                    CallLog.Calls.DATE + " DESC"
                )
                cur?.use { c ->
                    var n = 0
                    while (c.moveToNext() && n < 8) {
                        n++
                        val num = digitsOf(c.getString(0))
                        val dur = c.getInt(1).coerceAtLeast(0)
                        val date = c.getLong(2)
                        if (date > endedAt + 3000L) continue
                        if (want.isNotEmpty() && num != want) continue
                        return dur
                    }
                }
            } catch (_: Exception) {}
        }
        return null
    }

    private fun resolveCall(startAt: Long, endedAt: Long, mySeq: Int) {
        val talk = lookupCallLog(startAt, endedAt)
        if (mySeq != seq) return   // 期间又拨了新电话，这次结果作废
        if (talk != null) {
            lastDuration = talk
            lastAnswered = talk > 0
            lastSource = "calllog"
        } else {
            // 没授权通话记录或系统没写记录：只能按拨出时长估算（含振铃，兜底）
            val raw = ((endedAt - startAt) / 1000).toInt().coerceAtLeast(0)
            lastDuration = raw
            lastAnswered = raw >= 2
            lastSource = "timer"
        }
        dialAt = 0L
        resolving = false
        lastAt = endedAt
        lastState = "idle"
    }

    // ---------------- HTTP 服务 ----------------

    private fun startServer() {
        alive.set(true)
        Thread({
            try {
                val ss = ServerSocket()
                ss.reuseAddress = true
                ss.bind(InetSocketAddress(PORT))
                server = ss
                while (alive.get()) {
                    // accept 抛异常（ECONNABORTED 等）不能退出监听循环，只跳过这一次
                    val sock: Socket = try { ss.accept() } catch (e: Exception) { continue }
                    Thread({ handle(sock) }).apply { isDaemon = true }.start()
                }
            } catch (e: Exception) {
                lastError = "监听失败: ${e.message}"
                lastState = "error"
            }
        }, "qd-http").apply { isDaemon = true }.start()
    }

    private fun handle(sock: Socket) {
        try {
            sock.use { s ->
                s.soTimeout = 6000
                val reader = BufferedReader(InputStreamReader(s.getInputStream(), "UTF-8"))
                val requestLine = reader.readLine() ?: return
                var guard = 0
                while (guard++ < 50) {
                    val h = reader.readLine() ?: break
                    if (h.isEmpty()) break
                }
                val path = requestLine.split(" ").getOrNull(1) ?: "/"
                write(s, route(path))
            }
        } catch (e: Exception) {
            try { sock.getOutputStream().write(
                "HTTP/1.1 500 Error\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}"
                    .toByteArray(Charsets.UTF_8)
            ) } catch (_: Exception) {}
        }
    }

    private fun route(path: String): String {
        val qIdx = path.indexOf('?')
        val p = if (qIdx >= 0) path.substring(0, qIdx) else path
        val q = if (qIdx >= 0) parseQuery(path.substring(qIdx + 1)) else emptyMap()

        return when (p) {
            "/ping" -> "{\"ok\":true,\"app\":\"quickdial\",\"port\":$PORT}"
            "/status" -> statusJson()
            "/dial" -> {
                val num = (q["number"] ?: "").trim()
                if (num.isEmpty()) {
                    "{\"ok\":false,\"msg\":\"缺少 number 参数\"}"
                } else {
                    val ok = placeCall(num)
                    if (ok) {
                        val now = System.currentTimeMillis()
                        seq++
                        lastNumber = num
                        lastState = "dialing"
                        lastAt = now
                        dialAt = now
                        callStartAt = 0L
                        lastDuration = 0
                        lastElapsed = 0
                        lastAnswered = null
                        resolving = false
                        lastSource = ""
                        lastError = ""
                        "{\"ok\":true,\"number\":\"$num\"}"
                    } else {
                        val m = lastError.replace("\"", "'")
                        "{\"ok\":false,\"msg\":\"$m\"}"
                    }
                }
            }
            else -> "{\"ok\":false,\"msg\":\"not found\"}"
        }
    }

    private fun statusJson(): String {
        val now = System.currentTimeMillis()
        val inCall = callStartAt > 0L
        val startAt = if (dialAt > 0L) dialAt else callStartAt
        val elapsed = if (inCall || (lastState == "dialing" && dialAt > 0L))
            ((now - startAt) / 1000).toInt().coerceAtLeast(0)
        else lastElapsed
        // 进行中（含确认结果期间）不给时长，避免把振铃算成通话
        val dur = if (inCall) 0 else lastDuration
        val ans = if (inCall || resolving) "null"
        else if (lastAnswered == true) "true" else if (lastAnswered == false) "false" else "null"
        return "{\"ok\":true,\"state\":\"$lastState\",\"number\":\"$lastNumber\"," +
               "\"duration\":$dur,\"elapsed\":$elapsed,\"answered\":$ans," +
               "\"resolving\":$resolving,\"source\":\"$lastSource\",\"at\":$lastAt}"
    }

    private fun placeCall(number: String): Boolean {
        if (checkSelfPermission(Manifest.permission.CALL_PHONE) != PackageManager.PERMISSION_GRANTED) {
            lastError = "CALL_PHONE 权限未授予"
            return false
        }
        val uri = Uri.parse("tel:" + Uri.encode(number))
        val savedSim = SimHelper.getSaved(this)
        val simHandle = SimHelper.resolvePhoneAccountHandle(this)

        // 首选 TelecomManager：官方拨号入口，后台也能起；传入指定 PhoneAccountHandle 可跳过双卡选卡弹窗
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                val telecom = getSystemService(TelecomManager::class.java)
                if (telecom != null) {
                    val extras = Bundle()
                    if (simHandle != null) {
                        extras.putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, simHandle)
                    }
                    if (savedSim.slotIndex >= 0) {
                        extras.putInt("com.android.phone.extra.slot", savedSim.slotIndex)
                        extras.putInt("simSlot", savedSim.slotIndex)
                    }
                    if (savedSim.subId >= 0) {
                        extras.putInt("subscription", savedSim.subId)
                    }
                    telecom.placeCall(uri, extras)
                    return true
                }
            } catch (e: Exception) {
                lastError = "placeCall 失败: ${e.message}"
            }
        }

        // 兜底：ACTION_CALL（同样附加 SIM 卡选择参数，兼容各厂商 ROM）
        return try {
            val i = Intent(Intent.ACTION_CALL, uri)
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            if (simHandle != null) {
                i.putExtra(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, simHandle)
            }
            if (savedSim.slotIndex >= 0) {
                i.putExtra("com.android.phone.extra.slot", savedSim.slotIndex)
                i.putExtra("simSlot", savedSim.slotIndex)
            }
            if (savedSim.subId >= 0) {
                i.putExtra("subscription", savedSim.subId)
            }
            startActivity(i)
            true
        } catch (e: Exception) {
            lastError = "ACTION_CALL 失败: ${e.message}"
            false
        }
    }

    private fun write(s: Socket, body: String) {
        val bytes = body.toByteArray(Charsets.UTF_8)
        val head = "HTTP/1.1 200 OK\r\n" +
                "Content-Type: application/json; charset=utf-8\r\n" +
                "Content-Length: ${bytes.size}\r\n" +
                "Access-Control-Allow-Origin: *\r\n" +
                "Connection: close\r\n\r\n"
        val out = s.getOutputStream()
        out.write(head.toByteArray(Charsets.UTF_8))
        out.write(bytes)
        out.flush()
    }

    private fun parseQuery(qs: String): Map<String, String> {
        val m = HashMap<String, String>()
        for (pair in qs.split("&")) {
            if (pair.isEmpty()) continue
            val i = pair.indexOf('=')
            if (i < 0) {
                m[pair] = ""
            } else {
                m[URLDecoder.decode(pair.substring(0, i), "UTF-8")] =
                    URLDecoder.decode(pair.substring(i + 1), "UTF-8")
            }
        }
        return m
    }
}
