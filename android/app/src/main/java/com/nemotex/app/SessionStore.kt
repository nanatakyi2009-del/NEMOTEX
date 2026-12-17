package com.nemotex.app

import android.content.Context
import org.json.JSONException
import org.json.JSONObject

class SessionStore(context: Context) {
    private val preferences = context.getSharedPreferences("nemotex-session", Context.MODE_PRIVATE)

    fun load(): AuthSession? {
        val saved = preferences.getString(SESSION_KEY, null) ?: return null
        return try {
            val json = JSONObject(saved)
            AuthSession(
                userId = json.getString("userId"),
                email = json.getString("email"),
                displayName = json.getString("displayName"),
                username = json.optString("username").takeUnless { json.isNull("username") },
                accessToken = json.getString("accessToken")
            )
        } catch (_: JSONException) {
            clear()
            null
        }
    }

    fun save(session: AuthSession) {
        val json = JSONObject()
            .put("userId", session.userId)
            .put("email", session.email)
            .put("displayName", session.displayName)
            .put("username", session.username)
            .put("accessToken", session.accessToken)
        check(preferences.edit().putString(SESSION_KEY, json.toString()).commit()) {
            "Could not save your session on this device."
        }
    }

    fun clear() {
        check(preferences.edit().remove(SESSION_KEY).commit()) {
            "Could not clear the saved session on this device."
        }
    }

    private companion object {
        const val SESSION_KEY = "session"
    }
}
