package com.quickdial

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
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
    private const val PREF_NAME = "qd_update"
    private const val KEY_IGNORED = "ignored_version"
    private val APK_VER_PATTERN = Pattern.compile("quickdial[-_]?v?([0-9]+(?:\\.[0-9]+)*)\\.apk", Pattern.CASE_INSENSITIVE)

    data class UpdateInfo(
        val currentVersion: String,
        val latestVersion: String,
        val releaseTag: String,
        val downloadUrl: String,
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
                            .setMessage("暂时无法连接到 GitHub 检查更新，请检查网络后重试。")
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
                    if (info.notes.isNotBlank()) {
                        val trimmed = if (info.notes.length > 300) info.notes.take(300) + "…" else info.notes
                        append("\n\n").append(trimmed)
                    }
                }

                AlertDialog.Builder(activity)
                    .setTitle("发现新版本")
                    .setMessage(detail)
                    .setPositiveButton("前往下载") { _, _ -> openUrl(activity, info.downloadUrl) }
                    .setNeutralButton("忽略此版本") { _, _ -> setIgnored(activity, info.latestVersion) }
                    .setNegativeButton("稍后", null)
                    .show()
            }
        }.start()
    }

    private fun fetchLatest(currentVersion: String): UpdateInfo? {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(API_URL).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 5000
                readTimeout = 5000
                setRequestProperty("Accept", "application/vnd.github+json")
                setRequestProperty("User-Agent", "quick-dialer-android/$currentVersion")
            }
            if (conn.responseCode != HttpURLConnection.HTTP_OK) return null
            val body = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { it.readText() }
            val json = JSONObject(body)
            val tag = json.optString("tag_name", "").trim()
            val htmlUrl = json.optString("html_url", FALLBACK_URL).ifBlank { FALLBACK_URL }
            val notes = json.optString("notes", json.optString("body", "")).trim()

            var apkUrl = ""
            var apkVersion = ""
            val assets = json.optJSONArray("assets")
            if (assets != null) {
                for (i in 0 until assets.length()) {
                    val a = assets.optJSONObject(i) ?: continue
                    val name = a.optString("name", "")
                    if (name.endsWith(".apk", ignoreCase = true)) {
                        apkUrl = a.optString("browser_download_url", "")
                        val m = APK_VER_PATTERN.matcher(name)
                        if (m.find()) {
                            apkVersion = m.group(1) ?: ""
                        }
                        break
                    }
                }
            }

            // 优先按 APK 文件名中的版本号（如 quickdial-1.2.apk）比较，避免和桌面端 Release Tag 混淆误报
            val latestVer = apkVersion.ifBlank { tag.removePrefix("v").removePrefix("V") }
            if (latestVer.isBlank()) return null

            UpdateInfo(
                currentVersion = currentVersion,
                latestVersion = latestVer,
                releaseTag = tag,
                downloadUrl = apkUrl.ifBlank { htmlUrl },
                notes = notes
            )
        } catch (_: Exception) {
            null
        } finally {
            conn?.disconnect()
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
}
