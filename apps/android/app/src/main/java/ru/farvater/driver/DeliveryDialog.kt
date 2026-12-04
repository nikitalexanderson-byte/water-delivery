package ru.farvater.driver

import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import org.json.JSONArray
import org.json.JSONObject

@Composable
internal fun DeliveryDialog(
    stop: Stop,
    close: () -> Unit,
    enabled: Boolean,
    serverError: String,
    submit: (JSONObject) -> Unit,
) {
    var counts by rememberSaveable(stop.id, stop.version) {
        mutableStateOf(ArrayList(stop.items.map { it.water.toString() }))
    }
    var newShells by rememberSaveable(stop.id, stop.version) { mutableStateOf(stop.shells.toString()) }
    var empty by rememberSaveable { mutableStateOf("") }
    var paid by rememberSaveable(stop.id, stop.version) { mutableStateOf<String?>(null) }
    var error by rememberSaveable { mutableStateOf("") }
    val actual = counts.map { readCount(it)?.takeIf { count -> count <= 10_000 } }
    val water = actual.sumOf { it ?: 0 }
    val shells = readCount(newShells)
    val collected = readCount(empty)?.takeIf { it <= 10_000 }
    val valid = stop.items.isNotEmpty() && actual.none { it == null } && water in 1..10_000 &&
        shells != null && shells <= water
    val total = stop.items.zip(actual).sumOf { (item, count) -> item.price * (count ?: 0) } +
        stop.shellPrice * (shells ?: 0)
    FormPage("Подтверждение доставки", "Подтвердить доставку", close, confirm = {
        error = when {
            stop.items.isEmpty() -> "Обновите маршрут, чтобы загрузить состав заказа"
            actual.any { it == null } || water > 10_000 -> "Введите фактическое количество по каждому бренду"
            water == 0 -> "Если клиент ничего не принял, выберите «Проблема с доставкой»"
            shells == null || shells > water -> "Укажите количество выданной новой тары в пределах выданных бутылей"
            collected == null -> "Введите количество пустых бутылей, включая 0"
            paid == null -> "Отметьте, получена ли оплата"
            else -> {
                val items = JSONArray(stop.items.zip(actual).map { (item, count) ->
                    json("product_id" to item.productId, "water" to requireNotNull(count))
                })
                submit(json("version" to stop.version, "items" to items, "new_shells" to shells,
                    "empty" to collected, "paid" to (paid == "paid")))
                ""
            }
        }
    }, enabled = enabled, error = error.ifBlank { serverError }) {
        CardBlock {
            Heading(stop.name)
            Muted(stop.address)
            stop.items.forEachIndexed { index, item ->
                Input("Выдано · ${item.name}", counts[index],
                    { value -> counts = ArrayList(counts).apply { set(index, value) } },
                    hint = "По заказу · ${item.water} бут.", suffix = "бут.")
            }
            Input("Выдано новой тары", newShells, { newShells = it }, suffix = "шт.")
            Input("Принято пустой тары", empty, { empty = it }, suffix = "шт.")
        }
        CardBlock {
            Heading("Оплата")
            PairLine(if (stop.bank) "Безналичные" else "Наличные", if (valid) money(total) else "Уточните количество")
            Choices(listOf("paid" to "Оплата подтверждена", "unpaid" to "Пока не оплачено"), paid) { paid = it }
        }
    }
}
