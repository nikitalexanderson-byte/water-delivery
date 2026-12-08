package ru.farvater.driver

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

internal data class DeliveryProgress(val delivered: Int, val assigned: Int, val pending: Int, val failed: Int) {
    val total get() = delivered + assigned + pending + failed
}

internal fun Day.deliveryProgress(): DeliveryProgress {
    val counts = stops.filterNot { it.onSite }.groupingBy { it.status }.eachCount()
    return DeliveryProgress(counts["delivered"] ?: 0, counts["assigned"] ?: 0, counts["pending"] ?: 0, counts["failed"] ?: 0)
}

private fun Stop.processed() = status == "delivered" || status == "failed" || status == "cancelled"

internal fun Day.journalOrders(query: String, status: String): Pair<List<Stop>, List<Stop>> {
    val search = query.trim().removePrefix("№").trim()
    return stops.filter { order ->
        (status.isEmpty() || order.status == status) &&
            (search.isEmpty() || listOf(order.name, order.address, order.phone, order.id.toString())
                .any { it.contains(search, ignoreCase = true) })
    }.partition { !it.processed() }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun DriverDayOverview(day: Day) {
    val sales = day.salesSummary
    val progress = day.deliveryProgress()
    val colors = MaterialTheme.colorScheme
    val segments = listOf(
        Triple("Доставлено", progress.delivered, colors.secondary),
        Triple("Назначено", progress.assigned, colors.primary),
        Triple("В очереди", progress.pending, colors.tertiary),
        Triple("Срыв доставки", progress.failed, colors.error),
    )
    CardBlock {
        PairLine("Доставлено по заказам", "${progress.delivered} из ${progress.total}")
        if (progress.total > 0) {
            Row(Modifier.fillMaxWidth().height(8.dp).clip(RoundedCornerShape(8.dp)).semantics {
                contentDescription = segments.joinToString(", ") { (label, count) -> "$label $count" }
            }, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                segments.filter { it.second > 0 }.forEach { (_, count, color) ->
                    Box(Modifier.weight(count.toFloat()).fillMaxHeight().background(color))
                }
            }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                segments.filter { it.second > 0 }.forEach { (label, count, _) -> Muted("$label $count") }
            }
        }
        HorizontalDivider()
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Muted("Всего выдано воды")
                Text("${sales.water} бут.", style = MaterialTheme.typography.headlineSmall, color = colors.tertiary,
                    fontWeight = FontWeight.SemiBold)
                Muted("По заказам · ${sales.deliveries.water} бут.")
                Muted("Продано по пути · ${sales.onSite.water} бут.")
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Muted("Наличные получены")
                Text(money(sales.cash), style = MaterialTheme.typography.headlineSmall, color = colors.tertiary,
                    fontWeight = FontWeight.SemiBold)
                Muted("Выдано по безналу · ${sales.bankWater} бут.")
                if (sales.pumps > 0) Muted("Помпы · ${sales.pumps} шт.")
            }
        }
        val shells = day.stops.filter { it.status == "delivered" }.sumOf { it.shells }
        val collected = day.trips.sumOf { it.collected }
        if (shells > 0 || collected > 0) {
            HorizontalDivider()
            PairLine("Новой тары выдано", "$shells шт.")
            PairLine("Пустой тары принято", "$collected шт.")
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun OrdersView(day: Day?, select: (Int) -> Unit) {
    Heading("Мои заказы", true)
    if (day == null) return
    if (day.shift?.published == false) {
        CardBlock { Muted("Маршрут на завтра публикуется с 18:00 по времени базы.") }
        return
    }
    DriverDayOverview(day)
    var query by rememberSaveable { mutableStateOf("") }
    var status by rememberSaveable { mutableStateOf("") }
    val counts = day.stops.groupingBy { it.status }.eachCount()
    val filters = listOf(
        "" to "Все", "pending" to "В очереди", "assigned" to "Назначены", "delivered" to "Доставлены",
        "failed" to "Срыв доставки", "cancelled" to "Отменены",
    )
    val (pending, processed) = day.journalOrders(query, status)
    CardBlock {
        Heading("Журнал заказов")
        OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth(),
            label = { Text("Имя, адрес или номер") }, singleLine = true)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            filters.filter { (key, _) -> key.isEmpty() || key == status || counts.containsKey(key) }.forEach { (key, label) ->
                val count = if (key.isEmpty()) day.stops.size else counts[key] ?: 0
                FilterChip(selected = key == status, onClick = { status = key }, label = { Text("$label $count") },
                    modifier = Modifier.heightIn(min = 44.dp))
            }
        }
        if (pending.isEmpty() && processed.isEmpty())
            Muted(if (day.stops.isEmpty()) "Заказов за этот день пока нет." else "Заказы не найдены.")
        if (pending.isNotEmpty()) {
            Heading("Необработанные")
            pending.forEach { point -> PointRow(point, false, journal = true) { select(point.id) } }
        }
        if (processed.isNotEmpty()) {
            Heading("Обработанные")
            processed.forEach { point -> PointRow(point, false, journal = true) { select(point.id) } }
        }
    }
}
