package com.quickdial

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import android.telephony.SubscriptionManager

object SimHelper {

    private const val PREF_NAME = "qd_sim"
    private const val KEY_SUB_ID = "sub_id"
    private const val KEY_SLOT_INDEX = "slot_index"
    private const val KEY_LABEL = "label"

    data class SimOption(
        val subId: Int,
        val slotIndex: Int,
        val carrierName: String,
        val number: String,
        val iccId: String,
        val label: String
    )

    data class SavedSim(
        val subId: Int,
        val slotIndex: Int,
        val label: String
    )

    fun getSaved(ctx: Context): SavedSim {
        val sp = ctx.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
        return SavedSim(
            subId = sp.getInt(KEY_SUB_ID, -1),
            slotIndex = sp.getInt(KEY_SLOT_INDEX, -1),
            label = sp.getString(KEY_LABEL, "跟随系统默认") ?: "跟随系统默认"
        )
    }

    fun saveSelection(ctx: Context, subId: Int, slotIndex: Int, label: String) {
        ctx.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
            .edit()
            .putInt(KEY_SUB_ID, subId)
            .putInt(KEY_SLOT_INDEX, slotIndex)
            .putString(KEY_LABEL, label)
            .apply()
    }

    fun listActiveSims(ctx: Context): List<SimOption> {
        if (ctx.checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) {
            return emptyList()
        }
        val sm = ctx.getSystemService(Context.TELEPHONY_SUBSCRIPTION_SERVICE) as? SubscriptionManager
            ?: return emptyList()

        return try {
            val list = sm.activeSubscriptionInfoList ?: return emptyList()
            val canReadNumber = Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
                ctx.checkSelfPermission(Manifest.permission.READ_PHONE_NUMBERS) == PackageManager.PERMISSION_GRANTED

            list.sortedBy { it.simSlotIndex }.map { info ->
                val slot = info.simSlotIndex
                val carrier = (info.displayName?.toString()?.takeIf { it.isNotBlank() }
                    ?: info.carrierName?.toString()?.takeIf { it.isNotBlank() }
                    ?: "SIM")
                var num = ""
                if (canReadNumber) {
                    try {
                        @Suppress("DEPRECATION")
                        num = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            sm.getPhoneNumber(info.subscriptionId) ?: ""
                        } else {
                            info.number ?: ""
                        }
                    } catch (_: Exception) {}
                }
                val icc = try { info.iccId ?: "" } catch (_: Exception) { "" }
                val label = buildString {
                    append("卡 ${slot + 1} · $carrier")
                    if (num.isNotBlank()) append(" ($num)")
                }
                SimOption(
                    subId = info.subscriptionId,
                    slotIndex = slot,
                    carrierName = carrier,
                    number = num,
                    iccId = icc,
                    label = label
                )
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    fun resolvePhoneAccountHandle(ctx: Context): PhoneAccountHandle? {
        val saved = getSaved(ctx)
        if (saved.subId < 0 && saved.slotIndex < 0) return null
        if (ctx.checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) {
            return null
        }

        val telecom = ctx.getSystemService(TelecomManager::class.java) ?: return null
        val accounts = try {
            telecom.callCapablePhoneAccounts ?: emptyList()
        } catch (_: Exception) {
            emptyList()
        }
        if (accounts.isEmpty()) return null

        val activeSims = listActiveSims(ctx)
        val matchedSim = activeSims.firstOrNull {
            (saved.subId >= 0 && it.subId == saved.subId) ||
                (saved.slotIndex >= 0 && it.slotIndex == saved.slotIndex)
        }

        // 1. 精确匹配 handle.id 与 subscriptionId
        val targetSub = matchedSim?.subId ?: saved.subId
        if (targetSub >= 0) {
            val subStr = targetSub.toString()
            accounts.firstOrNull { it.id == subStr }?.let { return it }
        }

        // 2. 匹配 iccId（部分 Android 版本 / 厂商用 iccId 作为 PhoneAccountHandle.id）
        val targetIcc = matchedSim?.iccId.orEmpty()
        if (targetIcc.isNotBlank()) {
            accounts.firstOrNull {
                it.id.equals(targetIcc, ignoreCase = true) ||
                    it.id.contains(targetIcc, ignoreCase = true)
            }?.let { return it }
        }

        // 3. 按槽位顺序兜底（callCapablePhoneAccounts 通常按卡槽 0, 1 排列）
        val slot = matchedSim?.slotIndex ?: saved.slotIndex
        if (slot in accounts.indices) {
            return accounts[slot]
        }

        return null
    }
}
