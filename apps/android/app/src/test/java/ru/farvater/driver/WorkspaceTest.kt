package ru.farvater.driver

import androidx.compose.ui.graphics.vector.PathParser
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class WorkspaceTest {
    private val shift = Shift(5, "Тест", "ГАЗель", 2600, 480, 1080, false, "active", true)
    private val trip = Trip(7, 1, "active", 4, 2, 2, 510, emptyList())

    private fun day(
        status: String = "active",
        trips: List<Trip> = listOf(trip),
        stops: List<Stop> = emptyList(),
    ) = Day(shift.copy(status = status), trips, stops, null, emptyList())

    private fun stop(id: Int, status: String) =
        Stop(
            id,
            7,
            id,
            1,
            "Клиент",
            "Адрес",
            "",
            "",
            1,
            true,
            false,
            540,
            780,
            570,
            2,
            0,
            10000,
            25000,
            20000,
            false,
            "",
            status,
            false,
            false,
            "",
            emptyList(),
        )

    @Test
    fun choosesOnlyTheNextOpenStop() {
        val d = day(stops = listOf(stop(1, "delivered"), stop(2, "assigned"), stop(3, "assigned")))
        assertEquals(ShiftFocus("point", 2), d.focus(true))
        assertEquals(trip, d.activeStopTrip(d.stops.last(), true))
        assertNull(d.activeStopTrip(d.stops.last(), false))
        assertNull(d.activeStopTrip(d.stops.last().copy(onSite = true), true))
        assertNull(d.copy(trips = listOf(trip.copy(status = "planned"))).activeStopTrip(d.stops.last(), true))
        assertEquals(ShiftFocus("return", 7), d.copy(stops = listOf(stop(1, "failed"))).focus(true))
    }

    @Test
    fun journalSeparatesCompletedOrdersAndSalesFromDeliveriesInProgress() {
        val active = stop(11, "assigned")
        val delivered = stop(12, "delivered")
        val sale = stop(13, "delivered").copy(onSite = true)
        val failed = stop(14, "failed")
        val cancelled = stop(15, "cancelled")
        val d = day(stops = listOf(delivered, active, sale, failed, cancelled))
        assertEquals(DeliveryProgress(1, 1, 0, 1), d.deliveryProgress())
        assertEquals(listOf(active) to listOf(delivered, sale, failed, cancelled), d.journalOrders("", ""))
        assertEquals(emptyList<Stop>() to listOf(sale), d.journalOrders("№ 13", "delivered"))
        assertEquals(emptyList<Stop>() to emptyList<Stop>(), d.journalOrders("№ 11", "delivered"))
    }

    @Test
    fun keepsOnlyTheNewestNotificationForEachOrder() {
        val data = JSONObject("""{"shifts":[],"trips":[],"orders":[],"reports":[],"order_updates":[
            {"order_id":6,"version":3,"kind":"removed"},
            {"order_id":6,"version":3,"kind":"removed"},
            {"order_id":8,"version":1,"kind":"assigned"},
            {"order_id":6,"version":2,"kind":"assigned"}]}""")
        val updates = Day.parse(data).orderUpdates
        assertEquals(listOf(OrderUpdate(6, 3, "removed"), OrderUpdate(8, 1, "assigned")), updates)
        assertEquals("Оператор снял с рейса заказ №6", updates[0].title)
    }

    @Test
    fun dayTotalsIncludePumpOnceAndSeparatePaymentsOnOldAndNewSnapshots() {
        val data = JSONObject("""{"shifts":[],"orders":[],"trips":[],"reports":[],"sales_summary":{
            "deliveries":{"count":2,"water":66},"on_site":{"count":3,"water":23},
            "pumps":{"quantity":1,"amount":30000},"payments":{"cash":2034000,"bank":475000,"unpaid":0},
            "bank_water":16}}""")
        val fromServer = Day.parse(data).salesSummary
        val fromCachedRecords = day(
            trips = listOf(trip.copy(pumpSales = listOf(PumpSale("Учебный адрес", 1, 30000, true, false)))),
            stops = listOf(
                stop(1, "delivered").copy(water = 50, total = 1390000, paid = true),
                stop(2, "delivered").copy(water = 16, total = 475000, paid = true, bank = true),
                stop(3, "delivered").copy(water = 3, total = 84000, paid = true, onSite = true),
                stop(4, "delivered").copy(water = 10, total = 280000, paid = true, onSite = true),
                stop(5, "delivered").copy(water = 10, total = 250000, paid = true, onSite = true),
                stop(6, "assigned"),
            ),
        ).salesSummary
        assertEquals(fromServer, fromCachedRecords)
        assertEquals(89, fromServer.water)
        assertEquals(2034000L, fromServer.cash)
        assertEquals(16, fromServer.bankWater)
    }

    @Test
    fun mapOrderLinksOpenOnlyStopsShownOnTheMap() {
        val prefix = MAP_URL.substringBeforeLast('/') + "/open-order/"
        assertEquals(17, mapOrderId(prefix + "17", setOf(17)) ?: 0)
        assertNull(mapOrderId(prefix + "18", setOf(17)))
        assertNull(mapOrderId(prefix + "17?external=true", setOf(17)))
        assertNull(mapOrderId("https://example.test/route-map/open-order/17", setOf(17)))
    }

    @Test
    fun shiftLifecycleDeterminesThePrimaryAction() {
        assertEquals(ShiftFocus("confirm", 5), day(status = "pending").focus(false))
        assertEquals(
            ShiftFocus("preview", 7),
            day(status = "confirmed", trips = listOf(trip.copy(status = "planned"))).focus(false),
        )
        assertEquals(
            ShiftFocus("start", 7),
            day(status = "confirmed", trips = listOf(trip.copy(status = "planned"))).focus(true),
        )
        assertEquals(
            ShiftFocus("settle", 5),
            day(trips = listOf(trip.copy(status = "returned"))).focus(true),
        )
        assertEquals(ShiftFocus("report"), day(status = "closed").focus(true))
    }

    @Test
    fun countFormsStartWithOnlyRelevantProducts() {
        val rows = listOf(StockItem(1, "А", 5, 0), StockItem(3, "Б", 0, 2))
        assertEquals(setOf(1), defaultBrandIds(rows, true))
        assertEquals(setOf(1, 3), defaultBrandIds(rows, false))
        assertEquals(emptyMap<Int, Int>(), enteredStock(emptyList(), emptyList(), false))
        assertNull(enteredStock(emptyList(), emptyList(), true))
    }

    @Test
    fun optionalAccessDetailsWorkWithOldAndNewOrders() {
        val data =
            JSONObject(
                """{"shifts":[],"trips":[],"reports":[],"orders":[{"id":5,"trip_id":7,
          "position":1,"version":1,"window_start":480,"window_end":720,"eta":550,"water":3,
          "new_shells":0,"water_price":10000,"shell_price":25000,"total":30000}]}"""
            )
        assertEquals("", Day.parse(data).stops.single().altPhone)
        data
            .getJSONArray("orders")
            .getJSONObject(0)
            .put("alt_phone", "+70000000000")
            .put("entrance", "Б")
            .put("paid_entry", true)
            .put("intercom", JSONObject.NULL)
        val point = Day.parse(data).stops.single()
        assertEquals("+70000000000", point.altPhone)
        assertEquals("Б", point.entrance)
        assertTrue(point.paidEntry)
        assertEquals("", point.intercom)
    }

    @Test
    fun routeSymbolsContainValidVectorPaths() {
        Mark.entries.forEach {
            assertTrue(PathParser().parsePathString(it.shape).toNodes().isNotEmpty())
        }
    }

    @Test
    fun crewCanBeChangedAfterPlanningAndBeforeFirstDeparture() {
        val planned = listOf(trip.copy(status = "planned", startedAt = null))
        assertTrue(day(status = "pending", trips = emptyList()).canEditCrew())
        assertTrue(day(status = "confirmed", trips = planned).canEditCrew())
        assertFalse(day(status = "active").canEditCrew())
        assertFalse(day(status = "confirmed", trips = planned + trip.copy(status = "returned")).canEditCrew())
    }

    @Test
    fun choosesMttWhenInstalledAndRespectsDriverOverride() {
        val installed = listOf("com.example.dialer", MTT_PACKAGE)
        assertEquals(MTT_PACKAGE, dialChoice(null, installed))
        assertEquals("com.example.dialer", dialChoice("com.example.dialer", installed))
        assertEquals("ask", dialChoice("ask", installed))
        assertEquals("system", dialChoice("system", installed))
        assertEquals("system", dialChoice(MTT_PACKAGE, emptyList()))
    }

    @Test
    fun newOnSiteCustomerRequiresContactAddressAndCategory() {
        assertNull(newSaleCustomer("Тест", "+7", "Адрес", "retail"))
        assertNull(newSaleCustomer("Тест", "123456", "", "retail"))
        val customer = newSaleCustomer(" Тест ", "+7 (000) 000-00-00", " Адрес ", "wholesale")!!
        assertEquals("Тест", customer.getString("name"))
        assertEquals("Адрес", customer.getString("address"))
        assertEquals("wholesale", customer.getString("category"))
    }

    @Test
    fun remindersOnlyCoverUpcomingPublishedOfficeOrders() {
        val day = day(stops = listOf(stop(1,"assigned"), stop(2,"delivered"), stop(3,"assigned").copy(onSite = true)))
        val whenToCall = callTime("2026-11-23", 570, "Europe/Moscow")
        assertEquals(mapOf(1 to whenToCall), callSchedule(day, "2026-11-23", "Europe/Moscow", whenToCall))
        assertTrue(callSchedule(day, "2026-11-23", "Europe/Moscow", whenToCall + 90 * 60_000).isEmpty())
        assertTrue(callSchedule(day.copy(shift = shift.copy(published = false)), "2026-11-23", "Europe/Moscow", whenToCall).isEmpty())
    }

    @Test
    fun standaloneSaleIsAccountedWithoutScheduledEtaOrStopPosition() {
        val data = JSONObject("""{"shifts":[],"trips":[],"reports":[],"orders":[{"id":8,"trip_id":7,
          "position":null,"version":2,"window_start":480,"window_end":720,"eta":null,"water":1,
          "new_shells":0,"water_price":10000,"shell_price":25000,"total":10000,"status":"delivered",
          "paid":true,"origin":"on_site","source_order_id":null}]}""")
        val sale = Day.parse(data).stops.single()
        assertTrue(sale.paid && sale.onSite)
        assertNull(sale.sourceOrderId)
        val completed = day(stops = listOf(sale))
        assertTrue(completed.mapTrips(7).single().points.isEmpty())
        assertEquals("return", completed.focus(true).kind)
        assertEquals(listOf(sale), completed.processedTripStops(7))
        assertTrue(completed.processedTripStops(9).isEmpty())
    }

    @Test
    fun onlyExplicitlyUnassignedAccountsNeedToAcceptAnInvitation() {
        assertTrue(needsTeamInvite(json("role" to "driver", "team_id" to JSONObject.NULL)))
        assertFalse(needsTeamInvite(json("role" to "driver", "team_id" to 2)))
        assertFalse(needsTeamInvite(json("role" to "driver")))
        assertEquals("local:5", accountScope("local", json("id" to 5)))
        assertNotEquals(accountScope("local", json("id" to 5, "team_id" to 1)),
            accountScope("local", json("id" to 5, "team_id" to 2)))
    }
}
