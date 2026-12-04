package ru.farvater.driver

import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.text.input.KeyboardType
import org.json.JSONObject

@Composable
internal fun PumpSaleDialog(pumpPrice: Long?, close: () -> Unit, enabled: Boolean, serverError: String, submit: (JSONObject) -> Unit) {
    var address by rememberSaveable { mutableStateOf("") }
    var quantity by rememberSaveable { mutableStateOf("1") }
    var price by rememberSaveable { mutableStateOf(pumpPrice?.let(::saleRubles).orEmpty()) }
    var method by rememberSaveable { mutableStateOf("cash") }
    var company by rememberSaveable { mutableStateOf("") }
    var payment by rememberSaveable { mutableStateOf<String?>(null) }
    var error by rememberSaveable { mutableStateOf("") }
    val units = readCount(quantity)?.takeIf { it in 1..10_000 }
    val unitPrice = readSalePrice(price)?.takeIf { it > 0 }

    FormPage("Продажа помпы", "Записать продажу", close, confirm = {
        error = when {
            address.trim().length !in 1..300 -> "Укажите адрес продажи"
            units == null -> "Введите количество помп"
            unitPrice == null -> "Введите цену за помпу"
            method == "bank" && company.trim().length !in 1..200 -> "Укажите название компании для безнала"
            payment == null -> "Отметьте, получена ли оплата"
            else -> {
                submit(json("address" to address.trim(), "quantity" to units, "unit_price" to unitPrice,
                    "payment_method" to method, "company" to if (method == "bank") company.trim() else "",
                    "paid" to (payment == "paid")))
                ""
            }
        }
    }, enabled = enabled, error = error.ifBlank { serverError }) {
        CardBlock {
            Input("Адрес продажи", address, { address = it }, KeyboardType.Text)
            Input("Количество", quantity, { quantity = it }, suffix = "шт.")
            Input("Цена за помпу", price, { price = it }, KeyboardType.Decimal, suffix = "₽")
            if (units != null && unitPrice != null) PairLine("Итого", money(units * unitPrice))
        }
        CardBlock {
            Heading("Оплата")
            Choices(listOf("cash" to "Наличные", "bank" to "Безналичные"), method) { method = it }
            if (method == "bank") Input("Название компании", company, { company = it }, KeyboardType.Text)
            Choices(listOf("paid" to "Оплата подтверждена", "unpaid" to "Пока не оплачено"), payment) { payment = it }
        }
    }
}
