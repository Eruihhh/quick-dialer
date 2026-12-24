package com.quickdial

import android.app.Activity
import android.app.AlertDialog
import android.app.DownloadManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.widget.Toast
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.util.regex.Pattern

object UpdateChecker {

    private const val REPO = "Eruihhh/quick-dialer"
    private const val API_URL = "https://api.github.com/repos/$REPO/releases/latest"
    private const val FALLBACK_URL = "https://github.com/$REPO/releases/latest"
    private val MIRRORS = listOf(
        "https://gh-proxy.com/",
        "https://ghproxy.net/",
        ""
    )
    private const val PREF_NAME = "qd_update"
    private const val KEY_IGNORED = "ignored_version"
    private val APK_VER_PATTERN = Pattern.compile("quickdial[-_]?v?([0-9]+(?:\\.[0-9]+)*)\\.apk", Pattern.CASE_INSENSITIVE)

    interface ProgressListener {
        fun onProgress(title: String, detail: String, percent: Int, mode: String)
        fun onHidden()
    }

    @Volatile
    private var activeDownloadId: Long = -1L
    @Volatile
    private var activeFileName: String = ""
    @Volatile
    private var activeReceiver: BroadcastReceiver? = null
    @Volatile
    private var progressListener: ProgressListener? = null
    private val pollHandler = Handler(Looper.getMainLooper())
    private var pollRunnable: Runnable? = null

    fun setProgressListener(listener: ProgressListener?) {
        progressListener = listener
    }

    fun cancelActiveDownload(ctx: Context) {
        val appCtx = ctx.applicationContext
        pollRunnable?.let { pollHandler.removeCallbacks(it) }
        pollRunnable = null
        activeReceiver?.let {
            try { appCtx.unregisterReceiver(it) } catch (_: Exception) {}
        }
        activeReceiver = null
        val id = activeDownloadId
        activeDownloadId = -1L
        val dm = appCtx.getSystemService(Context.DOWNLOAD_SERVICE) as? DownloadManager
        if (id != -1L && dm != null) {
            try { dm.remove(id) } catch (_: Exception) {}
        }
        if (activeFileName.isNotBlank()) {
            try {
                val f = java.io.File(
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                    activeFileName
                )
                if (f.exists()) f.delete()
            } catch (_: Exception) {}
            activeFileName = ""
        }
        progressListener?.onHidden()
        Toast.makeText(appCtx, "已取消下载并清除更新文件", Toast.LENGTH_SHORT).show()
    }

    private fun fmtBytes(n: Long): String = when {
        n >= 1048576L -> String.format("%.1f MB", n / 1048576.0)
        n >= 1024L -> "${n / 1024L} KB"
        else -> "$n B"
    }

    data class UpdateInfo(
        val currentVersion: String,
        val latestVersion: String,
        val releaseTag: String,
        val downloadUrl: String,
        val assetName: String,
        val isDirectApk: Boolean,
        val notes: String
    )

    fun checkAsync(activity: Activity, manual: Boolean = false) {
        val currentVersion = try {
            activity.packageManager.getPackageInfo(activity.packageName, 0).versionName ?: "1.0"
        } catch (_: Exception) {
            "1.0"
        }

        val mainHandler = Handler(Looper.getMainLooper())
        Thread {
            val info = fetchLatest(currentVersion)
            mainHandler.post {
                if (activity.isFinishing || activity.isDestroyed) return@post
                if (info == null) {
                    if (manual) {
                        AlertDialog.Builder(activity)
                            .setTitle("检查更新")
                            .setMessage("暂时无法连接到更新源，请检查网络后重试。")
                            .setPositiveButton("打开下载页") { _, _ -> openUrl(activity, FALLBACK_URL) }
                            .setNegativeButton("知道了", null)
                            .show()
                    }
                    return@post
                }

                if (compareVersions(info.latestVersion, currentVersion) <= 0) {
                    if (manual) {
                        AlertDialog.Builder(activity)
                            .setTitle("检查更新")
                            .setMessage("当前已是最新版本（v$currentVersion）")
                            .setPositiveButton("确定", null)
                            .show()
                    }
                    return@post
                }

                if (!manual && getIgnored(activity) == info.latestVersion) {
                    return@post
                }

                val detail = buildString {
                    append("发现新版本 v${info.latestVersion}（当前 v$currentVersion）")
                    append("\n将自动优先通过国内镜像加速下载。")
                    if (info.notes.isNotBlank()) {
                        val trimmed = if (info.notes.length > 300) info.notes.take(300) + "…" else info.notes
                        append("\n\n").append(trimmed)
                    }
                }

                AlertDialog.Builder(activity)
                    .setTitle("发现新版本")
                    .setMessage(detail)
                    .setPositiveButton(if (info.isDirectApk) "立即下载更新" else "前往下载") { _, _ ->
                        if (info.isDirectApk) {
                            startDownloadAndInstall(activity, info)
                        } else {
                            openUrl(activity, info.downloadUrl)
                        }
                    }
                    .setNeutralButton("忽略此版本") { _, _ -> setIgnored(activity, info.latestVersion) }
                    .setNegativeButton("稍后", null)
                    .show()
            }
        }.start()
    }

    private fun buildMirrorUrl(rawUrl: String): String {
        if (!rawUrl.startsWith("https://github.com/")) return rawUrl
        for (prefix in MIRRORS) {
            if (prefix.isEmpty()) return rawUrl
            val candidate = prefix + rawUrl
            var conn: HttpURLConnection? = null
            try {
                conn = (URL(candidate).openConnection() as HttpURLConnection).apply {
                    requestMethod = "HEAD"
                    instanceFollowRedirects = true
                    connectTimeout = 3500
                    readTimeout = 3500
                    setRequestProperty("User-Agent", "quick-dialer-android")
                }
                if (conn.responseCode in 200..299) {
                    return candidate
                }
            } catch (_: Exception) {
            } finally {
                conn?.disconnect()
            }
        }
        return MIRRORS.first() + rawUrl
    }

    private fun startDownloadAndInstall(activity: Activity, info: UpdateInfo) {
        val appCtx = activity.applicationContext
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !appCtx.packageManager.canRequestPackageInstalls()
        ) {
            Toast.makeText(activity, "请先允许「安装未知应用」权限后重试", Toast.LENGTH_LONG).show()
            try {
                val intent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${appCtx.packageName}")
                )
                activity.startActivity(intent)
            } catch (_: Exception) {}
            return
        }

        val dm = appCtx.getSystemService(Context.DOWNLOAD_SERVICE) as? DownloadManager
        if (dm == null) {
            openUrl(activity, info.downloadUrl)
            return
        }

        Toast.makeText(activity, "正在选择最快下载源…", Toast.LENGTH_SHORT).show()
        Thread {
            val fastUrl = buildMirrorUrl(info.downloadUrl)
            Handler(Looper.getMainLooper()).post {
                try {
                    val fileName = info.assetName.ifBlank { "quickdial-${info.latestVersion}.apk" }
                    val req = DownloadManager.Request(Uri.parse(fastUrl))
                        .setTitle("快捷拨号 v${info.latestVersion}")
                        .setDescription("正在通过镜像加速下载…")
                        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                        .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
                        .setMimeType("application/vnd.android.package-archive")

                    val downloadId = dm.enqueue(req)
                    activeDownloadId = downloadId
                    activeFileName = fileName
                    progressListener?.onProgress("正在下载 v${info.latestVersion}", "正在连接下载源…", 0, "downloading")
                    Toast.makeText(appCtx, "已开始在右下角后台下载，可随时取消", Toast.LENGTH_SHORT).show()

                    val runnable = object : Runnable {
                        override fun run() {
                            if (activeDownloadId != downloadId) return
                            val q = DownloadManager.Query().setFilterById(downloadId)
                            var cur: android.database.Cursor? = null
                            try {
                                cur = dm.query(q)
                                if (cur != null && cur.moveToFirst()) {
                                    val status = cur.getInt(cur.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))
                                    val got = cur.getLong(cur.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR))
                                    val total = cur.getLong(cur.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES))
                                    val pct = if (total > 0L) ((got * 100L) / total).toInt().coerceIn(0, 100) else 0
                                    val detail = if (total > 0L) "${fmtBytes(got)} / ${fmtBytes(total)}" else fmtBytes(got)
                                    if (status == DownloadManager.STATUS_RUNNING || status == DownloadManager.STATUS_PENDING || status == DownloadManager.STATUS_PAUSED) {
                                        progressListener?.onProgress("正在下载 v${info.latestVersion}", detail, pct, "downloading")
                                        pollHandler.postDelayed(this, 300)
                                    } else if (status == DownloadManager.STATUS_SUCCESSFUL) {
                                        progressListener?.onProgress("v${info.latestVersion} 已就绪", "正在打开系统安装界面…", 100, "ready")
                                    } else if (status == DownloadManager.STATUS_FAILED) {
                                        progressListener?.onProgress("下载失败", "请点击关闭后重试", 0, "error")
                                    }
                                }
                            } catch (_: Exception) {
                            } finally {
                                try { cur?.close() } catch (_: Exception) {}
                            }
                        }
                    }
                    pollRunnable = runnable
                    pollHandler.postDelayed(runnable, 250)

                    val receiver = object : BroadcastReceiver() {
                        override fun onReceive(ctx: Context, intent: Intent) {
                            val id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L)
                            if (id != downloadId) return
                            pollRunnable?.let { pollHandler.removeCallbacks(it) }
                            pollRunnable = null
                            try { appCtx.unregisterReceiver(this) } catch (_: Exception) {}
                            activeReceiver = null
                            activeDownloadId = -1L
                            val uri = dm.getUriForDownloadedFile(downloadId)
                            if (uri == null) {
                                progressListener?.onProgress("下载失败", "请点击关闭后重试", 0, "error")
                                Toast.makeText(appCtx, "下载失败，请点「检查更新」重试", Toast.LENGTH_SHORT).show()
                                return
                            }
                            progressListener?.onProgress("v${info.latestVersion} 已就绪", "已保存到 Download 目录", 100, "ready")
                            val install = Intent(Intent.ACTION_VIEW).apply {
                                setDataAndType(uri, "application/vnd.android.package-archive")
                                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            }
                            try {
                                appCtx.startActivity(install)
                            } catch (_: Exception) {
                                Toast.makeText(appCtx, "请点击「打开更新下载目录」手动安装", Toast.LENGTH_LONG).show()
                            }
                        }
                    }
                    activeReceiver = receiver

                    val filter = IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE)
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        appCtx.registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED)
                    } else {
                        appCtx.registerReceiver(receiver, filter)
                    }
                } catch (_: Exception) {
                    openUrl(activity, fastUrl)
                }
            }
        }.start()
    }

    private fun httpGetText(url: String, currentVersion: String): String? {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(url).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                instanceFollowRedirects = true
                connectTimeout = 6000
                readTimeout = 6000
                setRequestProperty("Accept", "application/vnd.github+json, application/json")
                setRequestProperty("User-Agent", "quick-dialer-android/$currentVersion")
            }
            if (conn.responseCode != HttpURLConnection.HTTP_OK) return null
            BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { it.readText() }
        } catch (_: Exception) {
            null
        } finally {
            conn?.disconnect()
        }
    }

    private fun fetchLatest(currentVersion: String): UpdateInfo? {
        return try {
            val body = httpGetText(API_URL, currentVersion) ?: return null
            val json = JSONObject(body)
            val tag = json.optString("tag_name", "").trim()
            val htmlUrl = json.optString("html_url", FALLBACK_URL).ifBlank { FALLBACK_URL }
            val notes = json.optString("body", "").trim()

            var apkUrl = ""
            var apkName = ""
            var apkVersion = ""
            var manifestUrl = ""

            val assets = json.optJSONArray("assets")
            if (assets != null) {
                for (i in 0 until assets.length()) {
                    val a = assets.optJSONObject(i) ?: continue
                    val name = a.optString("name", "")
                    val url = a.optString("browser_download_url", "")
                    if (name == "manifest.json") {
                        manifestUrl = url
                    } else if (name.endsWith(".apk", ignoreCase = true) && apkUrl.isBlank()) {
                        apkUrl = url
                        apkName = name
                        val m = APK_VER_PATTERN.matcher(name)
                        if (m.find()) {
                            apkVersion = m.group(1) ?: ""
                        }
                    }
                }
            }

            // 优先从 manifest.json 读取安卓独立版本号，避免跨端误报
            if (manifestUrl.isNotBlank()) {
                for (prefix in MIRRORS) {
                    val mText = httpGetText(prefix + manifestUrl, currentVersion) ?: continue
                    try {
                        val mJson = JSONObject(mText)
                        val aObj = mJson.optJSONObject("android")
                        if (aObj != null) {
                            val mv = aObj.optString("version", "").trim()
                            if (mv.isNotBlank()) {
                                apkVersion = mv.removePrefix("v").removePrefix("V")
                            }
                            val mf = aObj.optString("file", "").trim()
                            if (mf.isNotBlank() && apkName.isBlank()) {
                                apkName = mf
                            }
                        }
                        break
                    } catch (_: Exception) {}
                }
            }

            val latestVer = apkVersion.ifBlank { tag.removePrefix("v").removePrefix("V") }
            if (latestVer.isBlank()) return null

            UpdateInfo(
                currentVersion = currentVersion,
                latestVersion = latestVer,
                releaseTag = tag,
                downloadUrl = apkUrl.ifBlank { htmlUrl },
                assetName = apkName,
                isDirectApk = apkUrl.isNotBlank(),
                notes = notes
            )
        } catch (_: Exception) {
            null
        }
    }

    private fun parseVersion(v: String): IntArray {
        val cleaned = v.trim().removePrefix("v").removePrefix("V").substringBefore('-')
        if (cleaned.isEmpty()) return IntArray(0)
        return cleaned.split('.').map { it.toIntOrNull() ?: 0 }.toIntArray()
    }

    private fun compareVersions(a: String, b: String): Int {
        val pa = parseVersion(a)
        val pb = parseVersion(b)
        val len = maxOf(pa.size, pb.size)
        for (i in 0 until len) {
            val va = if (i < pa.size) pa[i] else 0
            val vb = if (i < pb.size) pb[i] else 0
            if (va != vb) return va.compareTo(vb)
        }
        return 0
    }

    private fun getIgnored(ctx: Context): String =
        ctx.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE).getString(KEY_IGNORED, "") ?: ""

    private fun setIgnored(ctx: Context, version: String) {
        ctx.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_IGNORED, version)
            .apply()
    }

    private fun openUrl(ctx: Context, url: String) {
        try {
            ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
        } catch (_: Exception) {}
    }

    fun openDownloadFolder(activity: Activity) {
        val candidates = listOf(
            Intent(DownloadManager.ACTION_VIEW_DOWNLOADS),
            Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(
                    Uri.parse("content://com.android.externalstorage.documents/document/primary%3ADownload"),
                    "vnd.android.document/directory"
                )
            }
        )
        for (intent in candidates) {
            try {
                activity.startActivity(intent)
                Toast.makeText(activity, "更新包保存在：内部存储 / Download /", Toast.LENGTH_SHORT).show()
                return
            } catch (_: Exception) {}
        }
        AlertDialog.Builder(activity)
            .setTitle("更新包保存位置")
            .setMessage("更新包保存在手机公共目录：\n\n内部存储 / Download / quickdial-版本号.apk\n\n请打开手机自带的「文件管理 → 下载」查看。")
            .setPositiveButton("知道了", null)
            .show()
    }
}
