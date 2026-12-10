import {rows,one} from './db.js';
import {calendar} from './config.js';
import {catalog} from './products.js';
import {tripStock} from './stock-items.js';
import {maxTripWater,ordersOutsideLoad} from './routing.js';
import {groupTripSales,summarizeSales} from './trip-sales.js';
import {deliveryAddress} from '../../../packages/delivery-address.js';

function grouped(entries,key){
  const groups=new Map();
  for(const entry of entries){
    if(!groups.has(entry[key])) groups.set(entry[key],[]);
    groups.get(entry[key]).push(entry);
  }
  return groups;
}

export function routePublished(date,config,now){
  const {today,tomorrow,minute}=calendar(config,now);
  return date<=today || (date===tomorrow && minute>=1080);
}

export function settlementReports(tx,user,date){
  const own=user.role==='driver'?user.id:null;
  return rows(tx,`SELECT r.*,a.name AS driver_name,v.name AS vehicle_name,s.date::text AS date,reviewer.name AS reviewer_name,
    CASE WHEN ex.sent_at IS NOT NULL THEN 'sent' WHEN ex.last_error IS NOT NULL THEN 'retry'
      WHEN ex.settlement_id IS NOT NULL THEN 'pending' END AS export_status,
    (SELECT count(*)::int FROM trips WHERE shift_id=s.id) AS trip_count,
    (SELECT count(DISTINCT CASE WHEN o.origin='on_site' THEN COALESCE(o.source_order_id,o.id) ELSE o.id END)::int AS retail_count
      FROM orders o JOIN trips t ON t.id=o.trip_id WHERE t.shift_id=s.id AND o.status='delivered' AND o.category='retail') AS retail_count,
    (SELECT count(DISTINCT CASE WHEN o.origin='on_site' THEN COALESCE(o.source_order_id,o.id) ELSE o.id END)::int AS wholesale_count
      FROM orders o JOIN trips t ON t.id=o.trip_id WHERE t.shift_id=s.id AND o.status='delivered' AND o.category='wholesale') AS wholesale_count
    FROM settlements r LEFT JOIN sheet_exports ex ON ex.settlement_id=r.id
    JOIN shifts s ON s.id=r.shift_id JOIN accounts a ON a.id=s.driver_id JOIN vehicles v ON v.id=s.vehicle_id
    LEFT JOIN accounts reviewer ON reviewer.id=r.reviewed_by AND reviewer.team_id=a.team_id
    WHERE s.date=$1 AND ($2::int IS NULL OR s.driver_id=$2) AND a.team_id=$3 ORDER BY r.id`,[date,own,user.team_id]);
}

export async function receptionDay(tx,user,date){
  const shifts=await rows(tx,`SELECT s.id,s.has_loader,a.name AS driver_name,v.name AS vehicle_name
    FROM shifts s JOIN accounts a ON a.id=s.driver_id JOIN vehicles v ON v.id=s.vehicle_id
    WHERE a.team_id=$1 AND v.team_id=$1 AND s.date=$2 AND s.status='active'
      AND EXISTS (SELECT 1 FROM trips t WHERE t.shift_id=s.id AND t.status='returned')
      AND NOT EXISTS (SELECT 1 FROM trips t WHERE t.shift_id=s.id AND t.status<>'returned')
    ORDER BY a.name,s.id`,[user.team_id,date]);
  const trips=shifts.length?await rows(tx,'SELECT id,shift_id FROM trips WHERE shift_id=ANY($1::int[]) ORDER BY number,id',
    [shifts.map(s=>s.id)]):[];
  const stock=grouped(await tripStock(tx,trips.map(t=>t.id)),'trip_id');
  return {shifts,trips:trips.map(t=>({...t,stock_items:stock.get(t.id)??[]})),reports:await settlementReports(tx,user,date)};
}

export async function dayView(tx,user,date,config,now,{includeCustomers=true}={}){
  const published=routePublished(date,config,now);
  const own=user.role==='driver'?user.id:null;
  const scope=[date,own,user.team_id];
  const shifts=await rows(tx,`SELECT s.*,s.date::text AS date,a.name AS driver_name,v.name AS vehicle_name,
    v.capacity_kg,v.extra_kg,v.total_height_mm,v.load_limit_bottles FROM shifts s JOIN accounts a ON s.driver_id=a.id
    JOIN vehicles v ON s.vehicle_id=v.id WHERE s.date=$1 AND ($2::int IS NULL OR s.driver_id=$2)
    AND a.team_id=$3 AND v.team_id=$3 ORDER BY s.id`,scope);
  const visible=!own||(published&&shifts.some(s=>s.status!=='pending'));
  const trips=visible?await rows(tx,`SELECT t.*,
    COALESCE((SELECT sum(COALESCE((delivery_plan->>'water')::int,water)) FROM orders
      WHERE trip_id=t.id AND origin='office'),0)::int AS planned_water,
    i.water AS water_left,i.empty AS empty_collected,i.revision AS stock_revision
    FROM trips t JOIN shifts s ON s.id=t.shift_id JOIN accounts a ON a.id=s.driver_id
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(full_delta),0)::int AS water,COALESCE(sum(empty_delta),0)::int AS empty,max(id) AS revision
      FROM inventory WHERE trip_id=t.id
    ) i
    WHERE s.date=$1 AND ($2::int IS NULL OR s.driver_id=$2) AND a.team_id=$3
    ORDER BY t.shift_id,t.number`,scope):[];
  const orders=await rows(tx,`SELECT o.*,o.date::text AS date,o.early_delivery_date::text AS early_delivery_date,t.shift_id FROM orders o
    JOIN customers c ON c.id=o.customer_id LEFT JOIN trips t ON o.trip_id=t.id LEFT JOIN shifts s ON t.shift_id=s.id
    WHERE o.date=$1 AND ($2::int IS NULL OR ($4::boolean AND s.driver_id=$2)
      OR (o.trip_id IS NULL AND o.created_by_driver_id=$2)) AND c.team_id=$3 ORDER BY o.window_start,o.id`,[...scope,visible]);
  const customers=own||!includeCustomers?[]:await rows(tx,'SELECT * FROM customers WHERE team_id=$1 ORDER BY name,id',[user.team_id]);
  const reports=user.role==='operator'?[]:await settlementReports(tx,user,date);
  const lines=orders.length?await rows(tx,'SELECT * FROM order_items WHERE order_id=ANY($1::int[]) ORDER BY order_id,product_id',
    [orders.map(o=>o.id)]):[];
  const byOrder=grouped(lines,'order_id');
  const byTrip=grouped(await tripStock(tx,trips.map(t=>t.id)),'trip_id');
  const pumpSales=trips.length?await rows(tx,'SELECT * FROM pump_sales WHERE trip_id=ANY($1::int[]) ORDER BY id',
    [trips.map(t=>t.id)]):[];
  const pumps=grouped(pumpSales,'trip_id');
  const products=await catalog(tx,{activeOnly:user.role!=='manager',teamId:user.team_id});
  const {today,minute}=calendar(config,now);
  const team=await one(tx,'SELECT smart_routing_enabled,pump_price FROM teams WHERE id=$1',[user.team_id]);
  const earlyOrders=!own&&date===today?await rows(tx,`SELECT o.id,o.name,o.address,o.date::text,o.version,
    COALESCE(o.early_window_start,o.window_start) AS window_start,COALESCE(o.early_window_end,o.window_end) AS window_end,
    o.water FROM orders o JOIN customers c ON c.id=o.customer_id
    WHERE c.team_id=$3 AND o.date>$1 AND o.early_delivery_date=$1 AND o.can_deliver_today
    AND o.status='pending' AND o.origin='office' AND o.address_verified AND COALESCE(o.early_window_end,o.window_end)>$2
    ORDER BY o.date,window_end,o.id`,[today,minute,user.team_id]):[];
  const updates=own&&visible?await rows(tx,`SELECT order_id,version,updated_at,kind FROM driver_order_updates
    WHERE driver_id=$1 AND team_id=$2 AND date=$3 ORDER BY updated_at DESC,order_id`,[own,user.team_id,date]):[];
  const orderRows=orders.map(o=>({...deliveryAddress(o,{legacy:true}),items:byOrder.get(o.id)??[]}));
  const tripOrders=grouped(orderRows,'trip_id');
  const mallOrders=grouped(orderRows.filter(o=>o.mall_floor!=null),'shift_id');
  return {shifts:shifts.map(s=>({...s,published:published&&s.status!=='pending',start_load_default:s.load_limit_bottles??(maxTripWater(s)===130?130:null),
    mall_sales:groupTripSales(mallOrders.get(s.id)??[],[]).sort((a,b)=>a.mall_floor-b.mall_floor)})),orders:orderRows,
    trips:trips.map(t=>({...t,stock_items:byTrip.get(t.id)??[],pump_sales:pumps.get(t.id)??[],
      sale_groups:groupTripSales(tripOrders.get(t.id)??[],pumps.get(t.id)??[]),
      ...(t.load_review?.status==='pending'&&!own?{load_review:{...t.load_review,
        deferred:ordersOutsideLoad(orderRows.filter(o=>o.trip_id===t.id&&o.status==='assigned'),t.load_review.items)
          .map(({id,version,water,address,window_start,window_end})=>({id,version,water,address,window_start,window_end})),
      }}:{})})),reports,customers,products,early_orders:earlyOrders,sales_summary:summarizeSales(orders,pumpSales),
    order_updates:updates,smart_routing_enabled:!own&&Boolean(team?.smart_routing_enabled),pump_price:team?.pump_price??null};
}

export async function audit(tx,user,event,id,details={}){
  await tx.query('INSERT INTO audit(actor,event,entity_id,details) VALUES($1,$2,$3,$4)',
    [user.id,event,id,JSON.stringify(details)]);
}

export async function stock(tx,tripId){
  return one(tx,`SELECT COALESCE(sum(full_delta),0)::int AS water,COALESCE(sum(empty_delta),0)::int AS empty,max(id) AS revision
    FROM inventory WHERE trip_id=$1`,[tripId]);
}
