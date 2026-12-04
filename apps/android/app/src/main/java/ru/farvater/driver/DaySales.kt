package ru.farvater.driver

import org.json.JSONObject

internal data class WaterSales(val count: Int, val water: Int) {
    companion object {
        fun parse(row: JSONObject) = WaterSales(row.getInt("count"), row.getInt("water"))
    }
}

internal data class DaySales(
    val deliveries: WaterSales,
    val onSite: WaterSales,
    val pumps: Int,
    val cash: Long,
    val bankWater: Int,
) {
    val water get() = deliveries.water + onSite.water

    companion object {
        fun parse(row: JSONObject): DaySales {
            return DaySales(
                WaterSales.parse(row.getJSONObject("deliveries")),
                WaterSales.parse(row.getJSONObject("on_site")),
                row.getJSONObject("pumps").getInt("quantity"),
                row.getJSONObject("payments").getLong("cash"),
                row.getInt("bank_water"),
            )
        }

        fun fromRecords(stops: List<Stop>, trips: List<Trip>): DaySales {
            val completed = stops.filter { it.status == "delivered" }
            val (sales, deliveries) = completed.partition { it.onSite }
            val pumps = trips.flatMap { it.pumpSales }
            return DaySales(
                WaterSales(deliveries.size, deliveries.sumOf { it.water }),
                WaterSales(sales.size, sales.sumOf { it.water }),
                pumps.sumOf { it.quantity },
                completed.filter { it.paid && !it.bank }.sumOf { it.total } +
                    pumps.filter { it.paid && !it.bank }.sumOf { it.amount },
                completed.filter { it.bank }.sumOf { it.water },
            )
        }
    }
}
