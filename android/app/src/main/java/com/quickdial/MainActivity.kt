package com.quickdial

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.net.Inet4Address
import java.net.NetworkInterface

class MainActivity : Activity() {

    private lateinit var tvStatus: TextView
    private lateinit var tvIp: TextView
    private lateinit var tvLast: TextView
    private lateinit var btnService: Button
    private lateinit var btnPerm: Button

    private val handler = Handler(Looper.getMainLooper())
    // 必需：拨号 + 读通话状态 + 读通话记录（挂断后判断是否接通、取真实通话时长）
    private val needPerms = arrayOf(
        Manifest.permission.CALL_PHONE,
        Manifest.permission.READ_PHONE_STATE,
        Manifest.permission.READ_CALL_LOG
    )
    private val perms = needPerms + arrayOf(Manifest.permission.POST_NOTIFICATIONS)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(buildUi())
        UpdateChecker.checkAsync(this, manual = false)
    }

    override fun onResume() {
        super.onResume()
        handler.post(tick)
    }

    override fun onPause() {
        super.onPause()
        handler.removeCallbacks(tick)
    }

    private val tick = object : Runnable {
        override fun run() {
            refresh()
            handler.postDelayed(this, 1000)
        }
    }

    // ---------------- UI ----------------

    private fun buildUi(): View {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(28), dp(20), dp(28))
            setBackgroundColor(Color.parseColor("#F7F7F5"))
        }

        root.addView(TextView(this).apply {
            text = "快捷拨号"
            textSize = 20f
            setTextColor(Color.parseColor("#2C2C2A"))
            setTypeface(typeface, Typeface.BOLD)
        })

        root.addView(TextView(this).apply {
            text = "手机端 · 接收电脑指令并自动拨出"
            textSize = 12f
            setTextColor(Color.parseColor("#888780"))
            setPadding(0, dp(4), 0, dp(20))
        })

        // 状态卡片
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(16), dp(16), dp(16))
            background = rounded("#FFFFFF", "#E8E7E3")
        }

        tvStatus = TextView(this).apply {
            text = "服务未启动"
            textSize = 15f
            setTextColor(Color.parseColor("#2C2C2A"))
            setTypeface(typeface, Typeface.BOLD)
        }
        card.addView(tvStatus)

        tvIp = TextView(this).apply {
            text = "—"
            textSize = 22f
            setTextColor(Color.parseColor("#185FA5"))
            setTypeface(Typeface.MONOSPACE, Typeface.BOLD)
            setPadding(0, dp(10), 0, dp(2))
        }
        card.addView(tvIp)

        card.addView(TextView(this).apply {
            text = "在电脑客户端里填入上面的地址"
            textSize = 11f
            setTextColor(Color.parseColor("#B4B2A9"))
        })

        root.addView(card)
        root.addView(space(14))

        btnPerm = Button(this).apply {
            text = "授予权限"
            textSize = 14f
            setTextColor(Color.parseColor("#185FA5"))
            background = rounded("#E6F1FB", "#B5D4F4")
            setOnClickListener { requestPermissions(perms, 1) }
        }
        root.addView(btnPerm, lp())
        root.addView(space(10))

        btnService = Button(this).apply {
            text = "启动服务"
            textSize = 15f
            setTextColor(Color.WHITE)
            background = rounded("#185FA5", "#185FA5")
            setOnClickListener { toggleService() }
        }
        root.addView(btnService, lp())
        root.addView(space(20))

        tvLast = TextView(this).apply {
            text = "最近通话：无"
            textSize = 13f
            setTextColor(Color.parseColor("#5F5E5A"))
            setLineSpacing(dp(4).toFloat(), 1f)
        }
        root.addView(tvLast)

        val btnCheckUpdate = Button(this).apply {
            text = "检查更新"
            textSize = 13f
            setTextColor(Color.parseColor("#185FA5"))
            background = rounded("#FFFFFF", "#E8E7E3")
            setOnClickListener { UpdateChecker.checkAsync(this@MainActivity, manual = true) }
        }
        root.addView(space(14))
        root.addView(btnCheckUpdate, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(42)
        ))

        root.addView(TextView(this).apply {
            text = "\n提示：「电话」「通话状态」「通话记录」三项权限都要给。" +
                    "通话记录用于挂断后判断是否真正接通、扣除振铃时间；不给会退回按拨出时长估算。\n" +
                    "MIUI / EMUI / ColorOS 需要在系统设置里允许本应用" +
                    "「自启动」和「后台运行」，否则锁屏后服务会被杀掉。"
            textSize = 11f
            setTextColor(Color.parseColor("#B4B2A9"))
            setLineSpacing(dp(3).toFloat(), 1f)
        })

        return ScrollView(this).apply { addView(root) }
    }

    private fun refresh() {
        val running = DialService.running
        tvStatus.text = if (running) "服务运行中 · 端口 ${DialService.PORT}" else "服务未启动"
        tvStatus.setTextColor(Color.parseColor(if (running) "#0F6E56" else "#2C2C2A"))
        btnService.text = if (running) "停止服务" else "启动服务"
        btnService.background = rounded(
            if (running) "#A32D2D" else "#185FA5",
            if (running) "#A32D2D" else "#185FA5"
        )

        val ip = localIp()
        tvIp.text = if (running && ip != null) "$ip:${DialService.PORT}" else "—"

        val granted = needPerms.count {
            checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED
        }
        btnPerm.text = if (granted == needPerms.size) "权限已授予" else "授予权限（$granted/${needPerms.size}）"
        btnPerm.isEnabled = granted < needPerms.size

        val n = DialService.lastNumber
        if (n.isEmpty()) {
            tvLast.text = "最近通话：无"
        } else {
            val st = when {
                DialService.resolving -> "正在确认是否接通…"
                DialService.lastState == "error" -> "异常：" + DialService.lastError
                DialService.lastState == "dialing" -> "正在拨出"
                DialService.lastState == "ringing" || DialService.lastState == "offhook" ->
                    "拨出中（振铃 / 通话）"
                DialService.lastState == "idle" -> when (DialService.lastAnswered) {
                    true -> "已接通"
                    false -> "未接通"
                    else -> "已结束"
                }
                else -> "已结束"
            }
            val tail = when {
                DialService.lastState != "idle" || DialService.resolving -> ""
                DialService.lastAnswered == true -> " · 通话 ${DialService.lastDuration} 秒"
                DialService.lastSource == "timer" -> "（未授权通话记录，时长按拨出估算）"
                else -> ""
            }
            tvLast.text = "最近通话：$n\n状态：$st$tail"
        }
    }

    private fun toggleService() {
        if (DialService.running) {
            stopService(Intent(this, DialService::class.java))
            handler.postDelayed({ refresh() }, 200)
        } else {
            if (checkSelfPermission(Manifest.permission.CALL_PHONE)
                != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(perms, 1)
                return
            }
            val i = Intent(this, DialService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(i)
            else startService(i)
            handler.postDelayed({ refresh() }, 300)
        }
    }

    // ---------------- 工具 ----------------

    private fun localIp(): String? {
        try {
            for (nif in NetworkInterface.getNetworkInterfaces()) {
                if (!nif.isUp || nif.isLoopback) continue
                for (addr in nif.inetAddresses) {
                    if (addr is Inet4Address && !addr.isLoopbackAddress) {
                        return addr.hostAddress
                    }
                }
            }
        } catch (_: Exception) {}
        return null
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    private fun lp(): LinearLayout.LayoutParams =
        LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(48)
        )

    private fun space(h: Int): View = View(this).apply {
        layoutParams = LinearLayout.LayoutParams(1, dp(h))
    }

    private fun rounded(fill: String, stroke: String): GradientDrawable =
        GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(10).toFloat()
            setColor(Color.parseColor(fill))
            setStroke(dp(1), Color.parseColor(stroke))
        }
}
