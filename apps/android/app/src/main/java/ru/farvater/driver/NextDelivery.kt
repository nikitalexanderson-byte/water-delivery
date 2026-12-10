package ru.farvater.driver

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import org.json.JSONObject

internal data class NextDelivery(
    val orderId: Int = 0, val version: Int = 0, val minutes: Int = 0, val eta: Int = 0,
    val origin: String = "", val estimated: Boolean = false, val reason: String = "",
    val missingAddresses: List<String> = emptyList(),
    val remaining: List<RouteStop> = emptyList(), val originPoint: JSONObject? = null,
    val road: JSONObject? = null, val pinned: Boolean = false,
) {
    companion object {
        fun parse(row: JSONObject) = NextDelivery(
            row.optInt("order_id"), row.optInt("version"), row.optInt("minutes"), row.optInt("eta"),
            row.optString("origin"), row.optBoolean("estimated"),
            if (row.isNull("reason")) "" else row.optString("reason"),
            row.optJSONArray("missing_points")?.let { entries ->
                List(entries.length()) { entries.getJSONObject(it).getString("address") }
            }.orEmpty(),
            row.optJSONArray("remaining")?.let { entries ->
                List(entries.length()) {
                    val stop = entries.getJSONObject(it)
                    RouteStop(stop.getInt("order_id"), stop.getInt("position"), stop.optInt("eta"),
                        stop.optDouble("lat").takeIf { it in -90.0..90.0 },
                        stop.optDouble("lon").takeIf { it in -180.0..180.0 })
                }
            }.orEmpty(),
            row.optJSONObject("origin_point"), row.optJSONObject("road"), row.optBoolean("pinned"),
        )
    }
}

internal data class RouteStop(val orderId: Int, val position: Int, val eta: Int, val lat: Double?, val lon: Double?)

@Composable
internal fun NextDeliveryCard(
    stops: List<Stop>, active: Boolean, result: NextDelivery?, locked: Boolean,
    refresh: () -> Unit, choose: () -> Unit, apply: (Stop) -> Unit, select: (Int) -> Unit,
) {
    val stop = stops.firstOrNull { it.id == result?.orderId && it.version == result.version }
    CardBlock {
        Heading(if (result?.pinned == true) "Выбранная первая точка" else if (active) "Ближайшая доступная доставка" else "Первая точка маршрута")
        if (result == null) Muted("Считаем время в пути…")
        else if (stop != null) {
            Text(stop.address)
            val from = when (result.origin) {
                "live" -> "от вашего местоположения"
                "last_stop" -> "от последней точки"
                else -> "от базы"
            }
            val estimate = if (result.estimated) "Оценка" else "По дорогам"
            Muted("$estimate $from · ${result.minutes} мин в пути · доставка с ${clock(result.eta)}")
            if (result.reason.isNotBlank()) Muted(result.reason)
            if (active && stop.id == stops.firstOrNull()?.id)
                NavigateTo(stop.address, stop.latitude, stop.longitude, "Поехать сюда")
            Action("Перестроить маршрут с этой точки", !locked, Mark.Route) { apply(stop) }
            TextButton(onClick = { select(stop.id) }) { Text("Открыть заказ №${stop.id}") }
        } else Muted(result.reason.ifBlank { "Обновите рейс, чтобы проверить оставшиеся точки." })
        result?.missingAddresses?.takeIf { it.isNotEmpty() }?.let { addresses ->
            val shown = addresses.take(3).joinToString(", ")
            val extra = if (addresses.size > 3) " и ещё ${addresses.size - 3}" else ""
            Muted("Уточните координаты для точек: $shown$extra.")
        }
        TextButton(onClick = choose, enabled = !locked && stops.none { it.arrived }) { Text("Выбрать первую точку") }
        TextButton(onClick = refresh, enabled = result != null) { Text("Обновить подсказку") }
    }
}

@Composable
internal fun FirstStopDialog(stops: List<Stop>, enabled: Boolean, error: String, close: () -> Unit, save: (Stop) -> Unit) {
    var selectedId by rememberSaveable { mutableIntStateOf(stops.firstOrNull()?.id ?: 0) }
    val selected = stops.firstOrNull { it.id == selectedId }
    FormPage("Первая точка маршрута", "Перестроить маршрут", close,
        confirm = { selected?.let(save) }, enabled = enabled && selected != null, error = error) {
        CardBlock {
            Muted("Выберите, куда едете сначала. WaySlate подберёт порядок остальных адресов с учётом окон доставки.")
            stops.forEach { stop ->
                Row(Modifier.fillMaxWidth().heightIn(min = 56.dp)
                    .selectable(stop.id == selectedId, role = Role.RadioButton, onClick = { selectedId = stop.id }),
                    verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(stop.id == selectedId, onClick = null)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.padding(vertical = 8.dp)) {
                        Text(stop.address)
                        Muted("№${stop.id} · окно ${clock(stop.start)}–${clock(stop.end)}")
                    }
                }
            }
        }
    }
}
