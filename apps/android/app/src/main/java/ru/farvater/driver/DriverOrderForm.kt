package ru.farvater.driver

import android.app.DatePickerDialog
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import java.time.LocalDate
import java.time.LocalTime
import org.json.JSONArray
import org.json.JSONObject

@Composable
internal fun OrderDateButton(date: String, enabled: Boolean, label: String, pick: (String) -> Unit) {
    val context = LocalContext.current
    TextButton(enabled = enabled, onClick = {
        val selected = runCatching { LocalDate.parse(date) }.getOrElse { LocalDate.now() }
        DatePickerDialog(context, { _, year, month, day ->
            pick(LocalDate.of(year, month + 1, day).toString())
        }, selected.year, selected.monthValue - 1, selected.dayOfMonth).show()
    }) {
        Symbol(Mark.Calendar, size = 17)
        Text("  $label")
    }
}

private fun deliveryMinute(value: String): Int? = runCatching {
    LocalTime.parse(value).let { it.hour * 60 + it.minute }
}.getOrNull()

@Composable
internal fun DriverOrderForm(initialDate: String, products: List<Product>, enabled: Boolean, serverError: String,
    dismiss: () -> Unit, save: (JSONObject) -> Unit) {
    var date by rememberSaveable { mutableStateOf(initialDate) }
    var name by rememberSaveable { mutableStateOf("") }
    var phone by rememberSaveable { mutableStateOf("") }
    var address by rememberSaveable { mutableStateOf("") }
    var note by rememberSaveable { mutableStateOf("") }
    var start by rememberSaveable { mutableStateOf("09:00") }
    var end by rememberSaveable { mutableStateOf("18:00") }
    var productId by rememberSaveable { mutableIntStateOf(products.firstOrNull()?.id ?: 0) }
    val product = products.find { it.id == productId }
    var quantity by rememberSaveable { mutableStateOf("") }
    var unitPrice by rememberSaveable(productId) { mutableStateOf(product?.let { saleRubles(it.price) }.orEmpty()) }
    var category by rememberSaveable { mutableStateOf("retail") }
    var method by rememberSaveable { mutableStateOf("cash") }
    var company by rememberSaveable { mutableStateOf("") }
    var error by rememberSaveable { mutableStateOf("") }
    FormPage("Новый заказ", "Сохранить заказ", dismiss, confirm = {
        val first = deliveryMinute(start)
        val last = deliveryMinute(end)
        val units = readCount(quantity)?.takeIf { it in 1..10_000 }
        val price = readSalePrice(unitPrice)
        error = when {
            date.isBlank() -> "Выберите дату доставки."
            name.isBlank() || phone.isBlank() || address.isBlank() -> "Заполните данные клиента и адрес доставки."
            first == null || last == null || first >= last -> "Проверьте время доставки в формате ЧЧ:ММ."
            product == null || units == null || price == null -> "Укажите бренд, количество и цену воды."
            method == "bank" && company.isBlank() -> "Укажите компанию для безналичной оплаты."
            else -> ""
        }
        if (error.isBlank() && product != null && first != null && last != null && units != null && price != null) {
            val items = JSONArray().put(json("product_id" to product.id, "water" to units, "water_price" to price))
            save(json("name" to name.trim(), "phone" to phone.trim(), "address" to address.trim(), "note" to note.trim(),
                "date" to date, "window_start" to first, "window_end" to last, "items" to items,
                "category" to category, "payment_method" to method, "company" to if (method == "bank") company.trim() else ""))
        }
    }, enabled = enabled, error = error.ifBlank { serverError }) {
        CardBlock {
            OrderDateButton(date, enabled, "Дата доставки · ${displayDay(date)}") { date = it }
            Input("Принимают с", start, { start = it.take(5) }, KeyboardType.Text)
            Input("Принимают до", end, { end = it.take(5) }, KeyboardType.Text)
        }
        CardBlock {
            Input("Имя клиента", name, { name = it.take(120) }, KeyboardType.Text)
            Input("Телефон", phone, { phone = it.take(24) }, KeyboardType.Phone)
            Input("Город, улица и дом", address, { address = it.take(300) }, KeyboardType.Text)
            OutlinedTextField(note, { note = it.take(500) }, Modifier.fillMaxWidth(),
                label = { Text("Комментарий к доставке") })
        }
        CardBlock {
            Heading("Вода и оплата")
            Choices(products.map { it.id.toString() to it.name }, productId.toString()) { productId = it.toInt() }
            Input("Количество", quantity, { quantity = it }, suffix = "бут.")
            Input("Цена за бутыль", unitPrice, { unitPrice = it }, KeyboardType.Decimal, suffix = "₽")
            Choices(listOf("retail" to "Розница", "wholesale" to "Опт"), category) { category = it }
            Choices(listOf("cash" to "Наличные", "bank" to "Безналичные"), method) { method = it }
            if (method == "bank") Input("Компания", company, { company = it.take(200) }, KeyboardType.Text)
        }
    }
}
