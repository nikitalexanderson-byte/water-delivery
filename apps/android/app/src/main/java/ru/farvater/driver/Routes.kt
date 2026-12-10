package ru.farvater.driver

import android.Manifest
import android.os.SystemClock
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import org.json.JSONArray
import org.json.JSONObject

private val routeColors =
    listOf(Color(0xFF16766C), Color(0xFF3865BA), Color(0xFFA55423), Color(0xFF7754A9))

@Composable
internal fun RouteView(day: Day?, task: ShiftFocus?, base: MapBase, repository: RoadRepository, today: Boolean,
    locked: Boolean, run: (ShiftFocus) -> Unit, recommendation: @Composable (Int) -> Unit,
    preview: NextDelivery?, onLocation: (DeviceFix?) -> Unit, refreshRoute: () -> Unit, select: (Int) -> Unit) {
    Heading("Маршрут", true)
    var mapped by rememberSaveable { mutableStateOf(true) }
    var example by rememberSaveable { mutableStateOf(false) }
    val dark = MaterialTheme.colorScheme.background == Dark.background
    if (example) {
        ExampleMap(base, dark, repository) { example = false }
        return
    }
    val published = day?.trips.orEmpty().takeIf { day?.shift?.published == true }.orEmpty()
    val choices = published.map { it.id }
    var filter by rememberSaveable(choices) { mutableIntStateOf(0) }
    val activeTrip = published.firstOrNull { today && it.status == "active" }
    val activePreview = preview?.takeIf { activeTrip != null && it.road != null }
    val shown = day?.mapTrips(filter).orEmpty().map { row ->
        if (row.trip.id != activeTrip?.id || activePreview == null) row else {
            val byId = row.points.associateBy { it.id }
            row.copy(points = activePreview.remaining.mapNotNull { stop ->
                byId[stop.orderId]?.copy(position = stop.position, eta = stop.eta, latitude = stop.lat, longitude = stop.lon)
            })
        }
    }
    val sharing by TripTrackingService.state.collectAsState()
    Surface(shape = RoundedCornerShape(14.dp), color = MaterialTheme.colorScheme.surfaceVariant) {
        Row(
            Modifier.fillMaxWidth().padding(4.dp).height(IntrinsicSize.Min),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            listOf(false to "Список", true to "Карта рейсов").forEach { (map, label) ->
                val active = map == mapped
                Surface(
                    onClick = { mapped = map },
                    selected = active,
                    modifier = Modifier.weight(1f).heightIn(min = 48.dp).fillMaxHeight(),
                    shape = RoundedCornerShape(11.dp),
                    color =
                        if (active) MaterialTheme.colorScheme.surface
                        else MaterialTheme.colorScheme.surfaceVariant,
                ) {
                    Row(
                        Modifier.padding(horizontal = 5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.Center,
                    ) {
                        Symbol(if (map) Mark.Pin else Mark.Route, size = 17)
                        Spacer(Modifier.width(6.dp))
                        Text(label, style = MaterialTheme.typography.labelLarge)
                    }
                }
            }
        }
    }
    if (mapped) {
        TextButton(onClick = { example = true }, modifier = Modifier.heightIn(min = 48.dp)) {
            Symbol(Mark.Route, size = 17)
            Spacer(Modifier.width(8.dp))
            Text("Учебный маршрут")
        }
    }
    val viewingActive = activeTrip != null && shown.any { it.trip.id == activeTrip.id }
    val focus = task?.id.takeIf { task?.kind == "point" }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var navigation by remember(activeTrip?.id, focus) { mutableStateOf<JSONObject?>(null) }
    LaunchedEffect(activeTrip?.id, mapped, viewingActive, focus, lifecycle, activePreview != null) {
        val id = activeTrip?.id ?: return@LaunchedEffect
        if (!viewingActive || !mapped || activePreview != null) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                navigation = try {
                    repository.navigation(id)
                } catch (error: CancellationException) {
                    throw error
                } catch (_: Exception) {
                    json("status" to "unavailable")
                }
                delay(5_000)
            }
        }
    }
    if (task != null && task.kind in setOf("start", "return") && shown.any { it.trip.id == task.id }) {
        Action(if (task.kind == "start") "Проверить загрузку и выехать" else "Отметить возврат",
            !locked, if (task.kind == "start") Mark.Van else Mark.Route) { run(task) }
    }
    shown.forEach { recommendation(it.trip.id) }
    if (day != null && activeTrip != null && shown.any { it.trip.id == activeTrip.id }) {
        NewSaleAction(day, activeTrip, locked) { run(ShiftFocus("new_sale", activeTrip.id)) }
        OutlinedButton(onClick = { run(ShiftFocus("pump-sale", activeTrip.id)) }, enabled = !locked,
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) { Text("Продажа помпы") }
    }
    if (!mapped) activeTrip?.let { TrackingPanel(it.id, sharing) }
    if (published.size > 1)
        Row(
            Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            FilterChip(
                selected = filter == 0,
                onClick = { filter = 0 },
                label = { Text("Все рейсы") },
                modifier = Modifier.heightIn(min = 48.dp),
            )
            published.forEach { trip ->
                FilterChip(
                    selected = filter == trip.id,
                    onClick = { filter = trip.id },
                    label = { Text("Рейс ${trip.number}") },
                    leadingIcon = {
                        Surface(
                            color =
                                routeColors[(trip.number - 1).coerceAtLeast(0) % routeColors.size],
                            shape = CircleShape,
                            modifier = Modifier.size(11.dp),
                        ) {}
                    },
                    modifier = Modifier.heightIn(min = 48.dp),
                )
            }
        }
    val bottles = shown.sumOf { t -> t.points.sumOf { it.water } }
    Text(
        withMetrics(
            "Маршрут · ${shown.sumOf {it.points.size}} точ.    Груз · $bottles бут. / ${bottles*20} кг"
        ),
        style = MaterialTheme.typography.labelLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    val activeId = activeTrip?.id?.takeIf { viewingActive }
    val payload = mapPayload(shown, if (filter == 0) activeId ?: filter else filter,
        focus.takeUnless { viewingActive }, base, dark)
    val roads = roadRows(payload, base, false, repository, activeId, activePreview?.road, refreshRoute)
    RoadTotal(roads)
    if (!mapped) {
        RoadSummary(roads, base.label)
        if (day == null || shown.isEmpty())
            CardBlock {
                Heading("Точек пока нет")
                Muted(
                    if (day?.shift?.published == false)
                        "Маршрут на завтра публикуется с 18:00 по времени базы."
                    else "Здесь появятся назначенные точки в порядке доставки."
                )
            }
        else shown.forEach { row ->
            if (row.trip.id == activeId && activePreview != null) CardBlock {
                Heading("Порядок оставшихся доставок")
                row.points.forEach { point -> Setting(Mark.Pin, "Точка ${point.position}", point.address) { select(point.id) } }
            } else TripList(row.trip, day, task, select)
        }
    } else {
        val points = shown.flatMap { it.points }
        if (viewingActive) {
            val target = navigation?.optJSONObject("target").takeIf { activePreview == null }
            val targetId = target?.optString("id")
            val point = if (activePreview != null) shown.find { it.trip.id == activeId }?.points?.firstOrNull()
                else points.find { it.id == (targetId?.toIntOrNull() ?: focus) && targetId != "base" }
            val isBase = targetId == "base" || (target == null && point == null)
            CardBlock {
                Heading(if (isBase) "Возврат на базу" else "Следующая точка")
                val depot = activeTrip?.base ?: base
                val address = target?.optString("address")?.takeIf { it.isNotBlank() } ?: point?.address
                    ?: depot.label.ifBlank { "Производственная база" }
                Text(address)
                val status = activePreview?.road?.optString("status") ?: navigation?.optString("status")
                Muted(when {
                    status == "arrived" || point?.arrived == true -> "Прибытие отмечено. Завершите доставку."
                    status == "ready" && activePreview?.origin == "last_stop" -> "Путь по дорогам от последней посещённой точки"
                    status == "ready" && activePreview?.origin == "base" -> "Путь по дорогам от базы. Включите геолокацию для расчёта от телефона."
                    status == "ready" -> "Текущий путь по дорогам"
                    status == "rerouting" -> "Перестраиваем путь от вашего местоположения…"
                    status == "missing_target" -> "Для этой точки нужны координаты."
                    status == "disabled" -> "Расчёт пути по дорогам отключён на сервере."
                    status == "unavailable" -> "Сервис дорожных маршрутов временно недоступен."
                    else -> "Ожидаем точную геопозицию для расчёта пути."
                })
                if (status != "arrived" && point?.arrived != true) {
                    val lat = target?.optDouble("lat")?.takeIf { it.isFinite() }
                    val lon = target?.optDouble("lon")?.takeIf { it.isFinite() }
                    NavigateTo(address, lat ?: if (isBase) depot.lat else point?.latitude,
                        lon ?: if (isBase) depot.lon else point?.longitude)
                }
            }
        }
        activeTrip?.takeIf { viewingActive }?.let { TrackingPanel(it.id, sharing) }
        val phones = points.map { it.phone }.filter { it.isNotBlank() }.toSet()
        val orderIds = points.map { it.id }.toSet()
        payload.put("nativeOrderLinks", true)
        LocatedMap(followRoute = viewingActive) { fix, request ->
            LaunchedEffect(fix) { onLocation(fix) }
            val tracked = sharing.fix?.takeIf { shown.any { route -> route.trip.id == sharing.tripId } }
            val stale = tracked?.point?.ageSeconds(SystemClock.elapsedRealtime())?.let { it >= 45 } == true
            payload.put("tracked", JSONArray().apply {
                if (tracked != null) put(tracked.mapJson().put("driver_name", "Я на рейсе")
                    .put("trip_id", sharing.tripId).put("stale", stale))
            })
            payload.put("navigation", JSONObject().apply {
                if (activeId != null && activePreview != null) {
                    val nextPoint = shown.find { it.trip.id == activeId }?.points?.firstOrNull()
                    put(activeId.toString(), json("target" to json("id" to (nextPoint?.id?.toString() ?: "base"))))
                } else if (activeId != null && navigation != null) put(activeId.toString(), navigation)
            })
            payload.put("followTripId", if (tracked != null) sharing.tripId.toString() else JSONObject.NULL)
            payload.put("preferScheme", tracked == null && points.isNotEmpty() && points.none { it.latitude != null && it.longitude != null })
            payload.put("location", fix?.json() ?: org.json.JSONObject.NULL)
                .put("locationRequest", request)
            RouteMap(payload.toString(), base.tiles, phones, orderIds, select)
        }
        val missing = points.filter { it.status == "assigned" && (it.latitude == null || it.longitude == null) }
        if (missing.isNotEmpty()) CardBlock {
            Heading("Остановки без координат")
            missing.forEach { point ->
                Setting(Mark.Pin, "Точка ${point.position}", point.address) { select(point.id) }
            }
        }
        RoadSummary(roads, base.label)
        val trip = shown.find { it.trip.id == activeId } ?: shown.singleOrNull()
        if (trip != null) {
            CardBlock {
                val point = trip.points.find { it.id == focus }
                if (point != null && !viewingActive) {
                    if (!point.arrived) NavigateTo(point.address, point.latitude, point.longitude)
                    Setting(Mark.Pin, "Следующая точка", point.address) { select(point.id) }
                }
                val active = trip.trip.status == "active"
                val allStops = payload.getJSONArray("trips").getJSONObject(shown.indexOf(trip)).getJSONArray("stops")
                val navigationStops = if (!active) allStops else {
                    val remaining = trip.points.filter { it.status == "assigned" }.map { it.id.toString() }.toSet()
                    JSONArray().apply {
                        for (i in 0 until allStops.length()) {
                            val waypoint = allStops.getJSONObject(i)
                            if (waypoint.getString("id") in remaining) put(waypoint)
                        }
                    }
                }
                YandexActions(trip.trip.base ?: base, navigationStops, fromCurrent = active,
                    origin = activePreview?.originPoint)
            }
        } else if (shown.size > 1) Muted("Выберите один рейс для маршрута в Яндекс Картах.")
    }
}

@Composable
private fun TrackingPanel(tripId: Int, sharing: TrackingState) {
    val context = LocalContext.current
    var error by rememberSaveable(tripId) { mutableStateOf("") }
    var explain by rememberSaveable(tripId) { mutableStateOf(false) }
    fun start() {
        error = if (runCatching { TripTrackingService.start(context, tripId) }.isSuccess) ""
            else "Не удалось включить передачу. Откройте приложение и повторите."
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        if (positionAllowed(context)) start() else error = "Разрешите приложению доступ к местоположению."
    }
    val enabled = sharing.tripId == tripId
    CardBlock {
        Heading("Геопозиция на рейсе")
        Muted(sharing.note ?: "Оператор и администратор увидят вашу геопозицию до возврата или отключения передачи. Android покажет уведомление.")
        if (error.isNotEmpty()) Feedback(error, true)
        if (enabled) {
            OutlinedButton(onClick = { TripTrackingService.stop(context) }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
                Text("Остановить передачу")
            }
        } else Action("Включить геопозицию на рейсе") { explain = true }
    }
    if (explain) TripLocationDisclosure(
        automatic = false,
        dismiss = { explain = false },
        confirm = {
            explain = false
            if (positionAllowed(context)) start()
            else permission.launch(arrayOf(Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION))
        },
    )
}

@Composable
internal fun YandexActions(base: MapBase, stops: JSONArray, fromCurrent: Boolean = false, origin: JSONObject? = null) {
    val context = LocalContext.current
    val links = yandexRoutes(base, stops, fromCurrent, origin)
    var launchError by remember(links) { mutableStateOf(false) }
    if (links.isEmpty()) Muted("Для Яндекс Карт нужны координаты всех остановок рейса.")
    links.forEach { link ->
        Setting(Mark.Route, link.title) {
            launchError = !openYandex(context, link.url, "ru.yandex.yandexmaps") && !openYandex(context, link.url)
        }
    }
    if (launchError) Feedback("Не удалось открыть Яндекс Карты на устройстве.", true)
}
