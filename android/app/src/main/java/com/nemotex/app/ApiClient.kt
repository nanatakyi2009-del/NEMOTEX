package com.nemotex.app

import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.URLEncoder

data class AuthSession(
    val userId: String,
    val email: String,
    val displayName: String,
    val username: String?,
    val accessToken: String
)

data class DirectoryUser(
    val id: String,
    val username: String,
    val displayName: String
)

data class ConversationSummary(
    val id: String,
    val title: String?,
    val memberIds: List<String>,
    val lastMessage: String?
)

data class ChatMessage(
    val id: String,
    val conversationId: String,
    val senderId: String,
    val body: String,
    val createdAt: String
)

class ApiClient(private val baseUrl: String = BuildConfig.API_BASE_URL) {
    private val http = OkHttpClient()
    private val jsonType = "application/json; charset=utf-8".toMediaType()

    fun register(
        email: String,
        username: String,
        displayName: String,
        password: String,
        callback: (Result<AuthSession>) -> Unit
    ) {
        request(
            "POST",
            "/auth/register",
            JSONObject()
                .put("email", email)
                .put("username", username)
                .put("displayName", displayName)
                .put("password", password),
            parse = { response ->
                val json = JSONObject(response)
                val user = json.getJSONObject("user")
                AuthSession(
                    userId = user.getString("id"),
                    email = user.getString("email"),
                    displayName = user.getString("displayName"),
                    username = user.optString("username").takeUnless { user.isNull("username") },
                    accessToken = json.getString("accessToken")
                )
            },
            callback = callback
        )
    }

    fun login(email: String, password: String, callback: (Result<AuthSession>) -> Unit) {
        request(
            "POST",
            "/auth/login",
            JSONObject().put("email", email).put("password", password),
            parse = { response ->
                val json = JSONObject(response)
                val user = json.getJSONObject("user")
                AuthSession(
                    userId = user.getString("id"),
                    email = user.getString("email"),
                    displayName = user.getString("displayName"),
                    username = user.optString("username").takeUnless { user.isNull("username") },
                    accessToken = json.getString("accessToken")
                )
            },
            callback = callback
        )
    }

    fun findUserByUsername(
        token: String,
        username: String,
        callback: (Result<DirectoryUser>) -> Unit
    ) {
        val encodedUsername = URLEncoder.encode(username.trim().removePrefix("@"), "UTF-8")
        request("GET", "/users/lookup?username=$encodedUsername", token = token, parse = { response ->
            val user = JSONObject(response)
            DirectoryUser(
                id = user.getString("id"),
                username = user.getString("username"),
                displayName = user.getString("displayName")
            )
        }, callback = callback)
    }

    fun setUsername(token: String, username: String, callback: (Result<String>) -> Unit) {
        request(
            "PUT",
            "/users/username",
            JSONObject().put("username", username),
            token = token,
            parse = { response -> JSONObject(response).getString("username") },
            callback = callback
        )
    }

    fun listConversations(token: String, callback: (Result<List<ConversationSummary>>) -> Unit) {
        request("GET", "/conversations", token = token, parse = { response ->
            val array = JSONArray(response)
            (0 until array.length()).map { index ->
                val item = array.getJSONObject(index)
                val members = item.getJSONArray("memberIds")
                ConversationSummary(
                    id = item.getString("id"),
                    title = item.optString("title").takeUnless { item.isNull("title") },
                    memberIds = (0 until members.length()).map(members::getString),
                    lastMessage = item.optString("lastMessage").takeUnless { item.isNull("lastMessage") }
                )
            }
        }, callback = callback)
    }

    fun createConversation(token: String, memberId: String, callback: (Result<ConversationSummary>) -> Unit) {
        request(
            "POST",
            "/conversations",
            JSONObject().put("memberIds", JSONArray().put(memberId)),
            token = token,
            parse = { response ->
                val item = JSONObject(response)
                val members = item.getJSONArray("memberIds")
                ConversationSummary(
                    id = item.getString("id"),
                    title = item.optString("title").takeUnless { item.isNull("title") },
                    memberIds = (0 until members.length()).map(members::getString),
                    lastMessage = null
                )
            },
            callback = callback
        )
    }

    fun listMessages(
        token: String,
        conversationId: String,
        afterMessageId: String? = null,
        callback: (Result<List<ChatMessage>>) -> Unit
    ) {
        val cursor = afterMessageId?.let { "&after=$it" }.orEmpty()
        request("GET", "/conversations/$conversationId/messages?limit=100$cursor", token = token, parse = { response ->
            val array = JSONArray(response)
            (0 until array.length()).map { index -> parseMessage(array.getJSONObject(index)) }
        }, callback = callback)
    }

    fun sendMessage(
        token: String,
        conversationId: String,
        text: String,
        clientMessageId: String,
        callback: (Result<ChatMessage>) -> Unit
    ) {
        request(
            "POST",
            "/conversations/$conversationId/messages",
            JSONObject().put("body", text).put("clientMessageId", clientMessageId),
            token = token,
            parse = { response -> parseMessage(JSONObject(response)) },
            callback = callback
        )
    }

    private fun parseMessage(item: JSONObject) = ChatMessage(
        id = item.getString("id"),
        conversationId = item.getString("conversationId"),
        senderId = item.getString("senderId"),
        body = item.getString("body"),
        createdAt = item.getString("createdAt")
    )

    private fun <T> request(
        method: String,
        path: String,
        body: JSONObject? = null,
        token: String? = null,
        parse: (String) -> T,
        callback: (Result<T>) -> Unit
    ) {
        val builder = Request.Builder()
            .url(baseUrl.trimEnd('/') + path)
            .header("Accept", "application/json")
        token?.let { builder.header("Authorization", "Bearer $it") }
        val requestBody = body?.toString()?.toRequestBody(jsonType)
        when (method) {
            "GET" -> builder.get()
            else -> builder.method(method, requestBody)
        }

        http.newCall(builder.build()).enqueue(object : Callback {
            override fun onFailure(call: Call, error: IOException) {
                callback(Result.failure(error))
            }

            override fun onResponse(call: Call, response: Response) {
                response.use {
                    val content = it.body?.string().orEmpty()
                    if (!it.isSuccessful) {
                        val detail = runCatching { JSONObject(content).optString("message") }
                            .getOrNull()
                            ?.takeIf(String::isNotBlank)
                            ?: "Request failed (${it.code})."
                        callback(Result.failure(IllegalStateException(detail)))
                        return
                    }
                    callback(runCatching { parse(content) })
                }
            }
        })
    }
}
