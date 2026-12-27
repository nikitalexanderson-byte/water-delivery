package ru.farvater.driver

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.delay
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.filter

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            val model: DriverModel = viewModel()
            val dark = model.theme == "dark" || (model.theme == "system" && isSystemInDarkTheme())
            SideEffect {
                val bars =
                    androidx.core.view.WindowCompat.getInsetsController(window, window.decorView)
                bars.isAppearanceLightStatusBars = !dark
                bars.isAppearanceLightNavigationBars = !dark
            }
            MaterialTheme(colorScheme = if (dark) Dark else Light) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    Column(Modifier.fillMaxSize().safeDrawingPadding()) {
                        AppUpdateNotice()
                        Box(Modifier.weight(1f).fillMaxWidth()) {
                            val office = model.officeSession
                            when {
                                office != null -> key(office) { OfficeWorkspace(office, model) }
                                model.teamSetup -> TeamSetup(model)
                                model.signedIn -> DriverWorkspace(model)
                                else -> Access(model)
                            }
                            model.workspaceRole?.let { FirstRunHelpGuide(it) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Access(model: DriverModel) {
    var choosing by rememberSaveable { mutableStateOf(false) }
    var role by rememberSaveable { mutableStateOf<RegistrationRole?>(null) }
    val back = { model.dismissMessage(); if (role != null) role = null else choosing = false }
    BackHandler(choosing) { if (!model.busy) back() }
    when {
        role != null -> RegisterAccount(model, requireNotNull(role), back)
        choosing -> AccountEntry("Как вы будете работать?", back) {
            Muted("Выберите роль, которую администратор указал в приглашении.")
            RegistrationChoices { role = it }
        }
        else -> SignIn(model) { model.dismissMessage(); choosing = true }
    }
}

@Composable
private fun SignIn(model: DriverModel, signUp: () -> Unit) {
    var email by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var visible by remember { mutableStateOf(false) }
    val focus = LocalFocusManager.current
    val ready = email.isNotBlank() && password.isNotBlank() && !model.busy
    val login = {
        if (ready) {
            focus.clearFocus()
            model.login(email, password)
        }
    }
    Column(
        Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Surface(color = Ink, modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(start = 24.dp, top = 24.dp, end = 24.dp, bottom = 26.dp)) {
                Wordmark(true)
                Spacer(Modifier.height(26.dp))
                Text(
                    "Вход в\nWaySlate",
                    modifier = Modifier.semantics { heading() },
                    color = Color.White,
                    fontSize = 36.sp,
                    lineHeight = 40.sp,
                    letterSpacing = (-1).sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }
        Column(
            Modifier.widthIn(max = 520.dp).fillMaxWidth().padding(22.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Heading("Вход")
            OutlinedTextField(
                value = email,
                onValueChange = { email = it },
                label = { Text("Электронная почта") },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true,
                shape = RoundedCornerShape(12.dp),
                keyboardOptions =
                    KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next),
                keyboardActions = KeyboardActions(onNext = { focus.moveFocus(FocusDirection.Down) }),
            )
            OutlinedTextField(
                value = password,
                onValueChange = { password = it },
                label = { Text("Пароль") },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true,
                shape = RoundedCornerShape(12.dp),
                visualTransformation =
                    if (visible) VisualTransformation.None else PasswordVisualTransformation(),
                keyboardOptions =
                    KeyboardOptions(
                        keyboardType = KeyboardType.Password,
                        imeAction = ImeAction.Done,
                    ),
                keyboardActions = KeyboardActions(onDone = { login() }),
                trailingIcon = {
                    IconButton(onClick = { visible = !visible }) {
                        Symbol(Mark.Eye, if (visible) "Скрыть пароль" else "Показать пароль")
                    }
                },
            )
            if (model.message.isNotBlank()) Feedback(model.message, model.failed)
            Action(if (model.busy) "Вход…" else "Войти", ready, click = login)
            OutlinedButton(
                onClick = signUp, enabled = !model.busy,
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
            ) { Text("Создать аккаунт") }
            UpdateSettings()
            PrivacyLinks()
        }
    }
}

private enum class Tab(val label: String, val icon: Mark) {
    Shift("Смена", Mark.Shift),
    Orders("Заказы", Mark.Orders),
    Route("Маршрут", Mark.Route),
    Stock("Остатки", Mark.Stock),
    Account("Профиль", Mark.Person),
}

@Composable
private fun DriverWorkspace(model: DriverModel) {
    val pages = rememberSaveableStateHolder()
    var tab by rememberSaveable { mutableStateOf(Tab.Shift) }
    var detail by rememberSaveable(model.date) { mutableIntStateOf(0) }
    var form by rememberSaveable(model.date) { mutableStateOf("") }
    var objectId by rememberSaveable(model.date) { mutableIntStateOf(0) }
    var remainderProduct by rememberSaveable(model.date) { mutableIntStateOf(0) }
    val day = model.day
    val next = day?.focus(model.date == model.today)
    val locked = model.busy || model.offline || model.pending != null
    val stop = day?.stops?.find { it.id == detail }
    val today = model.date == model.today
    val availableDate = today || model.date == model.tomorrow
    val route = day?.trips?.firstOrNull { availableDate && it.status != "returned" }
    val upcoming = day?.stops.orEmpty().filter { !it.onSite && it.status == "assigned" }
    val routeStops = upcoming.filter { it.tripId == route?.id }
    val recommendationTrip = route?.takeIf { routeStops.isNotEmpty() || it.status == "active" }
    val routeVersions = upcoming.map { it.id to it.version }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var mapFix by remember(recommendationTrip?.id, tab) { mutableStateOf<DeviceFix?>(null) }
    val hasMapFix = mapFix.routePosition() != null
    var recommendationRefresh by remember { mutableIntStateOf(0) }
    var recommendation by remember(recommendationTrip?.id, recommendationTrip?.stockRevision, routeVersions, recommendationRefresh) {
        mutableStateOf<NextDelivery?>(null)
    }
    LaunchedEffect(recommendationTrip?.id, recommendationTrip?.stockRevision, routeVersions, recommendationRefresh,
        model.offline, tab, lifecycle, hasMapFix) {
        val tripId = recommendationTrip?.id ?: return@LaunchedEffect
        if (tab != Tab.Shift && tab != Tab.Route) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            do {
                if (!model.busy || recommendation == null) {
                    recommendation = if (model.offline) NextDelivery(reason = "Для расчёта нужна связь с сервером.")
                    else try {
                        model.nextDelivery(tripId, mapFix.routePosition(), tab == Tab.Route)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        NextDelivery(reason = "Не удалось рассчитать маршрут. Обновите подсказку.")
                    }
                }
                if (recommendationTrip.status != "active" || model.offline) break
                delay(if (tab == Tab.Route) 15_000 else 60_000)
            } while (true)
        }
    }
    val activeStopTrip = stop?.let { day.activeStopTrip(it, today) }
    val orderSnackbar = remember { SnackbarHostState() }
    LaunchedEffect(model, orderSnackbar, model.orderPopups) {
        if (!model.orderPopups) {
            orderSnackbar.currentSnackbarData?.dismiss()
            return@LaunchedEffect
        }
        snapshotFlow { model.orderPopup }.filter { it.isNotEmpty() }.collectLatest { updates ->
            model.consumeOrderPopup()
            orderSnackbar.showSnackbar(updates.singleOrNull()?.title ?: "Новые изменения заказов · ${updates.size}")
        }
    }
    AutomaticTripTracking(model.trackingAccount, model.activeTrackingTrip)
    LaunchedEffect(lifecycle, form, model.date) {
        if (form.isEmpty())
            lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
                while (true) {
                    delay(20_000)
                    if (!model.busy && model.pending == null) model.refresh()
                }
            }
    }
    LaunchedEffect(model.pending, model.busy) {
        if (model.pending != null && !model.busy) form = ""
    }
    fun open(kind: String, id: Int) {
        form = kind
        objectId = id
        model.dismissMessage()
    }
    fun applyFirstStop(stop: Stop) {
        val input = json("order_id" to stop.id, "version" to stop.version).put("position", mapFix.routePosition())
        model.write("trips/${stop.tripId}/route-order", input,
            "Маршрут перестроен") {
            form = ""
            recommendationRefresh++
        }
    }
    val routeRecommendation: @Composable (Int) -> Unit = { tripId ->
        if (recommendationTrip?.id == tripId && routeStops.isNotEmpty())
            NextDeliveryCard(routeStops, recommendationTrip.status == "active", recommendation, locked,
                { recommendationRefresh++ }, { open("first-stop", tripId) }, ::applyFirstStop) { detail = it }
    }
    fun afterDelivery(id: Int) {
        if (tab != Tab.Orders) tab = Tab.Shift
        detail = model.day?.stops?.find { it.id == id && it.shortBrands.isNotEmpty() }?.id ?: 0
    }
    fun runNext(task: ShiftFocus) {
        when (task.kind) {
            "confirm", "crew" -> open("crew", task.id)
            "new_sale" -> open("new_sale", task.id)
            "point" -> detail = task.id
            "preview" -> tab = Tab.Route
            "report" -> tab = Tab.Stock
            "start", "start-unassigned",
            "pump-sale",
            "return",
            "settle" -> open(task.kind, task.id)
        }
    }
    val canBack = stop != null || tab != Tab.Shift
    BackHandler(enabled = canBack && form.isEmpty()) {
        if (stop != null) detail = 0 else tab = Tab.Shift
    }
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        snackbarHost = { SnackbarHost(orderSnackbar) },
        topBar = {
            if (stop != null)
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconButton(onClick = { detail = 0 }) { Symbol(Mark.Back, "Назад") }
                    Text("Точка ${stop.position}", fontWeight = FontWeight.SemiBold)
                }
            else
                Row(
                    Modifier.fillMaxWidth().padding(start = 18.dp, end = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Wordmark()
                    Spacer(Modifier.weight(1f))
                    if (tab != Tab.Account) {
                        OrderDateButton(model.date, !model.busy && model.pending == null && model.today.isNotBlank(),
                            displayDay(model.date).ifBlank { "Дата" }, model::refresh)
                        IconButton(onClick = { model.refresh() }, enabled = !model.busy) {
                            Symbol(Mark.Refresh, "Обновить смену")
                        }
                    }
                }
        },
        bottomBar = {
            if (stop == null)
                NavigationBar(
                    containerColor = MaterialTheme.colorScheme.surface,
                    tonalElevation = 0.dp,
                    windowInsets = WindowInsets(0, 0, 0, 0),
                ) {
                    Tab.entries.forEach { dest ->
                        NavigationBarItem(
                            selected = tab == dest,
                            onClick = { tab = dest },
                            icon = { Symbol(dest.icon) },
                            label = { Text(dest.label) },
                            colors =
                                NavigationBarItemDefaults.colors(
                                    indicatorColor = MaterialTheme.colorScheme.secondaryContainer,
                                    selectedIconColor =
                                        MaterialTheme.colorScheme.onSecondaryContainer,
                                ),
                        )
                    }
                }
            else if (activeStopTrip != null && stop.status == "assigned") {
                Surface(color = MaterialTheme.colorScheme.surface) {
                    Box(
                        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Box(Modifier.widthIn(max = 600.dp)) {
                            Action("Подтвердить доставку", !locked, Mark.Check) {
                                open("deliver", stop.id)
                            }
                        }
                    }
                }
            }
        },
    ) { padding ->
        Column(
            Modifier.fillMaxSize().padding(padding),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            if (model.busy) LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
            if (model.pending != null && !model.busy) {
                Column(Modifier.widthIn(max = 640.dp).fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
                    CardBlock {
                        Heading("Операция ожидает ответа")
                        Muted("Повторим сохранённую запись с тем же номером операции.")
                        Action("Проверить и повторить", true, Mark.Refresh) {
                            model.retry { path ->
                                if (path.endsWith("/deliver")) afterDelivery(path.split('/')[1].toInt())
                                else if (path.endsWith("/fail") || path.endsWith("/keep-original-delivery")) {
                                    if (tab != Tab.Orders) tab = Tab.Shift
                                    detail = 0
                                }
                            }
                        }
                    }
                }
            }
            pages.SaveableStateProvider("${tab.name}/$detail/${model.date}") {
                Column(
                    Modifier.widthIn(max = 640.dp)
                        .fillMaxSize()
                        .verticalScroll(rememberScrollState())
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    if (model.pending == null && model.offline)
                        Feedback("Нет связи. Показана последняя загруженная смена.", true)
                    if (model.message.isNotBlank() && (!model.offline || !model.failed))
                        Feedback(model.message, model.failed)
                    day?.orderUpdates?.forEach { update ->
                        CardBlock {
                            Heading(update.title)
                            if (day.stops.any { it.id == update.orderId })
                                TextButton(onClick = { detail = update.orderId }) { Text("Открыть заказ") }
                            TextButton(onClick = { model.readOrderUpdate(update) }, enabled = !locked) {
                                Text("Отметить прочитанным")
                            }
                        }
                    }
                    when {
                        stop != null -> PointView(stop, day, next, activeStopTrip, today, locked, ::open, { tripId, productId ->
                            remainderProduct = productId
                            open("remainder_sale", tripId)
                        }) {
                            model.write("orders/${stop.id}/arrive", json("version" to stop.version), "Прибытие отмечено.")
                        }
                        tab == Tab.Account -> AccountView(model) { open("password", 0) }
                        tab == Tab.Orders -> {
                            Action("Новый заказ", !locked && day?.products?.isNotEmpty() == true) { open("driver-order", 0) }
                            OrdersView(day) { detail = it }
                        }
                        tab == Tab.Shift -> ShiftView(model, day, next, locked, ::runNext) {
                            recommendationTrip?.let { routeRecommendation(it.id) }
                        }
                        tab == Tab.Route -> RouteView(day, next, model.mapBase, model.roads, today, locked,
                            run = ::runNext, recommendation = routeRecommendation, preview = recommendation,
                            onLocation = { mapFix = it }, refreshRoute = { recommendationRefresh++ }) { detail = it }
                        else -> InventoryView(day, today, locked) { open("new_sale", it) }
                    }
                    Spacer(Modifier.height(2.dp))
                }
            }
        }
    }
    val dismiss = { if (!model.busy) form = "" }
    val saved = {
        detail = 0
        if (form == "settle") tab = Tab.Stock
        if (form == "deliver") afterDelivery(objectId)
        if (form in listOf("fail", "keep-original-delivery") && tab != Tab.Orders) tab = Tab.Shift
        if (form == "start-unassigned") tab = Tab.Shift
        form = ""
    }
    val serverError = model.message.takeIf { model.failed }.orEmpty()
    when (form) {
        "" -> {}
        "crew" -> day?.shift?.takeIf { it.id == objectId }?.let { shift ->
            var loader by rememberSaveable(shift.id) { mutableStateOf(shift.loader) }
            val confirm = shift.status == "pending"
            FormPage(if (confirm) "Подтверждение выхода" else "Состав экипажа",
                if (confirm) "Подтвердить выход" else "Сохранить состав", dismiss,
                confirm = { model.write("shifts/${shift.id}/confirm", json("has_loader" to loader),
                    if (confirm) "Выход подтверждён" else "Состав экипажа обновлён", saved) },
                enabled = !locked && day.canEditCrew(), error = serverError) {
                CardBlock {
                    Heading(shift.vehicle)
                    Muted("${clock(shift.start)}–${clock(shift.end)} · ${displayDay(model.date)}")
                    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp)
                        .toggleable(value = loader, role = Role.Checkbox, onValueChange = { loader = it }),
                        verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(checked = loader, onCheckedChange = null)
                        Spacer(Modifier.width(12.dp))
                        Text("С грузчиком")
                    }
                }
            }
        }
        "password" -> PasswordDialog(dismiss, !model.busy, serverError, model::changePassword)
        "driver-order" -> DriverOrderForm(model.date, day?.products.orEmpty(), !locked, serverError, dismiss) { body ->
            model.write("driver-orders", body, "Заказ добавлен в очередь", saved)
        }
        "first-stop" -> FirstStopDialog(upcoming.filter { it.tripId == objectId }, !locked, serverError, dismiss, ::applyFirstStop)
        "keep-original-delivery" -> day?.stops?.find { it.id == objectId }?.let { point ->
            point.originalDelivery?.let { original ->
                val dateLabel = displayDay(original.date)
                FormPage("Оставить заказ на $dateLabel", "Оставить на $dateLabel", dismiss,
                    confirm = {
                        model.write("orders/${point.id}/keep-original-delivery", json("version" to point.version),
                            "Заказ оставлен на $dateLabel", saved)
                    }, enabled = !locked && original.window != null, error = serverError) {
                    Heading(point.address)
                    Text(original.label)
                    Muted("Заказ уйдёт из текущего рейса и появится в очереди оператора на $dateLabel.")
                }
            }
        }
        "pump-sale" -> PumpSaleDialog(day?.pumpPrice, dismiss, !locked, serverError) { body ->
            model.write("trips/$objectId/pump-sale", body, "Продажа помпы записана в смену", saved)
        }
        "sale", "new_sale", "remainder_sale" -> {
            val existing = form == "sale"
            val point = if (existing) day?.stops?.find { it.id == objectId } else null
            val tripId = if (existing) point?.tripId else objectId
            val trip = day?.trips?.find { it.id == tripId }
            if (trip != null)
                SaleDialog(point, trip, day.sales(trip), day.products, model.shellPrice, day.pumpPrice,
                    remainderProduct.takeIf { form == "remainder_sale" }, model::searchSaleCustomers,
                    dismiss, !locked, serverError) { body ->
                    model.write(
                        "trips/${trip.id}/sale",
                        body,
                        "Заказ на месте учтён",
                        saved,
                    )
                }
        }
        else ->
            OperationDialog(form, objectId, day, dismiss, !locked, serverError) { path, body, label
                ->
                model.write(path, body, label, saved)
            }
    }
}
