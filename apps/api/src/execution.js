import {randomUUID} from 'node:crypto';
import {one,rows} from './db.js';
import {ensure} from './auth.js';
import {audit,stock} from './day.js';
import {calendar} from './config.js';
import {queueSheetExport} from './sheets.js';
import {tripStock,countedItems,recordItems,reconcileStock} from './stock-items.js';
import {maxTripWater} from './routing.js';
import {saveLines} from './products.js';

async function ownShift(tx,user,id,teamAccess=false){
  const shift=await one(tx,`SELECT s.*,s.date::text AS date,a.name AS driver_name,v.capacity_kg,v.extra_kg,v.load_limit_bottles FROM shifts s
    JOIN vehicles v ON v.id=s.vehicle_id JOIN accounts a ON a.id=s.driver_id
    WHERE s.id=$1 AND ($2::int IS NULL OR s.driver_id=$2) AND a.team_id=$3 AND v.team_id=$3`,[id,teamAccess?null:user.id,user.team_id]);
  ensure(shift,'Смена не найдена',404);
  return shift;
}
export async function ownTrip(tx,user,id){
  const trip=await one(tx,`SELECT t.* FROM trips t JOIN shifts s ON t.shift_id=s.id JOIN accounts a ON a.id=s.driver_id
    WHERE t.id=$1 AND s.driver_id=$2 AND a.team_id=$3`,[id,user.id,user.team_id]);
  ensure(trip,'Рейс не найден',404);
  return trip;
}
export async function confirmShift(tx,user,id,config,now,input={}){
  const shift=await ownShift(tx,user,id);
  ensure(shift.date>=calendar(config,now).today,'Смена в прошлом');
  ensure(['pending','confirmed'].includes(shift.status),'Смена уже началась');
  const hasLoader=input.has_loader??shift.has_loader;
  if(shift.status==='confirmed'&&hasLoader===shift.has_loader)return {ok:true,loader_changed:false};
  await tx.query("UPDATE shifts SET status='confirmed',has_loader=$2 WHERE id=$1",[id,hasLoader]);
  await audit(tx,user,'shift.confirmed',id,{has_loader:hasLoader});
  return {ok:true,loader_changed:hasLoader!==shift.has_loader};
}
export async function startTrip(tx,user,id,input,config,now,{withoutOrders=false}={}){
  const trip=await ownTrip(tx,user,id);
  const shift=await ownShift(tx,user,trip.shift_id);
  ensure(shift.date===calendar(config,now).today,'Рейс доступен для выезда в день смены');
  ensure(['confirmed','active'].includes(shift.status)&&trip.status==='planned','Рейс уже начат или смена не подтверждена');
  ensure(trip.load_review?.status!=='pending','Оператор ещё не согласовал изменение загрузки');
  const previous=await one(tx,'SELECT status,actual_return FROM trips WHERE shift_id=$1 AND number<$2 ORDER BY number DESC LIMIT 1',
    [shift.id,trip.number]);
  ensure(!previous || (previous.status==='returned' && input.actual_start>=previous.actual_return),'Сначала завершите предыдущий рейс');
  ensure(input.actual_start>=shift.start_min && input.actual_start<shift.end_min,'Выезд вне рабочего интервала');
  const plan=await one(tx,'SELECT COALESCE(sum(water),0)::int AS water FROM orders WHERE trip_id=$1',[id]);
  ensure((withoutOrders||plan.water>0) && input.water>=plan.water,'Недостаточно воды для точек рейса');
  const limit=maxTripWater(shift);
  ensure(input.water<=limit,`Загрузка превышает грузоподъёмность или лимит автомобиля. Максимум ${limit} бут.`);
  const required=await tripStock(tx,[id]);
  const {counts}=await countedItems(tx,input,required,false,user.team_id);
  for(const item of required) ensure((counts.get(item.product_id)??0)>=item.reserved_water,'Недостаточно воды для рейса: '+item.name);
  await tx.query("UPDATE shifts SET status='active' WHERE id=$1",[shift.id]);
  await tx.query("UPDATE trips SET status='active',actual_start=$1 WHERE id=$2",[input.actual_start,id]);
  const load=await one(tx,"INSERT INTO inventory(trip_id,kind,full_delta,empty_delta) VALUES($1,'load',$2,0) RETURNING id",[id,input.water]);
  await recordItems(tx,load.id,counts,1);
  await audit(tx,user,'trip.started',id,input);
  return shift.id;
}

export async function startUnassignedTrip(tx,user,input,config,now){
  const {today,minute}=calendar(config,now);
  ensure(input.actual_start<=minute,'Время выезда ещё не наступило',400);
  let shift=await one(tx,'SELECT * FROM shifts WHERE driver_id=$1 AND date=$2',[user.id,today]);
  if(!shift){
    const vehicle=await one(tx,`SELECT s.vehicle_id FROM shifts s JOIN vehicles v ON v.id=s.vehicle_id
      WHERE s.driver_id=$1 AND s.date<$2 AND v.team_id=$3 ORDER BY s.date DESC,s.id DESC LIMIT 1`,
      [user.id,today,user.team_id]);
    ensure(vehicle,'Для первого самостоятельного выезда нужна машина, ранее назначенная вам оператором.');
    ensure(!await one(tx,'SELECT 1 FROM shifts WHERE vehicle_id=$1 AND date=$2',[vehicle.vehicle_id,today]),
      'Машина уже назначена на другую смену. Обратитесь к оператору.');
    shift=await one(tx,`INSERT INTO shifts(date,driver_id,vehicle_id,start_min,end_min,has_loader,status)
      VALUES($1,$2,$3,$4,1439,$5,'confirmed') RETURNING *`,[today,user.id,vehicle.vehicle_id,input.actual_start,input.has_loader??false]);
    await audit(tx,user,'shift.created',shift.id,{self_started:true});
  }else{
    ensure(['pending','confirmed','active'].includes(shift.status),'Смена уже сдана.');
    if(shift.status==='pending')await confirmShift(tx,user,shift.id,config,now,{has_loader:input.has_loader??shift.has_loader});
  }
  const trips=await rows(tx,'SELECT number,status FROM trips WHERE shift_id=$1 ORDER BY number',[shift.id]);
  ensure(trips.every(t=>t.status==='returned'),'Сначала завершите запланированный или действующий рейс.');
  const number=(trips.at(-1)?.number??0)+1;
  ensure(number<=2,'В смене уже выполнены оба рейса.');
  const trip=await one(tx,`INSERT INTO trips(shift_id,number,base_address,base_lat,base_lon)
    VALUES($1,$2,$3,$4,$5) RETURNING id`,[shift.id,number,config.address,config.lat,config.lon]);
  await startTrip(tx,user,trip.id,input,config,now,{withoutOrders:true});
  return {id:trip.id,shift_id:shift.id};
}

export async function requestTripLoad(tx,user,id,input,config,now){
  const trip=await ownTrip(tx,user,id);
  const shift=await ownShift(tx,user,trip.shift_id);
  ensure(shift.date===calendar(config,now).today&&trip.status==='planned'&&
    ['confirmed','active'].includes(shift.status),'Загрузку можно согласовать до выезда на рейс сегодня');
  const limit=maxTripWater(shift);
  ensure(input.water<=limit,`Загрузка превышает лимит автомобиля. Максимум ${limit} бут.`);
  const required=await tripStock(tx,[id]);
  const {counts}=await countedItems(tx,input,required,false,user.team_id);
  ensure(required.some(row=>(counts.get(row.product_id)??0)<row.reserved_water),
    'Загрузки достаточно для текущих заказов. Можно начать рейс');
  const review={id:randomUUID(),status:'pending',items:input.items,water:input.water};
  await tx.query('UPDATE trips SET load_review=$2 WHERE id=$1',[id,JSON.stringify(review)]);
  await audit(tx,user,'trip.load_requested',id,review);
  return {ok:true};
}

export async function correctTripStock(tx,user,id,input){
  const trip=await one(tx,`SELECT t.status,s.status AS shift_status,v.capacity_kg,v.extra_kg,v.load_limit_bottles
    FROM trips t JOIN shifts s ON s.id=t.shift_id JOIN vehicles v ON v.id=s.vehicle_id
    JOIN accounts a ON a.id=s.driver_id WHERE t.id=$1 AND a.team_id=$2 AND v.team_id=$2`,[id,user.team_id]);
  ensure(trip,'Рейс не найден',404);
  ensure(trip.status==='active'&&trip.shift_status==='active','Уточнить остаток можно только в рейсе со статусом «В пути»');
  const balance=await stock(tx,id);
  ensure(balance.revision===input.revision,'Остаток изменился. Закройте окно, обновите данные и сверьте остаток заново');
  const before=await tripStock(tx,[id]);
  const water=input.items.reduce((sum,item)=>sum+item.water,0);
  const {counts,products}=await countedItems(tx,{items:input.items,water},before,false,user.team_id);
  ensure(before.every(row=>counts.has(row.product_id)),'Укажите остаток по каждому бренду, в том числе нулевой',400);
  const limit=maxTripWater(trip);
  ensure(water<=limit,`Остаток превышает грузоподъёмность или лимит автомобиля. Максимум ${limit} бут.`);
  const previous=new Map(before.map(row=>[row.product_id,row.water_left]));
  const entries=products.map(({id:product_id,name})=>{
    const recorded=previous.get(product_id)??0;
    return {product_id,name,before:recorded,after:counts.get(product_id)};
  }).filter(item=>item.after!==item.before);
  const emptyDelta=input.empty-balance.empty;
  if(!entries.length&&!emptyDelta)return {changed:false};
  const movement=await one(tx,`INSERT INTO inventory(trip_id,kind,full_delta,empty_delta)
    VALUES($1,'adjustment',$2,$3) RETURNING id`,[id,water-balance.water,emptyDelta]);
  await recordItems(tx,movement.id,entries.map(item=>[item.product_id,item.after-item.before]),1);
  await audit(tx,user,'trip.stock_adjusted',id,{inventory_id:movement.id,reason:input.reason,items:entries,
    empty:{before:balance.empty,after:input.empty}});
  return {changed:true};
}

async function assignedOrder(tx,user,id,version){
  const order=await one(tx,`SELECT o.*,t.status AS trip_status,s.has_loader FROM orders o JOIN trips t ON o.trip_id=t.id
    JOIN shifts s ON t.shift_id=s.id JOIN customers c ON c.id=o.customer_id
    WHERE o.id=$1 AND s.driver_id=$2 AND c.team_id=$3`,[id,user.id,user.team_id]);
  ensure(order,'Заказ не найден',404);
  ensure(order.version===version,'Заказ уже изменился. Обновите маршрут');
  return order;
}
export async function arrive(tx,user,id,{version},now){
  const order=await assignedOrder(tx,user,id,version);
  ensure(order.status==='assigned'&&order.trip_status==='active','Прибытие можно отметить только в активном рейсе');
  ensure(order.origin==='office','Прибытие отмечается в точке маршрута');
  if(!order.arrived_at){
    await tx.query('UPDATE orders SET arrived_at=$2,version=version+1 WHERE id=$1',[id,now]);
    await audit(tx,user,'order.arrived',id);
  }
  return {ok:true};
}
export async function deliver(tx,user,id,input){
  const order=await assignedOrder(tx,user,id,input.version);
  ensure(order.status==='assigned' && order.trip_status==='active','Подтвердить доставку можно только в активном рейсе');
  const planned=await rows(tx,'SELECT product_id,name,water,water_price FROM order_items WHERE order_id=$1 ORDER BY product_id',[id]);
  ensure(planned.length>0,'В заказе отсутствует состав воды');
  const counts=new Map((input.items??planned).map(item=>[item.product_id,item.water]));
  ensure(counts.size===planned.length&&counts.size===(input.items??planned).length&&
    planned.every(item=>counts.has(item.product_id)),'Укажите фактическое количество по каждому бренду из заказа',400);
  const goods=planned.map(item=>({...item,water:counts.get(item.product_id)}));
  const water=goods.reduce((sum,item)=>sum+item.water,0);
  const shells=input.new_shells??order.new_shells;
  ensure(water>0&&water<=10000,'Укажите от 1 до 10 000 выданных бутылей. Если клиент отказался, отметьте проблему с доставкой',400);
  ensure(shells<=water,'Новой тары больше, чем выдано воды',400);
  const balance=await stock(tx,order.trip_id);
  ensure(balance.water>=water,'Недостаточно воды на борту');
  const onboard=new Map((await tripStock(tx,[order.trip_id])).map(item=>[item.product_id,item]));
  for(const [index,item] of goods.entries()){
    const stockItem=onboard.get(item.product_id);
    const left=stockItem?.water_left??0;
    ensure(item.water===0||left>=item.water,'Недостаточно воды на борту: '+item.name);
    const free=Math.max(0,left-(stockItem?.reserved_water??0));
    ensure(item.water<=planned[index].water+free,'Дополнительная вода зарезервирована для других заказов: '+item.name);
  }
  const changed=shells!==order.new_shells||goods.some((item,index)=>item.water!==planned[index].water);
  let total=order.total;
  if(changed){
    const actual=goods.filter(item=>item.water>0);
    const subtotal=actual.reduce((sum,item)=>sum+item.water*item.water_price,0);
    const plan={items:planned,water:order.water,new_shells:order.new_shells,total:order.total};
    const updated=await one(tx,`UPDATE orders SET water=$2,new_shells=$3,water_price=$4,water_subtotal=$5,delivery_plan=$6
      WHERE id=$1 RETURNING total`,[id,water,shells,actual[0].water_price,subtotal,JSON.stringify(plan)]);
    total=updated.total;
    await tx.query('DELETE FROM order_items WHERE order_id=$1',[id]);
    await saveLines(tx,id,actual);
  }
  const rate=await one(tx,'SELECT * FROM rates WHERE category=$1 AND has_loader=$2',[order.category,order.has_loader]);
  ensure(rate,'Не настроена ставка экспедитора');
  const visit=order.origin==='on_site'?(order.source_order_id??order.id):order.id;
  const previous=await one(tx,`SELECT 1 FROM receipts r JOIN orders o ON o.id=r.order_id
    WHERE o.id=$1 OR (o.origin='on_site' AND o.source_order_id=$1) LIMIT 1`,[visit]);
  const stopFee=previous?0:rate.per_stop;
  const movement=await one(tx,`INSERT INTO inventory(trip_id,order_id,kind,full_delta,empty_delta,sold_shells)
    VALUES($1,$2,'delivery',$3,$4,$5) RETURNING id`,[order.trip_id,id,-water,input.empty,shells]);
  await recordItems(tx,movement.id,goods.map(p=>[p.product_id,p.water]),-1);
  await tx.query(`INSERT INTO receipts(order_id,amount,method,confirmed,earnings,per_stop,per_bottle)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,[id,total,order.payment_method,input.paid,
    stopFee+rate.per_bottle*water,stopFee,rate.per_bottle]);
  await tx.query("UPDATE orders SET status='delivered',paid=$1,version=version+1 WHERE id=$2",[input.paid,id]);
  await audit(tx,user,'order.delivered',id,input);
  return {ok:true};
}
export async function returnTrip(tx,user,id,input){
  const trip=await ownTrip(tx,user,id);
  ensure(trip.status==='active','Рейс не выполняется');
  ensure(input.actual_return>=trip.actual_start,'Время возврата раньше выезда');
  ensure(!await one(tx,"SELECT id FROM orders WHERE trip_id=$1 AND status='assigned' LIMIT 1",[id]),'Остались незавершённые точки');
  await tx.query("UPDATE trips SET status='returned',actual_return=$1 WHERE id=$2",[input.actual_return,id]);
  await tx.query('DELETE FROM trip_locations WHERE trip_id=$1',[id]);
  await audit(tx,user,'trip.returned',id,input);
  return trip.shift_id;
}
export async function sellPump(tx,user,id,input,orderId=null){
  const trip=await ownTrip(tx,user,id);
  const shift=await ownShift(tx,user,trip.shift_id);
  ensure(shift.status==='active'&&['active','returned'].includes(trip.status),
    'Продажу помпы можно записать после выезда и до сдачи смены');
  const sale=await one(tx,`INSERT INTO pump_sales(trip_id,address,quantity,unit_price,payment_method,company,paid,order_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [id,input.address,input.quantity,input.unit_price,input.payment_method,input.company,input.paid,orderId]);
  await audit(tx,user,'pump.sold',sale.id,{trip_id:id,quantity:input.quantity,unit_price:input.unit_price});
  return sale;
}

export async function settle(tx,user,id,input,config){
  const receiving=user.role==='receiver';
  const shift=await ownShift(tx,user,id,receiving);
  ensure(shift.status==='active','Для сдачи нужна активная смена');
  const trips=await one(tx,"SELECT count(*)::int AS total,bool_and(status='returned') AS returned FROM trips WHERE shift_id=$1",[id]);
  ensure(trips.total>0&&trips.returned,'Завершите все рейсы и отметьте возврат на базу');
  ensure(shift.has_loader || input.loader_minutes===0,'В смене отсутствует грузчик');
  const goods=await one(tx,`SELECT sum(i.full_delta)::int AS water,sum(i.empty_delta)::int AS empty,
    sum(CASE WHEN kind='delivery' THEN -full_delta ELSE 0 END)::int AS delivered_water,
    sum(sold_shells)::int AS sold_shells FROM inventory i JOIN trips t ON t.id=i.trip_id WHERE t.shift_id=$1`,[id]);
  const sales=await one(tx,`WITH payments AS (
    SELECT CASE WHEN o.origin='on_site' THEN COALESCE(o.source_order_id,o.id) ELSE o.id END AS stop,
      r.amount,r.method,r.confirmed,r.earnings
    FROM receipts r JOIN orders o ON o.id=r.order_id JOIN trips t ON t.id=o.trip_id WHERE t.shift_id=$1
    UNION ALL
    SELECT NULL,p.amount,p.payment_method,p.paid,0
    FROM pump_sales p JOIN trips t ON t.id=p.trip_id WHERE t.shift_id=$1
  ) SELECT count(DISTINCT stop)::int AS delivered_stops,COALESCE(sum(earnings),0) AS earnings,
    COALESCE(sum(amount) FILTER(WHERE confirmed AND method='cash'),0) AS cash,
    COALESCE(sum(amount) FILTER(WHERE confirmed AND method='bank'),0) AS bank,
    COALESCE(sum(amount) FILTER(WHERE NOT confirmed),0) AS unpaid FROM payments`,[id]);
  const expected={water:goods.water,empty:goods.empty,cash:Number(sales.cash),bank:Number(sales.bank)};
  const stockItems=await reconcileStock(tx,id,input,user.team_id);
  const {loader_minutes,water,empty,cash,bank}=input;
  const actual={water,empty,cash,bank};
  const difference=Object.fromEntries(Object.keys(expected).map(key=>[key,actual[key]-expected[key]]));
  const matched=Object.values(difference).every(n=>n===0) && stockItems.every(p=>p.difference===0);
  const report=await one(tx,`INSERT INTO settlements(shift_id,expected,actual,difference,matched,delivered_water,delivered_stops,
    sold_shells,earnings,unpaid,loader_minutes,stock_items,reviewed,reviewed_by)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
    [id,JSON.stringify(expected),JSON.stringify(actual),JSON.stringify(difference),matched,goods.delivered_water,
    sales.delivered_stops,goods.sold_shells,sales.earnings,sales.unpaid,loader_minutes,JSON.stringify(stockItems),receiving,receiving?user.id:null]);
  await tx.query("UPDATE shifts SET status='closed' WHERE id=$1",[id]);
  if(receiving&&config?.sheets?.enabled&&user.team_id===config.sheets.teamId)
    await queueSheetExport(tx,shift,shift.driver_name,report);
  await audit(tx,user,'shift.settled',id,{matched,difference});
  return {...report,driver_name:shift.driver_name};
}
