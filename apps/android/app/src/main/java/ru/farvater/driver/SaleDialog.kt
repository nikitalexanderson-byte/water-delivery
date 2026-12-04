package ru.farvater.driver

import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.text.input.KeyboardType
import java.math.BigDecimal
import org.json.JSONObject

internal fun newSaleCustomer(name: String, phone: String, address: String, category: String): JSONObject? {
    val phoneText = phone.trim()
    if (name.trim().length !in 1..300 || address.trim().length !in 1..300 ||
        phoneText.count(Char::isDigit) !in 6..15 || !phoneText.matches(Regex("""\+?[0-9 ()-]{6,24}""")) ||
        category !in setOf("retail", "wholesale")) return null
    return json("name" to name.trim(), "phone" to phoneText, "address" to address.trim(), "category" to category)
}

internal fun readSalePrice(value: String): Long? = readRubles(value)?.takeIf { it <= 10_000_000 }
internal fun saleRubles(kopecks: Long): String = BigDecimal.valueOf(kopecks, 2).toPlainString().replace('.', ',')

@Composable
internal fun SaleDialog(
    stop: Stop?,
    trip: Trip,
    freeOptions: List<SaleOption>,
    products: List<Product>,
    shellPrice: Long?,
    pumpPrice: Long?,
    close: () -> Unit,
    enabled: Boolean,
    serverError: String,
    submit: (JSONObject) -> Unit,
) {
    val revision = rememberSaveable(trip.id) { trip.stockRevision ?: 0 }.takeIf { it > 0 }
    var past by rememberSaveable { mutableStateOf(false) }
    var waterLeft by rememberSaveable { mutableStateOf("") }
    val historicalOptions = products.map { SaleOption(it, 10_000) }
    val options = if (past) historicalOptions else freeOptions
    var selected by rememberSaveable { mutableIntStateOf(options.firstOrNull()?.product?.id ?: 0) }
    val option = options.firstOrNull { it.product.id == selected }
    var quantity by rememberSaveable { mutableStateOf("") }
    var shells by rememberSaveable { mutableStateOf("0") }
    var empty by rememberSaveable { mutableStateOf("0") }
    var price by
        rememberSaveable(selected) {
            mutableStateOf(
                option
                    ?.let {
                        saleRubles(it.product.price)
                    }
                    .orEmpty()
            )
        }
    var name by rememberSaveable { mutableStateOf("") }
    var phone by rememberSaveable { mutableStateOf("") }
    var address by rememberSaveable { mutableStateOf("") }
    var category by rememberSaveable { mutableStateOf("retail") }
    var mall by rememberSaveable { mutableStateOf(false) }
    var floor by rememberSaveable { mutableStateOf("") }
    val mallFloor = floor.trim().toIntOrNull()?.takeIf { it in -5..150 }
    val customer = if (stop == null && !mall) newSaleCustomer(name, phone, address, category) else null
    var method by rememberSaveable { mutableStateOf(if (stop?.bank == true) "bank" else "cash") }
    var company by rememberSaveable { mutableStateOf(stop?.company.orEmpty()) }
    var paid by rememberSaveable { mutableStateOf<String?>(null) }
    var pump by rememberSaveable { mutableStateOf(false) }
    var pumps by rememberSaveable { mutableStateOf("1") }
    var pumpRubles by rememberSaveable { mutableStateOf(pumpPrice?.let(::saleRubles).orEmpty()) }
    var error by rememberSaveable { mutableStateOf("") }
    val units = readCount(quantity)
    val newShells = readCount(shells)
    val collected = readCount(empty)
    val remaining = readCount(waterLeft)?.takeIf { it <= 10_000 }
    val unitPrice = readSalePrice(price)
    val pumpUnits = readCount(pumps)?.takeIf { it in 1..10_000 }
    val pumpUnitPrice = readSalePrice(pumpRubles)?.takeIf { it > 0 }
    val pumpAmount = if (!pump) 0L else if (pumpUnits != null && pumpUnitPrice != null) pumpUnits * pumpUnitPrice else null
    val total =
        if (units != null && newShells != null && unitPrice != null && pumpAmount != null && (newShells == 0 || shellPrice != null))
            runCatching {
                    Math.addExact(
                        Math.multiplyExact(units.toLong(), unitPrice),
                        Math.addExact(Math.multiplyExact(newShells.toLong(), shellPrice ?: 0), pumpAmount),
                    )
                }
                .getOrNull()
        else null
    val previousTotal = stop?.let { point -> trip.saleGroups.find { point.id in it.relatedIds } }
    val addPlanned = stop != null && previousTotal?.deliveryIds?.contains(stop.id) != true
    val customerWater = (previousTotal?.water ?: 0) + (if (addPlanned) stop?.water ?: 0 else 0) + (units ?: 0)
    val customerAmount = (previousTotal?.amount ?: 0L) + (if (addPlanned) stop?.total ?: 0L else 0L) + (total ?: 0L)
    FormPage(
        "Продажа на месте",
        "Уже выдано",
        close,
        confirm = {
            error =
                when {
                    stop == null && !mall && customer == null -> "Проверьте имя, телефон и адрес нового клиента"
                    mall && mallFloor == null -> "Укажите этаж ТЦ"
                    option == null -> "Выберите доступный бренд"
                    units == null || units !in 1..option.free ->
                        if (past) "Укажите количество уже выданных бутылей" else "Укажите количество в пределах свободного запаса"
                    past && (revision == null || remaining == null) -> "Введите фактический остаток полных бутылей, включая 0"
                    newShells == null || newShells > units ->
                        "Количество новой тары превышает количество воды"
                    newShells > 0 && shellPrice == null -> "Обновите смену, чтобы загрузить цену тары"
                    pump && pumpAmount == null -> "Проверьте количество и цену помп"
                    unitPrice == null || total == null -> "Проверьте цену воды"
                    collected == null || collected > 10_000 -> "Проверьте количество принятой тары"
                    method == "bank" && company.isBlank() -> "Укажите название компании для безнала"
                    method == "bank" && company.trim().length > 200 -> "Сократите название компании до 200 символов"
                    paid == null -> "Отметьте, получена ли оплата"
                    else -> {
                        submit(
                            json(
                                "product_id" to option.product.id,
                                "water" to units,
                                "new_shells" to newShells,
                                "water_price" to unitPrice,
                                "payment_method" to method,
                                "company" to if (method == "bank") company.trim() else "",
                                "paid" to (paid == "paid"),
                                "empty" to collected,
                            ).apply {
                                if (stop != null) put("customer_order_id", stop.id)
                                else if (mall) put("mall_floor", mallFloor)
                                else put("new_customer", customer)
                                if (pump && pumpUnits != null && pumpUnitPrice != null)
                                    put("pump", json("quantity" to pumpUnits, "unit_price" to pumpUnitPrice))
                                if (past && revision != null && remaining != null)
                                    put("past_sale", json("revision" to revision, "water_left" to remaining))
                            }
                        )
                        ""
                    }
                }
        },
        enabled = enabled,
        error = error.ifBlank { serverError },
    ) {
        CardBlock {
            if (stop != null) {
                Heading(stop.name)
                Muted(stop.address)
            } else {
                Choices(listOf("address" to "Продажа по адресу", "mall" to "ТЦ Тёплый Стан, учёт по этажам"),
                    if (mall) "mall" else "address") { mall = it == "mall" }
                if (mall) {
                    Input("Этаж ТЦ", floor, { floor = it }, KeyboardType.Text)
                } else {
                    Heading("Новый клиент")
                    Input("Имя клиента", name, { name = it }, KeyboardType.Text)
                    Input("Телефон", phone, { phone = it }, KeyboardType.Phone)
                    Input("Адрес выдачи", address, { address = it }, KeyboardType.Text)
                    Choices(listOf("retail" to "Розничный клиент", "wholesale" to "Оптовый клиент"), category) { category = it }
                }
            }
        }
        CardBlock {
            if (revision != null && historicalOptions.isNotEmpty()) {
                Choices(listOf("new" to "Новая продажа", "past" to "Уже продано, но продажи ещё нет в WaySlate"),
                    if (past) "past" else "new") { choice ->
                    past = choice == "past"
                    val available = if (past) historicalOptions else freeOptions
                    if (available.none { it.product.id == selected }) selected = available.firstOrNull()?.product?.id ?: 0
                }
            }
            Heading(if (past) "Бренд проданной воды" else "Свободная вода")
            if (!past && options.isEmpty()) Muted("На борту нет свободной воды для новой продажи.")
            Choices(
                options.map { it.product.id.toString() to if (past) it.product.name else "${it.product.name} · ${it.free} бут." },
                selected.toString(),
            ) {
                selected = it.toInt()
            }
            Input("Выдано", quantity, { quantity = it }, suffix = "бут.")
            Input("Цена за бутыль", price, { price = it }, KeyboardType.Decimal, suffix = "₽")
            if (past) Input("Осталось полных бутылей этого бренда", waterLeft, { waterLeft = it }, suffix = "бут.")
        }
        CardBlock {
            Heading("Тара")
            shellPrice?.let { PairLine("Цена новой тары", money(it)) }
            Input("Продано новой", shells, { shells = it }, suffix = "шт.")
            Input("Принято пустой", empty, { empty = it }, suffix = "шт.")
        }
        CardBlock {
            Choices(listOf("no" to "Без помпы", "yes" to "Добавить помпу для воды"), if (pump) "yes" else "no") {
                pump = it == "yes"
            }
            if (pump) {
                Input("Количество помп", pumps, { pumps = it }, suffix = "шт.")
                Input("Цена за помпу", pumpRubles, { pumpRubles = it }, KeyboardType.Decimal, suffix = "₽")
            }
        }
        CardBlock {
            Heading("Оплата")
            Choices(listOf("cash" to "Наличные", "bank" to "Безналичные"), method) { method = it }
            if (method == "bank")
                Input("Название компании", company, { company = it }, KeyboardType.Text)
            PairLine("Итого", total?.let(::money) ?: "—")
            if (stop != null && units != null && total != null)
                PairLine("Всего этому клиенту после продажи", "$customerWater бут. · ${money(customerAmount)}")
            Choices(listOf("paid" to "Оплата подтверждена", "unpaid" to "Пока не оплачено"), paid) {
                paid = it
            }
            Muted(if (past) "Укажите пустую тару, принятую только по этой продаже."
                else "После подтверждения выданная вода спишется из свободного запаса рейса.")
        }
    }
}
