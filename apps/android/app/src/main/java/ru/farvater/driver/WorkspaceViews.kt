package ru.farvater.driver

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun ShiftView(
    model: DriverModel,
    day: Day?,
    task: ShiftFocus?,
    locked: Boolean,
    run: (ShiftFocus) -> Unit,
    recommendation: @Composable () -> Unit,
) {
    Heading("Моя смена", true)
    if (day == null || task == null) {
        if (!model.busy)
            CardBlock {
                Heading("Смена не загружена")
                Muted("Обновите данные, когда появится связь.")
            }
        return
    }
    val shift = day.shift
    val trip = day.trips.firstOrNull { it.status != "returned" }
    val point = day.stops.firstOrNull { task.kind == "point" && it.id == task.id }
    val context =
        when (task.kind) {
            "point" -> "Рейс ${trip?.number}  /  Следующая по плану"
            "start" -> "Рейс ${trip?.number}  /  Погрузка"
            "return" -> "Рейс ${trip?.number}  /  Возвращение"
            else -> "Смена  /  ${displayDay(model.date)}"
        }
    val title =
        when (task.kind) {
            "point" -> point?.address.orEmpty()
            "confirm" -> "Подтвердите выход"
            "start" -> "Пора на загрузку"
            "return" -> "Возврат на базу"
            "settle" -> "Сдайте смену"
            "report" -> if (day.report?.matched == false) "Есть расхождения" else "Смена сдана"
            "preview" -> "Маршрут готов"
            "unpublished" -> "Выход подтверждён"
            "absent" -> "Смена не назначена"
            else -> "Ожидаем маршрут"
        }
    val detail =
        when (task.kind) {
            "point" ->
                point?.let { "Окно доставки ${clock(it.start)}–${clock(it.end)}" }.orEmpty()
            "confirm" ->
                shift?.let { "${clock(it.start)}–${clock(it.end)} · ${it.vehicle}" }.orEmpty()
            "start" ->
                "${trip?.plannedWater} бут. по плану · ${model.base.ifBlank { "Производственная база" }}"
            "return" ->
                model.base.ifBlank {
                    "Все точки рейса обработаны. Отметьте время прибытия на производство."
                }
            "settle" -> "Все рейсы завершены. Пересчитайте тару и сверяйте суммы по видам оплаты."
            "report" -> day.report?.let { "Вознаграждение · ${money(it.earnings)}" }.orEmpty()
            "preview" -> "Первые точки уже доступны. Выезд можно отметить в день смены."
            "unpublished" -> "Маршрут на завтра откроется с 18:00 по времени базы."
            "absent" -> "Проверьте другую дату или уточните график у оператора."
            else -> "После распределения заказов здесь появится первый рейс."
        }
    val cta =
        when (task.kind) {
            "point" -> "Открыть точку"
            "confirm" -> "Подтвердить выход"
            "start" -> "Проверить загрузку"
            "return" -> "Отметить возврат"
            "settle" -> "Сдать тару и деньги"
            "report" -> "Открыть отчёт"
            "preview" -> "Посмотреть маршрут"
            else -> null
        }
    recommendation()
    Surface(shape = RoundedCornerShape(20.dp), color = Ink, contentColor = Color.White) {
        Column(
            Modifier.fillMaxWidth().padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(9.dp),
            ) {
                Symbol(if (point != null) Mark.Pin else Mark.Shift, color = Mint, size = 19)
                Text(context, color = Mint, style = MaterialTheme.typography.labelLarge)
            }
            Text(
                title,
                modifier = Modifier.semantics { heading() },
                fontSize = 26.sp,
                lineHeight = 31.sp,
                fontWeight = FontWeight.SemiBold,
            )
            if (detail.isNotBlank())
                Text(
                    withMetrics(detail, Color(0xFFD7B8F5)),
                    color = Color(0xFFD5E7E8),
                    style = MaterialTheme.typography.bodyMedium,
                )
            if (point != null)
                Text(
                    withMetrics(
                        "К выдаче · ${point.water} бут.  /  ${money(point.total)}",
                        Color(0xFFD7B8F5),
                    ),
                    fontWeight = FontWeight.Medium,
                )
            if (cta != null) {
                val viewing = task.kind in setOf("point", "report", "preview")
                Button(
                    onClick = { run(task) },
                    enabled = viewing || !locked,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp),
                    shape = RoundedCornerShape(13.dp),
                    colors =
                        ButtonDefaults.buttonColors(
                            containerColor = Color(0xFF2762C2),
                            contentColor = Color.White,
                        ),
                ) {
                    Text(cta, Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
                    Symbol(Mark.Arrow)
                }
            }
        }
    }
    if (model.date == model.today && shift?.status != "closed" && day.trips.size < 2 &&
        day.trips.all { it.status == "returned" }) {
        Action("Начать рейс без заказов", !locked, Mark.Van) { run(ShiftFocus("start-unassigned")) }
    }
    if (day.trips.isNotEmpty()) DriverDayOverview(day)
    if (point != null && !point.arrived) CardBlock { NavigateTo(point.address, point.latitude, point.longitude) }
    if (task.kind == "return" && trip != null) {
        val depot = trip.base ?: model.mapBase
        if (depot.lat != null && depot.lon != null) CardBlock { NavigateTo(depot.label, depot.lat, depot.lon) }
    }
    if (shift != null) {
        if (shift.mallSales.isNotEmpty()) CardBlock {
            Heading("ТЦ Тёплый Стан · вода по этажам")
            shift.mallSales.forEach { sale ->
                PairLine("Этаж ${sale.floor}", "${sale.water} бут. · ${money(sale.amount)}")
            }
        }
        when (trip?.loadReviewStatus) {
            "pending" -> CardBlock { Muted("Изменение загрузки ждёт согласования оператора.") }
            "approved" -> CardBlock { Muted("Оператор согласовал загрузку ${trip.reviewedWater} бут.") }
            "declined" -> CardBlock { Muted("Оператор отклонил изменение загрузки. Сверьте план рейса.") }
        }
        if (trip?.status == "active")
            NewSaleAction(day, trip, locked) { run(ShiftFocus("new_sale", trip.id)) }
        if (model.date == model.today && shift.status == "active") {
            day.trips.filter { it.status == "active" || it.status == "returned" }.forEach { pumpTrip ->
                CardBlock {
                    OutlinedButton(onClick = { run(ShiftFocus("pump-sale", pumpTrip.id)) }, enabled = !locked,
                        modifier = Modifier.fillMaxWidth()) { Text("Продажа помпы · рейс ${pumpTrip.number}") }
                }
            }
        }
        day.trips.flatMap { it.pumpSales }.takeIf { it.isNotEmpty() }?.let { sales -> CardBlock {
            Heading("Продажи помп")
            sales.forEach { sale ->
                PairLine(sale.address, "${sale.quantity} шт. · ${money(sale.amount)}")
                Muted(if (sale.paid) "Оплата подтверждена" else "Пока не оплачено")
            }
        } }
        CardBlock {
            Heading("Экипаж")
            PairLine("Автомобиль", shift.vehicle)
            PairLine("Рабочее время", "${clock(shift.start)}–${clock(shift.end)}")
            PairLine("Экипаж", if (shift.loader) "С грузчиком" else "Без грузчика")
            if (shift.status == "confirmed" && day.canEditCrew())
                Setting(Mark.Person, "Изменить состав экипажа", enabled = !locked) {
                    run(ShiftFocus("crew", shift.id))
                }
        }
    }
}

@Composable
internal fun TripList(trip: Trip, day: Day, task: ShiftFocus?, select: (Int) -> Unit) {
    CardBlock {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Symbol(Mark.Van, color = MaterialTheme.colorScheme.secondary)
            Heading("Рейс ${trip.number}")
        }
        Muted(
            when (trip.status) {
                "active" -> "В пути · выезд ${trip.startedAt?.let(::clock) ?: "—"}"
                "returned" -> "Завершён · возврат на производство"
                else -> "К выезду · ${trip.plannedWater} бут. по плану"
            }
        )
        val done = day.processedTripStops(trip.id)
        val todo = day.stops.filter { !it.onSite && it.tripId == trip.id && it.status == "assigned" }
        var showDone by rememberSaveable(trip.id) { mutableStateOf(todo.isEmpty()) }
        var limit by rememberSaveable(trip.id) { mutableIntStateOf(8) }
        todo.take(limit).forEach { p ->
            PointRow(p, task?.kind == "point" && task.id == p.id) { select(p.id) }
        }
        if (todo.size > limit)
            TextButton(onClick = { limit += 8 }) { Text("Ещё точки · ${todo.size-limit}") }
        if (done.isNotEmpty()) {
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            TextButton(onClick = { showDone = !showDone }) {
                Text(if (showDone) "Скрыть обработанные" else "Обработанные · ${done.size}")
            }
            if (showDone) done.forEach { p -> PointRow(p, false) { select(p.id) } }
        }
    }
}

@Composable
internal fun PointRow(point: Stop, next: Boolean, journal: Boolean = false, select: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Surface(
        onClick = select,
        shape = RoundedCornerShape(12.dp),
        color = if (next) colors.secondaryContainer else colors.surfaceVariant,
    ) {
        Row(
            Modifier.fillMaxWidth().padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(11.dp),
        ) {
            Surface(
                shape = CircleShape,
                color = if (next) colors.secondary else colors.surface,
                contentColor = if (next) colors.onSecondary else colors.onSurface,
            ) {
                Box(Modifier.size(31.dp), contentAlignment = Alignment.Center) {
                    Text(
                        if (point.onSite) "₽" else point.position.toString(),
                        fontWeight = FontWeight.Bold,
                        style = MaterialTheme.typography.labelLarge,
                    )
                }
            }
            Column(Modifier.weight(1f)) {
                Text(
                    if (point.onSite) "Продажа на месте · №${point.id}"
                    else if (journal) "Заказ №${point.id} · ${stopStatus(point)}"
                    else if (point.arrived && point.status == "assigned") "Прибытие отмечено"
                    else if (next) "Следующая по плану"
                    else if (point.status == "assigned") "Запланирована" else stopStatus(point),
                    style = MaterialTheme.typography.labelLarge,
                    color = if (next) colors.onSecondaryContainer else colors.onSurfaceVariant,
                )
                Text(point.address, fontWeight = FontWeight.SemiBold)
                if (!point.onSite && point.status == "assigned") {
                    val window = "${clock(point.start)}–${clock(point.end)}"
                    Text(if (point.originalDelivery == null) "Окно доставки $window" else "Досрочно $window",
                        fontWeight = FontWeight.Medium)
                    point.originalDelivery?.let { Text(it.label, style = MaterialTheme.typography.bodyMedium) }
                }
                Text(
                    if (point.onSite) "${point.name} · ${point.water} бут. · ${money(point.total)}"
                    else "${point.name} · ${point.water} бут.",
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
            Symbol(Mark.Chevron, size = 15)
        }
    }
}

@Composable
internal fun PointView(
    stop: Stop,
    day: Day,
    next: ShiftFocus?,
    activeStopTrip: Trip?,
    today: Boolean,
    locked: Boolean,
    open: (String, Int) -> Unit,
    sellRemainder: (Int, Int) -> Unit,
    arrived: () -> Unit,
) {
    val trip = day.trips.firstOrNull { it.id == stop.tripId } ?: return
    val current = next?.kind == "point" && next.id == stop.id
    val context = LocalContext.current
    var error by rememberSaveable(stop.id) { mutableStateOf("") }
    if (current)
        Text(
            "СЛЕДУЮЩАЯ ТОЧКА",
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.secondary,
        )
    if (stop.onSite) Muted("Продажа на месте · №${stop.id}")
    Heading(stop.address, true)
    if (!stop.onSite) {
        val window = "${clock(stop.start)}–${clock(stop.end)}"
        val label = when {
            stop.originalDelivery == null -> "Окно доставки"
            stop.status == "delivered" -> "Доставлено досрочно · окно"
            else -> "Окно досрочной доставки"
        }
        Text("$label $window", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
        stop.originalDelivery?.let { original ->
            Text(original.label, style = MaterialTheme.typography.bodyLarge)
            if (today && original.window != null && stop.status == "assigned" && trip.status in listOf("planned", "active"))
                TextButton(onClick = { open("keep-original-delivery", stop.id) }, enabled = !locked) {
                    Text("Оставить на ${displayDay(original.date)}")
                }
        }
    }
    if (stop.name.isNotBlank()) Muted(stop.name)
    if (activeStopTrip != null && stop.status == "delivered" && stop.shortBrands.isNotEmpty()) {
        val options = day.sales(trip)
        CardBlock {
            Heading("Свободный остаток после выдачи")
            if (options.isEmpty()) Muted("Свободной воды на борту нет.")
            else {
                var selected by rememberSaveable(stop.id) { mutableIntStateOf(0) }
                val brand = options.find { it.product.id == selected }
                    ?: options.find { it.product.id in stop.shortBrands } ?: options.first()
                Choices(options.map { it.product.id.toString() to "${it.product.name} · ${it.free} бут." },
                    brand.product.id.toString()) { selected = it.toInt() }
                Action("Продать остаток", !locked, Mark.Plus) { sellRemainder(trip.id, brand.product.id) }
            }
        }
    }
    trip.saleGroups.firstOrNull { stop.id in it.relatedIds }?.let { sale -> CardBlock {
        PairLine(if (stop.id in sale.deliveryIds) "С учётом допродажи" else "Уже выдано этому клиенту",
            "${sale.water} бут. · ${money(sale.amount)}")
    } }
    CardBlock {
        if (stop.status == "assigned") {
            if (stop.arrived) PairLine("Прибытие", "Отмечено")
            else PairLine("Расчётное прибытие", clock(stop.eta))
            NavigateTo(stop.address, stop.latitude, stop.longitude)
            listOf("Основной телефон" to stop.phone, "Дополнительный телефон" to stop.altPhone)
                .filter { it.second.isNotBlank() }
                .forEach { (label, number) ->
                    Button(onClick = {
                        error = if (openDialApp(context, number)) "" else "Наберите $number в приложении телефона."
                    }, modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF2762C2), contentColor = Color.White)) {
                        Symbol(Mark.Phone, size = 18)
                        Spacer(Modifier.width(8.dp))
                        Column(Modifier.weight(1f)) {
                            Text(label, style = MaterialTheme.typography.labelMedium)
                            Text(number, style = MaterialTheme.typography.titleMedium)
                        }
                    }
                }
            if (stop.phone.isNotBlank() || stop.altPhone.isNotBlank()) DialAppSetting()
        } else
            Text(
                if (stop.status == "failed") "Доставка не состоялась · ${stop.failureReason}"
                else stopStatus(stop)
            )
        val instructions =
            listOfNotNull(
                "Подъезд ${stop.entrance}".takeIf { stop.entrance.isNotBlank() },
                "Этаж ${stop.floor}".takeIf { stop.floor > 0 },
                "без лифта".takeIf { stop.floor > 1 && !stop.lift },
                "Квартира / офис ${stop.unit}".takeIf { stop.unit.isNotBlank() },
                "Домофон ${stop.intercom}".takeIf { stop.intercom.isNotBlank() },
                "КПП".takeIf { stop.checkpoint },
                "Платный въезд".takeIf { stop.paidEntry },
                "Высота въезда до ${stop.heightLimitMm / 1000.0} м".takeIf { stop.heightLimitMm > 0 },
                "Парковка · ${stop.parkingMinutes} мин".takeIf { stop.parkingMinutes > 0 },
                "Есть тележка".takeIf { stop.hasCart },
                stop.accessInstructions.takeIf { it.isNotBlank() },
            )
        if (instructions.isNotEmpty()) Muted(instructions.joinToString(" · "))
    }
    if (stop.note.isNotBlank()) CardBlock {
        Heading("Комментарий к доставке")
        Text(stop.note)
    }
    if (error.isNotBlank()) Feedback(error, true)
    CardBlock {
        Heading(if (stop.status == "delivered") "Выдано" else "К выдаче")
        if (stop.deliveryPlan.isNotEmpty())
            PairLine("По заказу", stop.deliveryPlan.joinToString { "${it.name} · ${it.water} бут." })
        stop.items.forEach { PairLine(it.name, "${it.water} бут. × ${money(it.price)}") }
        if (stop.items.isEmpty()) PairLine("Вода", "${stop.water} бут.")
        if (stop.shells > 0) PairLine("Новая тара", "${stop.shells} шт.")
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        PairLine(if (stop.bank) "Безналичные" else "Наличные", money(stop.total))
    }
    if (activeStopTrip != null && stop.status == "assigned") {
        if (!stop.arrived) OutlinedButton(
            onClick = arrived, enabled = !locked,
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
        ) { Text("Прибыл") }
        OutlinedButton(
            onClick = { open("fail", stop.id) },
            enabled = !locked,
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
        ) {
            Text("Проблема с доставкой")
        }
    }
    val extras =
        day.stops.filter { it.onSite && it.tripId == trip.id && it.sourceOrderId == stop.id }
    if (extras.isNotEmpty())
        CardBlock {
            Heading("Допродажи")
            extras.forEach { sale ->
                PairLine(sale.items.joinToString { "${it.name} × ${it.water}" }, money(sale.total))
                Muted(if (sale.paid) "Оплата подтверждена" else "Без оплаты")
            }
        }
    if (
        activeStopTrip != null &&
            stop.status in setOf("assigned", "delivered") &&
            day.canRecordSale(activeStopTrip)
    )
        TextButton(
            onClick = { open("sale", stop.id) },
            enabled = !locked,
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
        ) {
            Symbol(Mark.Plus)
            Spacer(Modifier.width(6.dp))
            Text("Продажа этому клиенту")
        }
}

@Composable
internal fun NewSaleAction(day: Day, trip: Trip, locked: Boolean, click: () -> Unit) {
    val available = day.canRecordSale(trip)
    OutlinedButton(onClick = click, enabled = !locked && available,
        modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp)) {
        Symbol(Mark.Plus)
        Spacer(Modifier.width(8.dp))
        Text("Продажа на месте")
    }
    if (!available) Muted("Вся вода зарезервирована для точек маршрута.")
}

@Composable
internal fun InventoryView(day: Day?, today: Boolean, locked: Boolean, newSale: (Int) -> Unit) {
    Heading("Остатки и деньги", true)
    if (day == null || day.trips.isEmpty()) {
        CardBlock {
            Symbol(Mark.Stock, color = MaterialTheme.colorScheme.secondary)
            Heading("Загрузки пока нет")
            Muted("После назначения рейса здесь появится план воды по брендам.")
        }
        return
    }
    day.report?.let {
        SettlementView(it)
        return
    }
    day.trips.forEach { trip ->
        val planned = trip.status == "planned"
        CardBlock {
            Heading("Рейс ${trip.number}")
            Muted(
                when (trip.status) {
                    "planned" -> "План загрузки"
                    "active" -> "На борту"
                    else -> "К сдаче на базе"
                }
            )
            val rows = trip.stock.filter { it.planned > 0 || it.left > 0 }
            rows.forEach { PairLine(it.name, "${if(planned)it.planned else it.left} бут.") }
            if (!planned) PairLine("Собрано пустой тары", "${trip.collected} шт.")
            if (today && trip.status == "active") NewSaleAction(day, trip, locked) { newSale(trip.id) }
            if (trip.saleGroups.isNotEmpty()) {
                HorizontalDivider()
                Text("Продажи на месте", fontWeight = FontWeight.SemiBold)
                trip.saleGroups.forEach { sale ->
                    val location = sale.floor?.let { "этаж $it" } ?: sale.address
                    PairLine("${sale.name} · $location", "${sale.water} бут. · ${money(sale.amount)}")
                }
            }
        }
    }
    ShiftSalesSummary(day.salesSummary)
}

@Composable
private fun ShiftSalesSummary(sales: DaySales) {
    CardBlock {
        Heading("Итоги за смену")
        PairLine("Доставок по заказам", "${sales.deliveries.count} · ${sales.deliveries.water} бут.")
        PairLine("Продаж по пути", "${sales.onSite.count} · ${sales.onSite.water} бут.")
        PairLine("Всего выдано воды", "${sales.water} бут.")
        PairLine("Помпы", "${sales.pumps} шт.")
        HorizontalDivider()
        PairLine("Наличные получены", money(sales.cash))
        PairLine("Выдано по безналу", "${sales.bankWater} бут.")
    }
}

@Composable
private fun SettlementView(report: Report) {
    Surface(shape = RoundedCornerShape(14.dp),
        color = if (report.matched) Color(0xFF17673C) else Color(0xFF9F302E),
        contentColor = Color.White) {
        Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }
            .padding(16.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Symbol(if (report.matched) Mark.Check else Mark.Info)
            Text(if (report.matched) "Отчёт совпал" else "Отчёт не совпал",
                style = MaterialTheme.typography.titleMedium)
        }
    }
    CardBlock {
        Heading("Вода и тара")
        report.stock.forEach {
            Reconciled(
                it.name,
                "${it.expected} бут.",
                "${it.actual} бут.",
                if (it.difference != 0) "${signed(it.difference.toLong())} бут." else "",
            )
        }
        if (report.stock.isEmpty())
            Reconciled(
                "Полные бутыли",
                "${report.expected.water} шт.",
                "${report.actual.water} шт.",
                signed(report.difference.water.toLong())
                    .takeIf { report.difference.water != 0 }
                    .orEmpty(),
            )
        Reconciled(
            "Пустая тара",
            "${report.expected.empty} шт.",
            "${report.actual.empty} шт.",
            signed(report.difference.empty.toLong())
                .takeIf { report.difference.empty != 0 }
                .orEmpty(),
        )
    }
    CardBlock {
        Heading("Деньги")
        Reconciled(
            "Наличные",
            money(report.expected.cash),
            money(report.actual.cash),
            signedMoney(report.difference.cash),
        )
        Reconciled(
            "Безналичные",
            money(report.expected.bank),
            money(report.actual.bank),
            signedMoney(report.difference.bank),
        )
        PairLine("Вознаграждение", money(report.earnings))
        PairLine("Без оплаты", money(report.unpaid))
    }
}

private fun signed(n: Long) = if (n > 0) "+$n" else n.toString()

private fun signedMoney(n: Long) = if (n == 0L) "" else (if (n > 0) "+" else "") + money(n)

@Composable
private fun Reconciled(name: String, expected: String, actual: String, diff: String) {
    Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}) {
        Text(name, fontWeight = FontWeight.Medium)
        Muted("По учёту $expected  ·  сдано $actual")
        if (diff.isNotEmpty()) Text("Расхождение $diff", color = MaterialTheme.colorScheme.error)
    }
}

@Composable
internal fun AccountView(model: DriverModel, password: () -> Unit) {
    Heading("Профиль", true)
    val modes = mapOf("system" to "Системная", "light" to "Светлая", "dark" to "Тёмная")
    CardBlock {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Surface(shape = CircleShape, color = Ink) {
                Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) {
                    Text(
                        model.name
                            .trim()
                            .split(Regex("\\s+"))
                            .take(2)
                            .joinToString("") { it.take(1) }
                            .uppercase(),
                        color = Mint,
                        fontWeight = FontWeight.Bold,
                    )
                }
            }
            Column {
                Heading(model.name)
                Muted("Экспедитор")
            }
        }
        Setting(
            Mark.Lock,
            "Сменить пароль",
            enabled = !model.busy && model.pending == null,
            click = password,
        )
        DriverHelpSetting()
    }
    CardBlock {
        var themes by remember { mutableStateOf(false) }
        Box {
            Setting(Mark.Eye, "Тема приложения", modes[model.theme].orEmpty()) { themes = true }
            DropdownMenu(expanded = themes, onDismissRequest = { themes = false }) {
                modes.forEach { (id, label) ->
                    DropdownMenuItem(
                        text = { Text(label) },
                        onClick = {
                            themes = false
                            model.chooseTheme(id)
                        },
                    )
                }
            }
        }
    }
    CardBlock {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp)
                .toggleable(value = model.soundsEnabled, role = Role.Switch, onValueChange = model::chooseSounds),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Звуки подтверждения", Modifier.weight(1f))
            Switch(checked = model.soundsEnabled, onCheckedChange = null)
        }
        TextButton(onClick = model::previewSound, enabled = model.soundsEnabled) { Text("Прослушать сигнал") }
        Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp)
                .toggleable(value = model.orderPopups, role = Role.Switch, onValueChange = model::chooseOrderPopups),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Всплывающие уведомления о заказах", Modifier.weight(1f))
            Switch(checked = model.orderPopups, onCheckedChange = null)
        }
    }
    BackgroundLocationSetting(model.trackingAccount, model.activeTrackingTrip)
    CardBlock {
        Heading("Связь")
        PairLine("Данные смены", if (model.offline) "Последняя копия" else "С сервера")
        Setting(Mark.Refresh, "Обновить данные", enabled = !model.busy) { model.refresh() }
        DialAppSetting()
        ReminderPermission(model)
        UpdateSettings()
    }
    CardBlock { PrivacyLinks() }
    OutlinedButton(
        onClick = { model.logout() },
        enabled = !model.busy,
        modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp),
    ) {
        Text("Выйти из кабинета")
    }
}
