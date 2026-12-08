package ru.farvater.driver

import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import org.json.JSONObject

internal data class NextDelivery(
    val orderId: Int = 0, val version: Int = 0, val minutes: Int = 0, val eta: Int = 0,
    val origin: String = "", val estimated: Boolean = false, val reason: String = "",
) {
    companion object {
        fun parse(row: JSONObject) = NextDelivery(
            row.optInt("order_id"), row.optInt("version"), row.optInt("minutes"), row.optInt("eta"),
            row.optString("origin"), row.optBoolean("estimated"),
            if (row.isNull("reason")) "" else row.optString("reason"),
        )
    }
}

@Composable
internal fun NextDeliveryCard(day: Day, tripId: Int, result: NextDelivery?, refresh: () -> Unit, select: (Int) -> Unit) {
    val stop = result?.let { delivery -> day.stops.firstOrNull {
        it.id == delivery.orderId && it.version == delivery.version && it.tripId == tripId && it.status == "assigned"
    } }
    CardBlock {
        Heading("Ближайшая доступная доставка")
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
            NavigateTo(stop.address, stop.latitude, stop.longitude, "Поехать сюда")
            TextButton(onClick = { select(stop.id) }) { Text("Открыть заказ №${stop.id}") }
        } else Muted(result.reason.ifBlank { "Обновите рейс, чтобы проверить оставшиеся точки." })
        TextButton(onClick = refresh, enabled = result != null) { Text("Обновить подсказку") }
    }
}
