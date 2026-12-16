package com.nemotex.app

import android.os.Handler
import android.os.Looper
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import kotlin.math.min

class RealtimeMessagingClient(private val baseUrl: String = BuildConfig.API_BASE_URL) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val http = OkHttpClient.Builder()
        .pingInterval(30, TimeUnit.SECONDS)
        .build()

    @Volatile
    private var closed = false
    private var socket: WebSocket? = null
    private var token = ""
    private var conversationId = ""
    private var retryCount = 0
    private var onMessage: (ChatMessage) -> Unit = {}
    private var onReady: () -> Unit = {}
    private var onStatus: (String) -> Unit = {}
    private var retryTask: Runnable? = null

    fun connect(
        accessToken: String,
        conversationId: String,
        onMessage: (ChatMessage) -> Unit,
        onReady: () -> Unit,
        onStatus: (String) -> Unit
    ) {
        closed = false
        token = accessToken
        this.conversationId = conversationId
        this.onMessage = onMessage
        this.onReady = onReady
        this.onStatus = onStatus
        open()
    }

    fun close() {
        closed = true
        retryTask?.let(mainHandler::removeCallbacks)
        retryTask = null
        socket?.close(1000, "Conversation closed")
        socket = null
        http.dispatcher.executorService.shutdown()
    }

    private fun open() {
        if (closed) return
        val endpoint = baseUrl.trimEnd('/')
            .replaceFirst("https://", "wss://")
            .replaceFirst("http://", "ws://") + "/realtime"
        val request = Request.Builder().url(endpoint).build()
        socket = http.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                webSocket.send(
                    JSONObject()
                        .put("type", "authenticate")
                        .put("accessToken", token)
                        .toString()
                )
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val event = runCatching { JSONObject(text) }.getOrNull() ?: return
                when (event.optString("type")) {
                    "authenticated" -> webSocket.send(
                        JSONObject()
                            .put("type", "subscribe")
                            .put("conversationId", conversationId)
                            .toString()
                    )
                    "subscribed" -> {
                        retryCount = 0
                        mainHandler.post(onReady)
                        mainHandler.post { onStatus("Connected") }
                    }
                    "message.created" -> {
                        val message = event.optJSONObject("message") ?: return
                        val parsed = ChatMessage(
                            id = message.optString("id"),
                            conversationId = message.optString("conversationId"),
                            senderId = message.optString("senderId"),
                            body = message.optString("body"),
                            createdAt = message.optString("createdAt")
                        )
                        mainHandler.post { onMessage(parsed) }
                    }
                    "error" -> {
                        if (event.optString("code") == "unauthorized") {
                            closed = true
                            mainHandler.post { onStatus("Session expired. Sign in again.") }
                        } else {
                            mainHandler.post { onStatus("Realtime connection needs attention") }
                        }
                    }
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                scheduleReconnect()
            }

            override fun onFailure(webSocket: WebSocket, error: Throwable, response: Response?) {
                scheduleReconnect()
            }
        })
    }

    private fun scheduleReconnect() {
        if (closed || retryTask != null) return
        val delaySeconds = min(30L, 1L shl min(retryCount, 5))
        retryCount += 1
        mainHandler.post { onStatus("Reconnecting…") }
        retryTask = Runnable {
            retryTask = null
            open()
        }.also { mainHandler.postDelayed(it, delaySeconds * 1000) }
    }
}
