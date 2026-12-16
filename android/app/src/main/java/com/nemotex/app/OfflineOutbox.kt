package com.nemotex.app

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

data class PendingMessage(val id: String, val body: String)

class OfflineOutbox(context: Context) {
    private val preferences = context.getSharedPreferences("nemotex-outbox", Context.MODE_PRIVATE)

    fun list(userId: String, conversationId: String): List<PendingMessage> {
        val messages = JSONArray(preferences.getString(key(userId, conversationId), "[]") ?: "[]")
        return (0 until messages.length()).map { index ->
            val item = messages.getJSONObject(index)
            PendingMessage(
                id = item.getString("id"),
                body = item.getString("body")
            )
        }
    }

    fun enqueue(userId: String, conversationId: String, message: PendingMessage) {
        val messages = JSONArray()
        list(userId, conversationId).forEach { existing ->
            messages.put(toJson(existing))
        }
        messages.put(toJson(message))
        preferences.edit().putString(key(userId, conversationId), messages.toString()).apply()
    }

    fun remove(userId: String, conversationId: String, messageId: String) {
        val messages = JSONArray()
        list(userId, conversationId)
            .filterNot { it.id == messageId }
            .forEach { messages.put(toJson(it)) }
        preferences.edit().putString(key(userId, conversationId), messages.toString()).apply()
    }

    private fun toJson(message: PendingMessage) = JSONObject()
        .put("id", message.id)
        .put("body", message.body)

    private fun key(userId: String, conversationId: String) = "$userId:$conversationId"
}
