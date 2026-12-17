package com.nemotex.app

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import kotlinx.coroutines.delay
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.UUID

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme {
                NemotexApp()
            }
        }
    }
}

@Composable
private fun NemotexApp() {
    val api = remember { ApiClient() }
    val context = LocalContext.current
    val sessionStore = remember(context) { SessionStore(context) }
    val mainHandler = remember { Handler(Looper.getMainLooper()) }
    var session by remember(sessionStore) { mutableStateOf(sessionStore.load()) }
    var activeConversation by remember { mutableStateOf<ConversationSummary?>(null) }
    var conversations by remember { mutableStateOf<List<ConversationSummary>>(emptyList()) }
    var incomingConversation by remember(session?.userId) { mutableStateOf<ConversationSummary?>(null) }
    var observedConversationIds by remember(session?.userId) { mutableStateOf<Set<String>?>(null) }
    var locallyCreatedConversationIds by remember(session?.userId) { mutableStateOf<Set<String>>(emptySet()) }
    var loadingConversations by remember { mutableStateOf(false) }
    var refreshConversations by remember { mutableIntStateOf(0) }
    var listError by remember { mutableStateOf<String?>(null) }
    val currentAccessToken by rememberUpdatedState(session?.accessToken)

    LaunchedEffect(session?.accessToken, session?.username, activeConversation?.id, refreshConversations) {
        loadingConversations = false
        val accessToken = session?.accessToken ?: return@LaunchedEffect
        if (session?.username == null) return@LaunchedEffect
        if (activeConversation != null) return@LaunchedEffect
        while (true) {
            if (!loadingConversations) {
                loadingConversations = true
                api.listConversations(accessToken) { result ->
                    mainHandler.post {
                        if (currentAccessToken != accessToken) return@post
                        loadingConversations = false
                        result.onSuccess { updated ->
                            val previousIds = observedConversationIds
                            val newConversation = previousIds?.let { knownIds ->
                                updated.firstOrNull {
                                    it.id !in knownIds && it.id !in locallyCreatedConversationIds
                                }
                            }
                            if (newConversation != null && incomingConversation == null) {
                                incomingConversation = newConversation
                            }
                            observedConversationIds = updated.mapTo(mutableSetOf()) { it.id }
                            conversations = updated
                            listError = null
                        }.onFailure {
                            listError = it.message ?: "Could not load conversations."
                        }
                    }
                }
            }
            delay(5_000)
        }
    }

    when {
        session == null -> SignInScreen(api, mainHandler) { signedIn ->
            sessionStore.save(signedIn)
            session = signedIn
        }
        session!!.username == null -> UsernameSetupScreen(
            api = api,
            mainHandler = mainHandler,
            session = session!!,
            onUsernameSet = { username ->
                val updatedSession = session!!.copy(username = username)
                sessionStore.save(updatedSession)
                session = updatedSession
            }
        )
        activeConversation != null -> ConversationScreen(
            api = api,
            mainHandler = mainHandler,
            session = session!!,
            conversation = activeConversation!!,
            onBack = {
                activeConversation = null
                refreshConversations += 1
            }
        )
        else -> ConversationListScreen(
            session = session!!,
            conversations = conversations,
            error = listError,
            onRefresh = { refreshConversations += 1 },
            onOpen = { activeConversation = it },
            onCreate = { username ->
                val token = session!!.accessToken
                api.findUserByUsername(token, username) { lookup ->
                    mainHandler.post {
                        lookup.onSuccess { user ->
                            api.createConversation(token, user.id) { result ->
                                mainHandler.post {
                                    result.onSuccess {
                                        activeConversation = it
                                        locallyCreatedConversationIds += it.id
                                        observedConversationIds = observedConversationIds.orEmpty() + it.id
                                        refreshConversations += 1
                                        listError = null
                                    }.onFailure {
                                        listError = it.message ?: "Could not create conversation."
                                    }
                                }
                            }
                        }.onFailure {
                            listError = it.message ?: "Could not find that username."
                        }
                    }
                }
            },
            onSignOut = {
                runCatching { sessionStore.clear() }
                    .onSuccess {
                        activeConversation = null
                        conversations = emptyList()
                        session = null
                    }
                    .onFailure { listError = it.message ?: "Could not clear the saved session." }
            }
        )
    }

    incomingConversation?.let { incoming ->
        val otherMember = incoming.memberIds.firstOrNull { it != session?.userId }
        AlertDialog(
            onDismissRequest = { incomingConversation = null },
            title = { Text("New conversation") },
            text = {
                Text("A user (${otherMember?.take(8) ?: "NEMOTEX"}) started a conversation with you.")
            },
            confirmButton = {
                TextButton(onClick = {
                    activeConversation = incoming
                    incomingConversation = null
                }) {
                    Text("Open chat")
                }
            },
            dismissButton = {
                TextButton(onClick = { incomingConversation = null }) {
                    Text("Later")
                }
            }
        )
    }
}

@Composable
private fun SignInScreen(
    api: ApiClient,
    mainHandler: Handler,
    onSignedIn: (AuthSession) -> Unit
) {
    var email by remember { mutableStateOf("") }
    var username by remember { mutableStateOf("") }
    var displayName by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var registering by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF0B0B12))
            .padding(24.dp),
        verticalArrangement = Arrangement.Center
    ) {
        Text("NEMOTEX", color = Color(0xFF8DF4D2), fontSize = 24.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(8.dp))
        Text(
            if (registering) "Create your account" else "Welcome back",
            color = Color.White,
            fontSize = 30.sp,
            fontWeight = FontWeight.Bold
        )
        Spacer(Modifier.height(20.dp))
        if (registering) {
            OutlinedTextField(
                value = displayName,
                onValueChange = { displayName = it },
                label = { Text("Display name") },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true
            )
            Spacer(Modifier.height(10.dp))
            OutlinedTextField(
                value = username,
                onValueChange = { username = it },
                label = { Text("Username") },
                supportingText = { Text("3-20 characters; letters, numbers or underscores.") },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true
            )
            Spacer(Modifier.height(10.dp))
        }
        OutlinedTextField(
            value = email,
            onValueChange = { email = it },
            label = { Text("Email") },
            modifier = Modifier.fillMaxWidth(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
            singleLine = true
        )
        Spacer(Modifier.height(10.dp))
        OutlinedTextField(
            value = password,
            onValueChange = { password = it },
            label = { Text("Password") },
            modifier = Modifier.fillMaxWidth(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            visualTransformation = PasswordVisualTransformation(),
            singleLine = true
        )
        error?.let {
            Spacer(Modifier.height(8.dp))
            Text(it, color = Color(0xFFFF9C9C))
        }
        Spacer(Modifier.height(16.dp))
        Button(
            modifier = Modifier.fillMaxWidth(),
            enabled = !busy,
            onClick = {
                busy = true
                error = null
                val callback: (Result<AuthSession>) -> Unit = { result ->
                    mainHandler.post {
                        busy = false
                        result.onSuccess { signedIn ->
                            try {
                                onSignedIn(signedIn)
                            } catch (failure: Exception) {
                                error = failure.message ?: "Could not save your session."
                            }
                        }.onFailure {
                            error = it.message ?: "Sign in failed."
                        }
                    }
                }
                if (registering) {
                    api.register(email.trim(), username.trim(), displayName.trim(), password, callback)
                } else {
                    api.login(email.trim(), password, callback)
                }
            }
        ) {
            if (busy) CircularProgressIndicator()
            else Text(if (registering) "Create account" else "Sign in")
        }
        TextButton(onClick = {
            registering = !registering
            error = null
        }) {
            Text(if (registering) "Already have an account? Sign in" else "New to NEMOTEX? Create account")
        }
    }
}

@Composable
private fun UsernameSetupScreen(
    api: ApiClient,
    mainHandler: Handler,
    session: AuthSession,
    onUsernameSet: (String) -> Unit
) {
    var username by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF0B0B12))
            .padding(24.dp),
        verticalArrangement = Arrangement.Center
    ) {
        Text("Choose your username", color = Color.White, fontSize = 28.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(8.dp))
        Text("This is how friends can find you. Use 3-20 letters, numbers or underscores; start with a letter.", color = Color(0xFFBFC1D1))
        Spacer(Modifier.height(16.dp))
        OutlinedTextField(
            value = username,
            onValueChange = { username = it },
            label = { Text("Username") },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true
        )
        error?.let {
            Spacer(Modifier.height(8.dp))
            Text(it, color = Color(0xFFFF9C9C))
        }
        Spacer(Modifier.height(16.dp))
        Button(
            modifier = Modifier.fillMaxWidth(),
            enabled = !busy,
            onClick = {
                busy = true
                error = null
                api.setUsername(session.accessToken, username.trim()) { result ->
                    mainHandler.post {
                        busy = false
                        result.onSuccess { savedUsername ->
                            try {
                                onUsernameSet(savedUsername)
                            } catch (failure: Exception) {
                                error = failure.message ?: "Could not save your session."
                            }
                        }.onFailure {
                            error = it.message ?: "Could not set username."
                        }
                    }
                }
            }
        ) {
            if (busy) CircularProgressIndicator() else Text("Set username")
        }
    }
}

@Composable
private fun ConversationListScreen(
    session: AuthSession,
    conversations: List<ConversationSummary>,
    error: String?,
    onRefresh: () -> Unit,
    onOpen: (ConversationSummary) -> Unit,
    onCreate: (String) -> Unit,
    onSignOut: () -> Unit
) {
    var memberId by remember { mutableStateOf("") }
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF0B0B12))
            .padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(modifier = Modifier.weight(1f)) {
                Text("NEMOTEX", color = Color(0xFF8DF4D2), fontSize = 22.sp, fontWeight = FontWeight.Bold)
                Text("Messages", color = Color.White, fontSize = 30.sp, fontWeight = FontWeight.Bold)
            }
            TextButton(onClick = onRefresh) { Text("Refresh") }
            TextButton(onClick = onSignOut) { Text("Sign out") }
        }
        Text("Signed in as ${session.displayName} (@${session.username})", color = Color(0xFFBFC1D1))
        OutlinedTextField(
            value = memberId,
            onValueChange = { memberId = it },
            label = { Text("Start chat with username") },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true
        )
        Button(
            onClick = { onCreate(memberId.trim()) },
            enabled = memberId.isNotBlank(),
            modifier = Modifier.fillMaxWidth()
        ) {
            Text("Find username and start chat")
        }
        error?.let { Text(it, color = Color(0xFFFF9C9C)) }
        if (conversations.isEmpty()) {
            Text("No conversations yet. Start one with a NEMOTEX user ID.", color = Color(0xFFBFC1D1))
        } else {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                items(conversations, key = { it.id }) { conversation ->
                    val otherMember = conversation.memberIds.firstOrNull { it != session.userId }
                    val title = conversation.title ?: "Chat with ${otherMember?.take(8) ?: "group"}"
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onOpen(conversation) },
                        color = Color(0xFF171722),
                        shape = RoundedCornerShape(18.dp)
                    ) {
                        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(title, color = Color.White, fontWeight = FontWeight.Bold)
                            Text(
                                conversation.lastMessage ?: "Start a conversation",
                                color = Color(0xFFBFC1D1)
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ConversationScreen(
    api: ApiClient,
    mainHandler: Handler,
    session: AuthSession,
    conversation: ConversationSummary,
    onBack: () -> Unit
) {
    val context = LocalContext.current
    val outbox = remember(context) { OfflineOutbox(context) }
    val messages = remember(conversation.id) { mutableStateListOf<ChatMessage>() }
    var pendingMessages by remember(conversation.id) {
        mutableStateOf(outbox.list(session.userId, conversation.id))
    }
    val inFlight = remember(conversation.id) { mutableSetOf<String>() }
    var draft by remember { mutableStateOf("") }
    var status by remember { mutableStateOf("Connecting…") }
    val realtime = remember(conversation.id, session.accessToken) { RealtimeMessagingClient() }

    fun mergeMessages(incoming: List<ChatMessage>) {
        val merged = (messages + incoming).distinctBy { it.id }.sortedBy { it.createdAt }
        messages.clear()
        messages.addAll(merged)
    }

    fun sendPending(pending: PendingMessage) {
        if (!inFlight.add(pending.id)) return
        api.sendMessage(session.accessToken, conversation.id, pending.body, pending.id) { result ->
            mainHandler.post {
                inFlight.remove(pending.id)
                result.onSuccess { sent ->
                    outbox.remove(session.userId, conversation.id, pending.id)
                    pendingMessages = outbox.list(session.userId, conversation.id)
                    mergeMessages(listOf(sent))
                    status = "Connected"
                }.onFailure {
                    status = "Message queued; retrying when connected"
                }
            }
        }
    }

    fun synchronize() {
        fun loadPage(cursor: String?, catchup: Boolean) {
            api.listMessages(session.accessToken, conversation.id, cursor) { result ->
                mainHandler.post {
                    result.onSuccess {
                        mergeMessages(it)
                        val nextCursor = it.lastOrNull()?.id
                        if (catchup && it.size == 100 && nextCursor != null) {
                            loadPage(nextCursor, true)
                        } else {
                            outbox.list(session.userId, conversation.id).forEach(::sendPending)
                        }
                    }.onFailure {
                        status = it.message ?: "Could not sync messages"
                    }
                }
            }
        }
        val cursor = messages.lastOrNull()?.id
        loadPage(cursor, cursor != null)
    }

    LaunchedEffect(conversation.id) {
        synchronize()
        realtime.connect(
            accessToken = session.accessToken,
            conversationId = conversation.id,
            onMessage = { message ->
                mergeMessages(listOf(message))
            },
            onReady = ::synchronize,
            onStatus = { status = it }
        )
        while (true) {
            delay(5_000)
            synchronize()
        }
    }
    DisposableEffect(realtime) {
        onDispose { realtime.close() }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF0B0B12))
            .padding(16.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = onBack) { Text("Back") }
            Column {
                Text(conversation.title ?: "Conversation", color = Color.White, fontWeight = FontWeight.Bold)
                Text(status, color = Color(0xFF8DF4D2), fontSize = 12.sp)
            }
        }
        LazyColumn(
            modifier = Modifier.weight(1f).fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            items(messages, key = { it.id }) { message ->
                MessageBubble(message.body, message.senderId == session.userId, false)
            }
            items(pendingMessages, key = { "pending-${it.id}" }) { message ->
                MessageBubble(message.body, true, true)
            }
        }
        Row(
            modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            OutlinedTextField(
                value = draft,
                onValueChange = { draft = it },
                modifier = Modifier.weight(1f),
                placeholder = { Text("Message") },
                maxLines = 4
            )
            Button(
                enabled = draft.isNotBlank(),
                onClick = {
                    val text = draft.trim()
                    val pending = PendingMessage(UUID.randomUUID().toString(), text)
                    outbox.enqueue(session.userId, conversation.id, pending)
                    pendingMessages = outbox.list(session.userId, conversation.id)
                    draft = ""
                    sendPending(pending)
                }
            ) {
                Text("Send")
            }
        }
    }
}

@Composable
private fun MessageBubble(text: String, mine: Boolean, pending: Boolean) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = if (mine) Arrangement.End else Arrangement.Start
    ) {
        Surface(
            modifier = Modifier.widthIn(max = 300.dp),
            color = if (mine) Color(0xFF164D43) else Color(0xFF171722),
            shape = RoundedCornerShape(16.dp)
        ) {
            Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
                Text(text, color = Color.White)
                if (pending) {
                    Text("Queued", color = Color(0xFF8DF4D2), fontSize = 11.sp)
                }
            }
        }
    }
}
