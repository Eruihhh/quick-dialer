package com.quickdial

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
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
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import java.net.Inet4Address
import java.net.NetworkInterface

class MainActivity : Activity() {

    private lateinit var vStatusDot: View
    private lateinit var tvStatus: TextView
    private lateinit var tvStatusSub: TextView
    private lateinit var tvIp: TextView
    private lateinit var tvIpHint: TextView
    private lateinit var tvLastNum: TextView
    private lateinit var tvLastBadge: TextView
    private lateinit var tvLastDetail: TextView
    private lateinit var btnService: Button
    private lateinit var btnPerm: Button
    private lateinit var btnUpdate: Button
    private lateinit var btnOpenDownloads: Button
    private lateinit var tvSimCurrent: TextView
    private lateinit var simListContainer: LinearLayout
    private lateinit var updFloat: LinearLayout
    private lateinit var tvUpdTitle: TextView
    private lateinit var tvUpdPct: TextView
    private lateinit var pbUpd: ProgressBar
    private lateinit var tvUpdDetail: TextView
    private lateinit var btnUpdCancel: Button

    private val handler = Handler(Looper.getMainLooper())
    // 必需：拨号 + 读通话状态 + 读通话记录（挂断后判断是否接通、取真实通话时长）
    private val needPerms = arrayOf(
        Manifest.permission.CALL_PHONE,
        Manifest.permission.READ_PHONE_STATE,
        Manifest.permission.READ_CALL_LOG
    )
    private val perms = needPerms + arrayOf(
        Manifest.permission.POST_NOTIFICATIONS,
        Manifest.permission.READ_PHONE_NUMBERS
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        try {
            window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS)
            window.statusBarColor = Color.parseColor("#0F172A")
            window.navigationBarColor = Color.parseColor("#F2F5F9")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                window.decorView.systemUiVisibility =
                    window.decorView.systemUiVisibility and View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR.inv()
            }
        } catch (_: Exception) {}

        setContentView(buildUi())
        UpdateChecker.setProgressListener(object : UpdateChecker.ProgressListener {
            override fun onProgress(title: String, detail: String, percent: Int, mode: String) {
                updFloat.visibility = View.VISIBLE
                tvUpdTitle.text = title
                tvUpdDetail.text = detail
                pbUpd.progress = percent
                tvUpdPct.text = when (mode) {
                    "error" -> "失败"
                    else -> "$percent%"
                }
                btnUpdCancel.text = if (mode == "downloading") "取消更新" else "关闭"
                val border = when (mode) {
                    "ready" -> "#6EE7B7"
                    "error" -> "#FECACA"
                    else -> "#CBD5E1"
                }
                val bg = when (mode) {
                    "ready" -> "#ECFDF5"
                    "error" -> "#FEF2F2"
                    else -> "#FFFFFF"
                }
                updFloat.background = rounded(bg, border, 14)
            }

            override fun onHidden() {
                updFloat.visibility = View.GONE
            }
        })
    }

    override fun onDestroy() {
        UpdateChecker.setProgressListener(null)
        super.onDestroy()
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

    private fun appVersionName(): String = try {
        packageManager.getPackageInfo(packageName, 0).versionName ?: "2.0.1"
    } catch (_: Exception) {
        "2.0.1"
    }

    // ---------------- UI ----------------

    private fun buildUi(): View {
        val page = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#F2F5F9"))
        }

        // 顶部深蓝渐变品牌栏
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(20), dp(22), dp(20), dp(28))
            background = GradientDrawable(
                GradientDrawable.Orientation.TL_BR,
                intArrayOf(
                    Color.parseColor("#0F172A"),
                    Color.parseColor("#1E3A8A"),
                    Color.parseColor("#2563EB")
                )
            )
        }

        val iconBox = ImageView(this).apply {
            setImageResource(android.R.drawable.sym_action_call)
            setColorFilter(Color.WHITE)
            setPadding(dp(11), dp(11), dp(11), dp(11))
            background = rounded(Color.argb(42, 255, 255, 255), Color.argb(72, 255, 255, 255), 14)
        }
        header.addView(iconBox, LinearLayout.LayoutParams(dp(46), dp(46)))

        val brandCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), 0, dp(8), 0)
        }
        brandCol.addView(TextView(this).apply {
            text = "快捷拨号"
            textSize = 21f
            setTextColor(Color.WHITE)
            setTypeface(typeface, Typeface.BOLD)
            letterSpacing = 0.02f
        })
        brandCol.addView(TextView(this).apply {
            text = "局域网协同外呼 · 手机端"
            textSize = 12f
            setTextColor(Color.parseColor("#BFDBFE"))
            setPadding(0, dp(2), 0, 0)
        })
        header.addView(brandCol, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))

        header.addView(TextView(this).apply {
            text = "v${appVersionName()}"
            textSize = 11.5f
            setTextColor(Color.WHITE)
            setTypeface(typeface, Typeface.BOLD)
            setPadding(dp(10), dp(4), dp(10), dp(4))
            background = rounded(Color.argb(48, 255, 255, 255), Color.argb(80, 255, 255, 255), 99)
        })

        page.addView(header, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ))

        // 主体内容区（轻微上浮重叠渐变头部，层次更强）
        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), 0, dp(16), dp(28))
        }
        val bodyLp = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = -dp(16) }

        // 1. 服务状态与地址卡片
        val statusCard = card(18).apply {
            setPadding(dp(18), dp(18), dp(18), dp(18))
        }

        val stRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        vStatusDot = View(this).apply {
            background = circle("#94A3B8")
        }
        stRow.addView(vStatusDot, LinearLayout.LayoutParams(dp(10), dp(10)))

        tvStatus = TextView(this).apply {
            text = "服务未启动"
            textSize = 15.5f
            setTextColor(Color.parseColor("#0F172A"))
            setTypeface(typeface, Typeface.BOLD)
            setPadding(dp(8), 0, 0, 0)
        }
        stRow.addView(tvStatus, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))

        tvStatusSub = TextView(this).apply {
            text = "待机"
            textSize = 11.5f
            setTextColor(Color.parseColor("#64748B"))
            setPadding(dp(9), dp(3), dp(9), dp(3))
            background = rounded("#F1F5F9", "#E2E8F0", 99)
        }
        stRow.addView(tvStatusSub)
        statusCard.addView(stRow)

        val ipBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(14), dp(16), dp(14), dp(14))
            background = rounded("#F8FAFC", "#E2E8F0", 14)
            isClickable = true
            isFocusable = true
            setOnClickListener { copyAddress() }
        }
        val ipLp = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(14) }

        ipBox.addView(TextView(this).apply {
            text = "本机服务地址"
            textSize = 11.5f
            setTextColor(Color.parseColor("#64748B"))
        })
        tvIp = TextView(this).apply {
            text = "—"
            textSize = 24f
            setTextColor(Color.parseColor("#1D4ED8"))
            setTypeface(Typeface.MONOSPACE, Typeface.BOLD)
            gravity = Gravity.CENTER
            setPadding(0, dp(6), 0, dp(4))
        }
        ipBox.addView(tvIp)
        tvIpHint = TextView(this).apply {
            text = "启动后在电脑客户端填入此地址"
            textSize = 11.5f
            setTextColor(Color.parseColor("#94A3B8"))
        }
        ipBox.addView(tvIpHint)
        statusCard.addView(ipBox, ipLp)

        // 主操作按钮：启动 / 停止服务
        btnService = Button(this).apply {
            text = "启动服务"
            textSize = 15.5f
            isAllCaps = false
            setTextColor(Color.WHITE)
            setTypeface(typeface, Typeface.BOLD)
            stateListAnimator = null
            background = gradientButton("#3B82F6", "#2563EB", 14)
            setOnClickListener { toggleService() }
        }
        val svcLp = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(52)
        ).apply { topMargin = dp(14) }
        statusCard.addView(btnService, svcLp)

        // 次级按钮双列：权限 + 检查更新
        val actRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
        }
        val actLp = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { topMargin = dp(10) }

        btnPerm = Button(this).apply {
            text = "授予权限"
            textSize = 13.5f
            isAllCaps = false
            setTextColor(Color.parseColor("#1D4ED8"))
            setTypeface(typeface, Typeface.BOLD)
            stateListAnimator = null
            background = rounded("#EFF6FF", "#BFDBFE", 12)
            setOnClickListener { requestPermissions(perms, 1) }
        }
        actRow.addView(btnPerm, LinearLayout.LayoutParams(0, dp(44), 1f).apply { rightMargin = dp(6) })

        btnUpdate = Button(this).apply {
            text = "检查更新"
            textSize = 13.5f
            isAllCaps = false
            setTextColor(Color.parseColor("#334155"))
            setTypeface(typeface, Typeface.BOLD)
            stateListAnimator = null
            background = rounded("#FFFFFF", "#CBD5E1", 12)
            setOnClickListener { UpdateChecker.checkAsync(this@MainActivity, manual = true) }
        }
        actRow.addView(btnUpdate, LinearLayout.LayoutParams(0, dp(44), 1f).apply { leftMargin = dp(6) })

        statusCard.addView(actRow, actLp)

        btnOpenDownloads = Button(this).apply {
            text = "打开更新下载目录（Download）"
            textSize = 12.5f
            isAllCaps = false
            setTextColor(Color.parseColor("#475569"))
            stateListAnimator = null
            background = rounded("#F8FAFC", "#CBD5E1", 11)
            setOnClickListener { UpdateChecker.openDownloadFolder(this@MainActivity) }
        }
        statusCard.addView(btnOpenDownloads, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(40)
        ).apply { topMargin = dp(10) })
        body.addView(statusCard, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ))

        body.addView(space(14))

        // 1.5 拨号 SIM 卡选择卡片（双卡免弹窗直拨）
        val simCard = card(16).apply {
            setPadding(dp(18), dp(15), dp(18), dp(15))
        }
        val simHead = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        simHead.addView(TextView(this).apply {
            text = "拨号手机卡"
            textSize = 14f
            setTextColor(Color.parseColor("#0F172A"))
            setTypeface(typeface, Typeface.BOLD)
        }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))

        val tvSimRefresh = TextView(this).apply {
            text = "刷新卡槽"
            textSize = 11.5f
            setTextColor(Color.parseColor("#2563EB"))
            setPadding(dp(10), dp(4), dp(10), dp(4))
            background = rounded("#EFF6FF", "#BFDBFE", 99)
            isClickable = true
            isFocusable = true
            setOnClickListener {
                renderSimOptions()
                Toast.makeText(this@MainActivity, "已刷新 SIM 卡信息", Toast.LENGTH_SHORT).show()
            }
        }
        simHead.addView(tvSimRefresh)
        simCard.addView(simHead)

        tvSimCurrent = TextView(this).apply {
            text = "当前：跟随系统默认"
            textSize = 12f
            setTextColor(Color.parseColor("#64748B"))
            setPadding(0, dp(6), 0, dp(10))
        }
        simCard.addView(tvSimCurrent)

        simListContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
        }
        simCard.addView(simListContainer)
        renderSimOptions()
        body.addView(simCard)

        body.addView(space(14))

        // 2. 最近通话卡片
        val callCard = card(16).apply {
            setPadding(dp(18), dp(16), dp(18), dp(16))
        }
        val callHead = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        callHead.addView(TextView(this).apply {
            text = "最近通话"
            textSize = 14f
            setTextColor(Color.parseColor("#0F172A"))
            setTypeface(typeface, Typeface.BOLD)
        }, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))

        tvLastBadge = TextView(this).apply {
            text = "无记录"
            textSize = 11.5f
            setTextColor(Color.parseColor("#64748B"))
            setPadding(dp(9), dp(3), dp(9), dp(3))
            background = rounded("#F1F5F9", "#E2E8F0", 99)
        }
        callHead.addView(tvLastBadge)
        callCard.addView(callHead)

        tvLastNum = TextView(this).apply {
            text = "暂无通话记录"
            textSize = 19f
            setTextColor(Color.parseColor("#334155"))
            setTypeface(Typeface.MONOSPACE, Typeface.BOLD)
            setPadding(0, dp(10), 0, dp(2))
        }
        callCard.addView(tvLastNum)

        tvLastDetail = TextView(this).apply {
            text = "连接电脑端发起拨号后，此处会同步显示状态与真实时长"
            textSize = 12f
            setTextColor(Color.parseColor("#64748B"))
            setLineSpacing(dp(3).toFloat(), 1f)
        }
        callCard.addView(tvLastDetail)

        body.addView(callCard)
        body.addView(space(14))

        // 3. 使用说明卡片
        val tipCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(14), dp(16), dp(14))
            background = rounded("#EEF2FF", "#C7D2FE", 14)
        }
        tipCard.addView(TextView(this).apply {
            text = "使用小贴士"
            textSize = 12.5f
            setTextColor(Color.parseColor("#1E3A8A"))
            setTypeface(typeface, Typeface.BOLD)
            setPadding(0, 0, 0, dp(6))
        })
        tipCard.addView(TextView(this).apply {
            text = "• 「电话」「通话状态」「通话记录」三项权限需全部允许，用于准确判断接通与真实时长。\n" +
                    "• 锁屏或切后台时，请在系统设置中允许本应用「自启动」和「后台运行」。\n" +
                    "• 服务运行后，轻点上方地址框可一键复制 IP 与端口。"
            textSize = 11.5f
            setTextColor(Color.parseColor("#475569"))
            setLineSpacing(dp(4).toFloat(), 1f)
        })
        body.addView(tipCard)

        page.addView(body, bodyLp)
        val scroll = ScrollView(this).apply {
            isFillViewport = true
            setBackgroundColor(Color.parseColor("#F2F5F9"))
            addView(page)
        }

        // 右下角迷你下载进度条卡片（仅在下载更新时出现）
        updFloat = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(12), dp(14), dp(12))
            background = rounded("#FFFFFF", "#CBD5E1", 14)
            elevation = dp(8).toFloat()
            visibility = View.GONE
        }
        val fHead = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        tvUpdTitle = TextView(this).apply {
            text = "正在下载更新"
            textSize = 12.5f
            setTextColor(Color.parseColor("#0F172A"))
            setTypeface(typeface, Typeface.BOLD)
        }
        fHead.addView(tvUpdTitle, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        tvUpdPct = TextView(this).apply {
            text = "0%"
            textSize = 11.5f
            setTextColor(Color.parseColor("#2563EB"))
            setTypeface(typeface, Typeface.BOLD)
        }
        fHead.addView(tvUpdPct)
        updFloat.addView(fHead)

        pbUpd = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progress = 0
        }
        updFloat.addView(pbUpd, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(8)
        ).apply { topMargin = dp(8); bottomMargin = dp(6) })

        val fFoot = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        tvUpdDetail = TextView(this).apply {
            text = ""
            textSize = 11f
            setTextColor(Color.parseColor("#64748B"))
        }
        fFoot.addView(tvUpdDetail, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        btnUpdCancel = Button(this).apply {
            text = "取消更新"
            textSize = 11.5f
            isAllCaps = false
            setTextColor(Color.parseColor("#DC2626"))
            stateListAnimator = null
            setPadding(dp(10), 0, dp(10), 0)
            background = rounded("#FEF2F2", "#FECACA", 8)
            setOnClickListener { UpdateChecker.cancelActiveDownload(this@MainActivity) }
        }
        fFoot.addView(btnUpdCancel, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(28)))
        updFloat.addView(fFoot)

        val rootFrame = FrameLayout(this)
        rootFrame.addView(scroll, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT
        ))
        rootFrame.addView(updFloat, FrameLayout.LayoutParams(dp(260), LinearLayout.LayoutParams.WRAP_CONTENT).apply {
            gravity = Gravity.BOTTOM or Gravity.END
            rightMargin = dp(14)
            bottomMargin = dp(16)
        })
        return rootFrame
    }

    private fun refresh() {
        val running = DialService.running
        if (running) {
            vStatusDot.background = circle("#10B981")
            tvStatus.text = "服务运行中"
            tvStatus.setTextColor(Color.parseColor("#065F46"))
            tvStatusSub.text = "端口 ${DialService.PORT}"
            tvStatusSub.setTextColor(Color.parseColor("#059669"))
            tvStatusSub.background = rounded("#ECFDF5", "#A7F3D0", 99)
            btnService.text = "停止服务"
            btnService.background = gradientButton("#EF4444", "#DC2626", 14)
        } else {
            vStatusDot.background = circle("#94A3B8")
            tvStatus.text = "服务未启动"
            tvStatus.setTextColor(Color.parseColor("#0F172A"))
            tvStatusSub.text = "已停止"
            tvStatusSub.setTextColor(Color.parseColor("#64748B"))
            tvStatusSub.background = rounded("#F1F5F9", "#E2E8F0", 99)
            btnService.text = "启动服务"
            btnService.background = gradientButton("#3B82F6", "#2563EB", 14)
        }

        val ip = localIp()
        if (running && ip != null) {
            tvIp.text = "$ip:${DialService.PORT}"
            tvIp.setTextColor(Color.parseColor("#1D4ED8"))
            tvIpHint.text = "轻点复制 · 在电脑客户端填入此地址"
        } else {
            tvIp.text = "—"
            tvIp.setTextColor(Color.parseColor("#94A3B8"))
            tvIpHint.text = "启动服务后自动显示局域网地址"
        }

        val granted = needPerms.count {
            checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED
        }
        if (granted == needPerms.size) {
            btnPerm.text = "权限已就绪 ($granted/${needPerms.size})"
            btnPerm.setTextColor(Color.parseColor("#059669"))
            btnPerm.background = rounded("#ECFDF5", "#A7F3D0", 12)
            btnPerm.isEnabled = false
        } else {
            btnPerm.text = "授予权限 ($granted/${needPerms.size})"
            btnPerm.setTextColor(Color.parseColor("#1D4ED8"))
            btnPerm.background = rounded("#EFF6FF", "#BFDBFE", 12)
            btnPerm.isEnabled = true
        }

        val n = DialService.lastNumber
        if (n.isEmpty()) {
            tvLastNum.text = "暂无通话记录"
            tvLastNum.setTextColor(Color.parseColor("#94A3B8"))
            tvLastBadge.text = "无记录"
            tvLastBadge.setTextColor(Color.parseColor("#64748B"))
            tvLastBadge.background = rounded("#F1F5F9", "#E2E8F0", 99)
            tvLastDetail.text = "连接电脑端发起拨号后，此处会同步显示状态与真实时长"
        } else {
            tvLastNum.text = n
            tvLastNum.setTextColor(Color.parseColor("#0F172A"))
            when {
                DialService.resolving -> {
                    setBadge("确认中", "#1D4ED8", "#EFF6FF", "#BFDBFE")
                    tvLastDetail.text = "正在查询通话记录以确认接通与时长…"
                }
                DialService.lastState == "error" -> {
                    setBadge("异常", "#DC2626", "#FEF2F2", "#FECACA")
                    tvLastDetail.text = DialService.lastError
                }
                DialService.lastState == "dialing" -> {
                    setBadge("正在拨出", "#1D4ED8", "#EFF6FF", "#BFDBFE")
                    tvLastDetail.text = "已向系统发起拨号指令"
                }
                DialService.lastState == "ringing" || DialService.lastState == "offhook" -> {
                    setBadge("振铃/通话中", "#D97706", "#FFFBEB", "#FDE68A")
                    tvLastDetail.text = "挂断后自动结算真实接通时长"
                }
                DialService.lastState == "idle" -> when (DialService.lastAnswered) {
                    true -> {
                        setBadge("已接通", "#059669", "#ECFDF5", "#A7F3D0")
                        tvLastDetail.text = if (DialService.lastSource == "timer") {
                            "通话 ${DialService.lastDuration} 秒（未授通话记录，按估算）"
                        } else {
                            "真实通话时长 ${DialService.lastDuration} 秒"
                        }
                    }
                    false -> {
                        setBadge("未接通", "#D97706", "#FFFBEB", "#FDE68A")
                        tvLastDetail.text = "对方未接听或已挂断"
                    }
                    else -> {
                        setBadge("已结束", "#64748B", "#F1F5F9", "#E2E8F0")
                        tvLastDetail.text = "通话已结束"
                    }
                }
                else -> {
                    setBadge("已结束", "#64748B", "#F1F5F9", "#E2E8F0")
                    tvLastDetail.text = "通话已结束"
                }
            }
        }
    }

    private fun setBadge(label: String, fg: String, bg: String, stroke: String) {
        tvLastBadge.text = label
        tvLastBadge.setTextColor(Color.parseColor(fg))
        tvLastBadge.background = rounded(bg, stroke, 99)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        renderSimOptions()
        refresh()
    }

    private fun renderSimOptions() {
        val saved = SimHelper.getSaved(this)
        val sims = SimHelper.listActiveSims(this)
        tvSimCurrent.text = "当前：${saved.label}"
        simListContainer.removeAllViews()

        fun addOptionRow(subId: Int, slotIndex: Int, title: String, subtitle: String, selected: Boolean) {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(12), dp(10), dp(12), dp(10))
                background = rounded(
                    if (selected) "#EFF6FF" else "#F8FAFC",
                    if (selected) "#2563EB" else "#E2E8F0",
                    12
                )
                isClickable = true
                isFocusable = true
                setOnClickListener {
                    SimHelper.saveSelection(this@MainActivity, subId, slotIndex, title)
                    renderSimOptions()
                    Toast.makeText(this@MainActivity, "已设为默认拨号卡：$title", Toast.LENGTH_SHORT).show()
                }
            }
            val dot = View(this).apply {
                background = circle(if (selected) "#2563EB" else "#CBD5E1")
            }
            row.addView(dot, LinearLayout.LayoutParams(dp(10), dp(10)))

            val col = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(10), 0, dp(8), 0)
            }
            col.addView(TextView(this).apply {
                text = title
                textSize = 13f
                setTextColor(Color.parseColor(if (selected) "#1D4ED8" else "#0F172A"))
                setTypeface(typeface, if (selected) Typeface.BOLD else Typeface.NORMAL)
            })
            if (subtitle.isNotBlank()) {
                col.addView(TextView(this).apply {
                    text = subtitle
                    textSize = 11f
                    setTextColor(Color.parseColor("#64748B"))
                })
            }
            row.addView(col, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))

            if (selected) {
                row.addView(TextView(this).apply {
                    text = "已选"
                    textSize = 11f
                    setTextColor(Color.parseColor("#2563EB"))
                    setTypeface(typeface, Typeface.BOLD)
                })
            }

            val lp = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(8) }
            simListContainer.addView(row, lp)
        }

        val defaultSelected = saved.subId < 0 && saved.slotIndex < 0
        addOptionRow(-1, -1, "跟随系统默认", "由手机系统决定拨号卡", defaultSelected)

        if (sims.isEmpty()) {
            simListContainer.addView(TextView(this).apply {
                text = "未读取到 SIM 卡信息（请确认已授予「电话」权限并插卡）"
                textSize = 11.5f
                setTextColor(Color.parseColor("#94A3B8"))
                setPadding(dp(4), dp(2), dp(4), 0)
            })
        } else {
            for (sim in sims) {
                val isSel = (saved.subId >= 0 && saved.subId == sim.subId) ||
                    (saved.subId < 0 && saved.slotIndex == sim.slotIndex)
                val sub = buildString {
                    append("卡槽 ${sim.slotIndex + 1}")
                    if (sim.number.isNotBlank()) append(" · 号码 ${sim.number}")
                    else append(" · 电脑拨号直接使用此卡")
                }
                addOptionRow(sim.subId, sim.slotIndex, sim.label, sub, isSel)
            }
        }
    }

    private fun copyAddress() {
        val addr = tvIp.text?.toString() ?: ""
        if (addr.isBlank() || addr == "—") return
        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
        cm.setPrimaryClip(ClipData.newPlainText("QuickDial Address", addr))
        Toast.makeText(this, "已复制地址：$addr", Toast.LENGTH_SHORT).show()
    }

    private fun toggleService() {
        if (DialService.running) {
            stopService(Intent(this, DialService::class.java))
            handler.postDelayed({ refresh() }, 200)
        } else {
            if (checkSelfPermission(Manifest.permission.CALL_PHONE)
                != PackageManager.PERMISSION_GRANTED
            ) {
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

    private fun space(h: Int): View = View(this).apply {
        layoutParams = LinearLayout.LayoutParams(1, dp(h))
    }

    private fun card(radiusDp: Int): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        background = rounded("#FFFFFF", "#E2E8F0", radiusDp)
        elevation = dp(3).toFloat()
    }

    private fun circle(color: String): GradientDrawable = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(Color.parseColor(color))
    }

    private fun rounded(fill: String, stroke: String, radiusDp: Int): GradientDrawable =
        rounded(Color.parseColor(fill), Color.parseColor(stroke), radiusDp)

    private fun rounded(fillColor: Int, strokeColor: Int, radiusDp: Int): GradientDrawable =
        GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(radiusDp).toFloat()
            setColor(fillColor)
            setStroke(dp(1), strokeColor)
        }

    private fun gradientButton(topColor: String, bottomColor: String, radiusDp: Int): GradientDrawable =
        GradientDrawable(
            GradientDrawable.Orientation.TOP_BOTTOM,
            intArrayOf(Color.parseColor(topColor), Color.parseColor(bottomColor))
        ).apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(radiusDp).toFloat()
        }
}
