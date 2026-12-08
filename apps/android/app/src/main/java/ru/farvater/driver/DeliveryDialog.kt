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
    var shellSale by rememberSaveable(stop.id, stop.version) {
        mutableStateOf(if (stop.shells > 0) "" else "no")
    }
    var newShells by rememberSaveable(stop.id, stop.version) {
        mutableStateOf(stop.shells.takeIf { it > 0 }?.toString().orEmpty())
    }
    var empty by rememberSaveable { mutableStateOf("") }
    var paid by rememberSaveable(stop.id, stop.version) { mutableStateOf<String?>(null) }
    var error by rememberSaveable { mutableStateOf("") }
    val actual = counts.map { readCount(it)?.takeIf { count -> count <= 10_000 } }
    val water = actual.sumOf { it ?: 0 }
    val shells = when (shellSale) {
        "no" -> 0
        "yes" -> readCount(newShells)?.takeIf { it > 0 }
        else -> null
    }
    val collected = readCount(empty)?.takeIf { it <= 10_000 }
    val valid = stop.items.isNotEmpty() && actual.none { it == null } && water in 1..10_000 &&
        shells != null && shells <= water
    val waterAmount = stop.items.zip(actual).sumOf { (item, count) -> item.price * (count ?: 0) }
    val shellAmount = shells?.let { stop.shellPrice * it }
    val total = waterAmount + (shellAmount ?: 0)
    FormPage("Подтверждение доставки", "Подтвердить доставку", close, confirm = {
        error = when {
            stop.items.isEmpty() -> "Обновите маршрут, чтобы загрузить состав заказа"
            actual.any { it == null } || water > 10_000 -> "Введите фактическое количество по каждому бренду"
            water == 0 -> "Если клиент ничего не принял, выберите «Проблема с доставкой»"
            shellSale.isEmpty() -> "Отметьте, продавали ли новую тару"
            shells == null || shells > water -> "Укажите количество проданной тары от 1 до $water"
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
                    hint = "По заказу · ${item.water} бут. по ${money(item.price)}", suffix = "бут.")
            }
            if (stop.shells > 0) Muted("По заказу новая тара · ${stop.shells} шт.")
            Choices(listOf("no" to "Новую тару не продавали", "yes" to "Продали новую тару"), shellSale) { shellSale = it }
            if (shellSale == "yes") Input("Продано новой тары", newShells, { newShells = it }, suffix = "шт.")
            Input("Принято пустой тары", empty, { empty = it }, suffix = "шт.")
        }
        CardBlock {
            Heading("Оплата")
            PairLine("Выдано воды", if (actual.all { it != null }) "$water бут. · ${money(waterAmount)}" else "—")
            PairLine("Принято пустой тары", collected?.let { "$it шт." } ?: "—")
            PairLine("Стоимость новой тары", shellAmount?.let { money(it) } ?: "—")
            PairLine("Итого к оплате · " + if (stop.bank) "безналичные" else "наличные", if (valid) money(total) else "—")
            Muted("Если с клиентом согласовали другую цену, попросите оператора изменить заказ перед подтверждением.")
            Choices(listOf("paid" to "Оплата подтверждена", "unpaid" to "Пока не оплачено"), paid) { paid = it }
        }
    }
}
