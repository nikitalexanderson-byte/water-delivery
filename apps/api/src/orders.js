import {one,rows} from './db.js';
import {rescheduleFailed} from './outcomes.js';
import {ensure} from './auth.js';
import {dayView,audit,routePublished} from './day.js';
import {calendar} from './config.js';
import {planOrders,shiftSchedule} from './routing.js';
import {orderLines,saveLines} from './products.js';
import {currentLocations} from './tracking.js';
import {tripStock} from './stock-items.js';
import {deliveryAddress} from '../../../packages/delivery-address.js';

const scheduleFields=new Set(['window_start','window_end','water','floor','lift','checkpoint','parking_minutes','has_cart','height_limit_mm']);

function notifyDriver(tx,user,driverId,orderId,date,version,kind){
  return tx.query(`INSERT INTO driver_order_updates(driver_id,order_id,team_id,date,version,kind) VALUES($1,$2,$3,$4,$5,$6)
    ON CONFLICT(driver_id,order_id) DO UPDATE SET team_id=excluded.team_id,date=excluded.date,version=excluded.version,
      kind=excluded.kind,updated_at=now()`,[driverId,orderId,user.team_id,date,version,kind]);
}

function sameDayConsent(data,config,now){
  const {today}=calendar(config,now);
  const consent=Boolean(data.can_deliver_today);
  ensure(!consent||data.date>=today,'Проверьте дату заказа для доставки сегодня',400);
  return {can_deliver_today:consent,early_delivery_date:consent?today:null,
    early_window_start:consent&&data.date>today?data.early_window_start??null:null,
    early_window_end:consent&&data.date>today?data.early_window_end??null:null};
}

export async function createOrder(tx,user,data,config,now){
  if(data.address)data=deliveryAddress(data);
  const basket=await orderLines(tx,data,user.team_id);
  const consent=sameDayConsent(data,config,now);
  let customer;
  if(data.customer_id){
    customer=await one(tx,'SELECT * FROM customers WHERE id=$1 AND team_id=$2 AND mall_floor IS NULL',[data.customer_id,user.team_id]);
    ensure(customer,'Клиент не найден',404);
  }else{
    customer=await one(tx,'INSERT INTO customers(name,phone,address,team_id) VALUES($1,$2,$3,$4) RETURNING *',
      [data.name,data.phone,data.address,user.team_id]);
  }
  if(!data.address)data=deliveryAddress({...data,address:customer.address},{legacy:true});
  const result=await one(tx,`INSERT INTO orders(customer_id,name,phone,address,address_verified,date,window_start,window_end,
    water,new_shells,water_price,shell_price,category,payment_method,company,floor,lift,checkpoint,height_limit_mm,note,water_subtotal,
    alt_phone,entrance,unit,intercom,access_instructions,paid_entry,latitude,longitude,parking_minutes,has_cart,
    can_deliver_today,early_delivery_date,early_window_start,early_window_end,created_by_driver_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36) RETURNING id,total`,
    [customer.id,data.name??customer.name,data.phone??customer.phone,data.address??customer.address,data.address_verified,data.date,data.window_start,
    data.window_end,basket.water,data.new_shells,basket.water_price,config.shellPrice,data.category,data.payment_method,data.company,
    data.floor??1,data.lift,data.checkpoint,data.height_limit_mm??null,data.note,basket.water_subtotal,
    data.alt_phone??'',data.entrance??'',data.unit??'',data.intercom??'',data.access_instructions??'',data.paid_entry??false,
    data.latitude??null,data.longitude??null,data.parking_minutes??0,data.has_cart??false,
    consent.can_deliver_today,consent.early_delivery_date,consent.early_window_start,consent.early_window_end,user.role==='driver'?user.id:null]);
  await saveLines(tx,result.id,basket.lines);
  await audit(tx,user,'order.created',result.id);
  if(!data.auto_plan_today)return result;
  return {...result,same_day:await planToday(tx,user,result.id,config,now)};
}

async function routeTrips(tx,trips,orders,locations=[]){
  const active=trips.filter(trip=>trip.status==='active').map(trip=>trip.id);
  const last=active.length?await rows(tx,`SELECT DISTINCT ON (o.trip_id) o.trip_id,o.longitude,o.latitude
    FROM orders o JOIN audit a ON a.entity_id=o.id AND a.event IN ('order.delivered','order.failed')
    WHERE o.trip_id=ANY($1::int[]) AND o.latitude IS NOT NULL AND o.longitude IS NOT NULL
    ORDER BY o.trip_id,a.id DESC`,[active]):[];
  const origins=new Map(locations.filter(point=>!point.stale&&point.accuracy<=100)
    .map(point=>[point.trip_id,{latitude:point.lat,longitude:point.lon}]));
  return trips.map(trip=>({...trip,last_visit:last.find(visit=>visit.trip_id===trip.id),live_origin:origins.get(trip.id),
    stops:orders.filter(o=>o.trip_id===trip.id && o.origin==='office')}));
}

async function persistPlans(tx,existing,plans,config){
  for(const trip of plans){
    let entity=existing.find(t=>t.shift_id===trip.shift_id && t.number===trip.number);
    if(!entity) entity=await one(tx,'INSERT INTO trips(shift_id,number,base_address,base_lat,base_lon) VALUES($1,$2,$3,$4,$5) RETURNING id',
      [trip.shift_id,trip.number,config.address,config.lat,config.lon]);
    for(const stop of trip.stops){
      await tx.query(`UPDATE orders SET status='assigned',trip_id=$1,position=$2,eta=$3,version=version+1,reason=NULL,load_deferred=false
        WHERE id=$4 AND status IN ('pending','assigned') AND
          (trip_id IS DISTINCT FROM $1 OR position IS DISTINCT FROM $2 OR eta IS DISTINCT FROM $3)`,
        [entity.id,stop.position,stop.eta,stop.order_id]);
    }
  }
}

async function rebuildAfterRemoval(tx,shiftId,tripId,config,now,refreshActive=false){
  const empty=await one(tx,`DELETE FROM trips WHERE id=$1 AND status='planned'
    AND NOT EXISTS(SELECT 1 FROM orders WHERE trip_id=$1) RETURNING number`,[tripId]);
  if(empty){
    await tx.query("UPDATE trips SET number=number-1 WHERE shift_id=$1 AND number>$2 AND status='planned'",[shiftId,empty.number]);
  }
  await refreshShiftPlan(tx,shiftId,config,now,false,refreshActive);
}

export async function refreshShiftPlan(tx,shiftId,config,now,checkLimits=true,refreshActive=false){
  const trips=await rows(tx,'SELECT * FROM trips WHERE shift_id=$1 ORDER BY number',[shiftId]);
  if(!trips.some(trip=>trip.status==='planned'||(refreshActive&&trip.status==='active'))) return;
  const shift=await one(tx,`SELECT s.*,s.date::text AS date,v.capacity_kg,v.extra_kg,v.total_height_mm,v.load_limit_bottles
    FROM shifts s JOIN vehicles v ON v.id=s.vehicle_id WHERE s.id=$1`,[shiftId]);
  const orders=await rows(tx,`SELECT o.*,COALESCE((SELECT json_agg(json_build_object('product_id',i.product_id,'water',i.water))
    FROM order_items i WHERE i.order_id=o.id),'[]'::json) AS items FROM orders o JOIN trips t ON o.trip_id=t.id
    WHERE t.shift_id=$1 ORDER BY t.number,o.position,o.id`,[shiftId]);
  const {today,minute}=calendar(config,now);
  const result=shiftSchedule({shift,trips:await routeTrips(tx,trips,orders),settings:config.routing,
    nowMin:shift.date===today?minute:0,checkLimits,refreshActive});
  ensure(!result.issue,'Изменение экипажа нарушает план смены. '+result.issue);
  await persistPlans(tx,trips,result.timetable,config);
}

export async function decideTripLoad(tx,user,id,input,config,now){
  const date=calendar(config,now).today;
  const day=await dayView(tx,user,date,config,now,{includeCustomers:false});
  const trip=day.trips.find(t=>t.id===id);
  ensure(trip,'Рейс не найден',404);
  const review=trip.load_review;
  ensure(trip.status==='planned'&&review?.status==='pending'&&review.id===input.id,
    'Заявка на изменение загрузки уже изменилась. Обновите маршруты');
  if(input.approve){
    const deferred=review.deferred.map(({id,version})=>({id,version}));
    ensure(deferred.length===input.deferred.length&&deferred.every((order,index)=>
      order.id===input.deferred[index].id&&order.version===input.deferred[index].version),
    'Заказы рейса изменились. Обновите маршруты и проверьте список');
    const removed=await rows(tx,`UPDATE orders SET status='pending',trip_id=NULL,position=NULL,eta=NULL,reason=NULL,
      version=version+1,load_deferred=true WHERE id=ANY($1::int[]) RETURNING id,version`,[deferred.map(o=>o.id)]);
    await tx.query('UPDATE trips SET approved_load=$2,load_review=$3 WHERE id=$1',
      [id,JSON.stringify(review.items),JSON.stringify({id:review.id,status:'approved',water:review.water})]);
    await rebuildAfterRemoval(tx,trip.shift_id,id,config,now);
    const shift=day.shifts.find(s=>s.id===trip.shift_id);
    for(const order of removed)await notifyDriver(tx,user,shift.driver_id,order.id,date,order.version,'removed');
    await audit(tx,user,'trip.load_approved',id,{water:review.water,deferred:deferred.map(o=>o.id)});
    return {deferred:deferred.length};
  }
  await tx.query('UPDATE trips SET load_review=$2 WHERE id=$1',
    [id,JSON.stringify({id:review.id,status:'declined',water:review.water})]);
  await audit(tx,user,'trip.load_declined',id,{water:review.water});
  return {deferred:0};
}

export async function suggestAssignments(tx,user,date,config,now){
  const {today,minute}=calendar(config,now);
  ensure(date===today,'Подбор по геопозиции доступен на сегодня');
  const day=await dayView(tx,user,date,config,now,{includeCustomers:false});
  const orders=day.orders.filter(order=>order.status==='pending');
  if(!orders.length)return {suggestions:[],unassigned:[]};
  const locations=day.smart_routing_enabled?await currentLocations(tx,user,date,now):[];
  const trips=await routeTrips(tx,day.trips,day.orders,locations);
  const {suggestions,unassigned}=planOrders({orders,shifts:day.shifts,trips,settings:config.routing,
    nowMin:minute,allowActive:true,smart:true});
  const deferred=new Set(orders.filter(o=>o.load_deferred).map(o=>o.id));
  return {suggestions:day.smart_routing_enabled?suggestions:suggestions.filter(o=>deferred.has(o.order_id)),unassigned};
}

export async function nextDeliveryContext(tx,user,id,config,now){
  const {today,minute}=calendar(config,now);
  const assigned=await one(tx,`SELECT s.date::text AS date FROM trips t JOIN shifts s ON s.id=t.shift_id
    JOIN accounts a ON a.id=s.driver_id WHERE t.id=$1 AND a.id=$2 AND a.team_id=$3
    AND t.status IN ('active','planned')`,[id,user.id,user.team_id]);
  ensure(assigned&&assigned.date>=today&&routePublished(assigned.date,config,now),'Доступный рейс не найден',404);
  const day=await dayView(tx,user,assigned.date,config,now,{includeCustomers:false});
  const current=day.trips.find(t=>t.id===id);
  const shift=day.shifts.find(s=>s.id===current?.shift_id);
  ensure(shift,'Доступный рейс не найден',404);
  const scheduled=day.trips.filter(t=>t.shift_id===shift.id&&t.status!=='returned');
  ensure(scheduled[0]?.id===id,'Сначала завершите предыдущий рейс');
  const routes=day.trips.filter(t=>t.shift_id===shift.id);
  const locations=current.status==='active'?await currentLocations(tx,user,assigned.date,now):[];
  const trips=(await routeTrips(tx,routes,day.orders,locations)).map(t=>({...t,
    stops:t.stops.filter(o=>['assigned','delivered','failed'].includes(o.status)).sort((a,b)=>a.position-b.position||a.id-b.id)}));
  const trip=trips.find(t=>t.id===id);
  return {shift,trips,trip,nowMin:assigned.date===today?minute:0};
}

export async function saveDriverRoute(tx,user,{trips,trip},plan,config){
  await persistPlans(tx,trips,plan.timetable,config);
  await audit(tx,user,'trip.reordered',trip.id,{first_order:plan.order_id});
}

export async function allocate(tx,user,input,config,now){
  const {today,minute}=calendar(config,now);
  const day=await dayView(tx,user,input.date,config,now,{includeCustomers:false});
  const smart=input.suggested_trip!=null;
  if(smart)ensure(input.date===today,'Обновите предложение. Дата изменилась.');
  if(input.shift_id)ensure(day.shifts.some(s=>s.id===input.shift_id),'Смена не найдена на выбранную дату',404);
  let queue=day.orders.filter(o=>o.status==='pending');
  let source;
  if(input.order_id){
    const order=day.orders.find(o=>o.id===input.order_id);
    ensure(order,'Заказ не найден на выбранную дату',404);
    ensure(['pending','assigned'].includes(order.status),'Этот заказ нельзя назначить на рейс');
    if(smart){
      ensure(day.smart_routing_enabled||order.load_deferred,'Обновите предложение. Подбор отключён.');
      ensure(order.status==='pending','Заказ уже назначен. Обновите очередь.');
    }
    if(order.status==='assigned' || input.version!==undefined){
      ensure(order.version===input.version,'Версия заказа изменилась. Обновите список и повторите назначение');
    }
    if(order.status==='assigned'){
      source=day.trips.find(t=>t.id===order.trip_id);
      ensure(source?.status==='planned','Переназначение возможно только до выезда');
      ensure(source.shift_id!==input.shift_id,'Заказ уже в выбранной смене');
    }
    queue=[order];
  }
  // Исключаем исходную смену из подбора. До получения допустимого плана
  // назначения, версии и ETA исходного маршрута остаются прежними.
  const shifts=input.shift_id?day.shifts.filter(s=>s.id===input.shift_id):day.shifts;
  const trips=input.shift_id?day.trips.filter(t=>t.shift_id===input.shift_id):day.trips;
  const locations=smart&&day.smart_routing_enabled?await currentLocations(tx,user,input.date,now):[];
  const result=planOrders({orders:queue,shifts,trips:await routeTrips(tx,trips,day.orders,locations),
    settings:config.routing,targetShiftId:input.shift_id,nowMin:input.date===today?minute:0,
    allowPending:!smart,allowActive:input.date===today&&!source,smart,targetTripNumber:input.suggested_trip});
  if(smart)ensure(!result.unassigned.length,'Обновите предложение. '+(result.unassigned[0]?.reason||'Рейс больше недоступен.'));
  if(source && result.unassigned.length){
    ensure(false,'Переназначение невозможно. '+result.unassigned[0].reason);
  }
  await persistPlans(tx,trips,result.trips,config);
  if(source){
    await rebuildAfterRemoval(tx,source.shift_id,source.id,config,now);
    const updated=await one(tx,'SELECT version FROM orders WHERE id=$1',[input.order_id]);
    const former=day.shifts.find(s=>s.id===source.shift_id);
    const destination=day.shifts.find(s=>s.id===input.shift_id);
    await notifyDriver(tx,user,former.driver_id,input.order_id,input.date,updated.version,'removed');
    await notifyDriver(tx,user,destination.driver_id,input.order_id,input.date,updated.version,'assigned');
    await audit(tx,user,'order.reassigned',input.order_id,{from_shift:source.shift_id,to_shift:input.shift_id,version:input.version});
  }else{
    const incoming=new Map(queue.map(order=>[order.id,order]));
    for(const trip of result.trips)for(const stop of trip.stops){
      const order=incoming.get(stop.order_id);
      if(!order)continue;
      await audit(tx,user,'order.assigned',stop.order_id,{to_shift:trip.shift_id});
      if(order.load_deferred||trips.some(t=>t.status==='active'&&t.shift_id===trip.shift_id&&t.number===trip.number)){
        const {version}=await one(tx,'SELECT version FROM orders WHERE id=$1',[order.id]);
        const shift=day.shifts.find(s=>s.id===trip.shift_id);
        await notifyDriver(tx,user,shift.driver_id,order.id,order.date,version,'assigned');
      }
    }
  }
  for(const issue of result.unassigned) await tx.query('UPDATE orders SET reason=$1 WHERE id=$2',[issue.reason,issue.order_id]);
  const assigned=queue.length-result.unassigned.length;
  await audit(tx,user,'routes.planned',null,{date:input.date,assigned,unassigned:result.unassigned});
  return {assigned,unassigned:result.unassigned};
}

async function editOrder(tx,user,order,data,config,now){
  // Контакты и адрес в заказе — снимок на момент звонка. При выборе другого
  // клиента его карточка задаёт значения по умолчанию для нового снимка.
  const contact=data.customer_id===order.customer_id?order:
    await one(tx,'SELECT name,phone,address FROM customers WHERE id=$1 AND team_id=$2',[data.customer_id,user.team_id]);
  ensure(contact,'Клиент не найден',404);
  data=deliveryAddress({...data,address:data.address??contact.address});
  const address=data.address??contact.address;
  // Сохранённая отметка относится только к тому адресу, с которым она введена.
  const retainPoint=data.latitude===undefined && address===order.address;
  const fields={
    customer_id:data.customer_id,name:data.name??contact.name,phone:data.phone??contact.phone,
    address,address_verified:data.address_verified,date:data.date,
    ...(data.date===order.date?{}:{original_delivery:null}),
    latitude:retainPoint?order.latitude:data.latitude??null,longitude:retainPoint?order.longitude:data.longitude??null,
    window_start:data.window_start,window_end:data.window_end,new_shells:data.new_shells,category:data.category,
    payment_method:data.payment_method,company:data.company,floor:data.floor??order.floor,lift:data.lift,checkpoint:data.checkpoint,
    height_limit_mm:data.height_limit_mm??null,note:data.note,
    alt_phone:data.alt_phone??order.alt_phone,entrance:data.entrance??order.entrance,unit:data.unit??order.unit,
    intercom:data.intercom??order.intercom,access_instructions:data.access_instructions??order.access_instructions,
    paid_entry:data.paid_entry??order.paid_entry,parking_minutes:data.parking_minutes??order.parking_minutes,has_cart:data.has_cart??order.has_cart,
    ...(data.can_deliver_today===undefined?{}:sameDayConsent(data,config,now))
  };
  const previous=await rows(tx,'SELECT product_id,name,water,water_price FROM order_items WHERE order_id=$1',[order.id]);
  const basket=await orderLines(tx,data,user.team_id,previous);
  const oldLines=new Map(previous.map(line=>[line.product_id,line]));
  const basketChanged=previous.length!==basket.lines.length || basket.lines.some(line=>{
    const old=oldLines.get(line.product_id);
    return !old || old.water!==line.water || old.water_price!==line.water_price;
  });
  const changed=Object.keys(fields).filter(key=>fields[key]!==order[key]);
  if(!changed.length && !basketChanged){
    return {id:order.id,total:order.total,version:order.version,status:order.status,released_assignment:false,changed:false};
  }
  if(basketChanged){
    if(basket.water!==order.water)changed.push('water');
    Object.assign(fields,{water:basket.water,water_subtotal:basket.water_subtotal,water_price:basket.water_price});
    await tx.query('DELETE FROM order_items WHERE order_id=$1',[order.id]);
    await saveLines(tx,order.id,basket.lines);
    changed.push('items');
  }
  const keepAssignment=data.keep_assignment&&order.trip_id!==null;
  if(keepAssignment){
    ensure(fields.date===order.date,'Для другой даты используйте «Перенести заказ».');
    ensure(fields.address_verified,'Подтвердите адрес доставки перед сохранением.');
    if(order.trip_status==='active'&&changed.includes('height_limit_mm')&&fields.height_limit_mm!=null){
      ensure(order.total_height_mm!=null&&order.total_height_mm<=fields.height_limit_mm,
        'Машина не проходит проверку ограничения по высоте.');
    }
    if(order.trip_status==='active'&&basketChanged){
      for(const item of await tripStock(tx,[order.trip_id])){
        ensure(item.reserved_water<=item.water_left,'Недостаточно воды на борту: '+item.name);
      }
    }
  }
  // Ключи fields заданы выше. Значения из формы всегда передаются параметрами.
  const assignments=Object.keys(fields).map((field,i)=>field+'=$'+(i+2));
  const routeFields=keepAssignment?(changed.includes('address')?',arrived_at=NULL':''):
    ",status='pending',reason=NULL,trip_id=NULL,position=NULL,eta=NULL";
  let updated=await one(tx,`UPDATE orders SET ${assignments.join(',')},version=version+1${routeFields}
    WHERE id=$1 RETURNING id,total,version,status`,[order.id,...Object.values(fields)]);
  if(keepAssignment&&(changed.some(key=>scheduleFields.has(key))||(basketChanged&&order.trip_status==='planned'&&order.approved_load))){
    await refreshShiftPlan(tx,order.shift_id,config,now,true,order.trip_status==='active');
    updated=await one(tx,'SELECT id,total,version,status FROM orders WHERE id=$1',[order.id]);
  }else if(!keepAssignment&&order.trip_id){
    await rebuildAfterRemoval(tx,order.shift_id,order.trip_id,config,now);
  }
  if(order.driver_id){
    await notifyDriver(tx,user,order.driver_id,order.id,order.date,updated.version,keepAssignment?'edited':'removed');
  }
  await audit(tx,user,'order.edited',order.id,{changed,previous_version:order.version,previous_trip_id:order.trip_id,
    previous_total:order.total,total:updated.total});
  return {...updated,released_assignment:order.trip_id!==null&&!keepAssignment,changed:true};
}

export async function changeOrder(tx,user,id,input,action,config,now){
  const order=await one(tx,`SELECT o.*,o.date::text AS date,o.early_delivery_date::text AS early_delivery_date,
    t.shift_id,t.status AS trip_status,t.approved_load,s.driver_id,v.total_height_mm
    FROM orders o JOIN customers c ON c.id=o.customer_id LEFT JOIN trips t ON t.id=o.trip_id
    LEFT JOIN shifts s ON s.id=t.shift_id LEFT JOIN vehicles v ON v.id=s.vehicle_id
    WHERE o.id=$1 AND c.team_id=$2`,[id,user.team_id]);
  ensure(order,'Заказ не найден',404);
  ensure(order.version===input.version,'Заказ уже изменился. Обновите список');
  if(order.status==='failed' && action==='reschedule') return rescheduleFailed(tx,user,order,input);
  const activeEdit=action==='edit'&&input.keep_assignment;
  const inFlight=order.trip_status==='active'&&['manager','operator'].includes(user.role)&&
    (activeEdit||['cancel','reschedule'].includes(action));
  ensure(['assigned','pending'].includes(order.status)&&(!order.trip_status||order.trip_status==='planned'||inFlight),
    'Изменение невозможно после выезда или завершения');
  if(action==='edit') return editOrder(tx,user,order,input,config,now);
  if(action==='verify-address'){
    await tx.query('UPDATE orders SET address_verified=true,reason=NULL,version=version+1 WHERE id=$1',[id]);
  }else{
    const moved=action==='reschedule';
    await tx.query(`UPDATE orders SET date=$1,window_start=$2,window_end=$3,status=$4,trip_id=NULL,position=NULL,
      eta=NULL,arrived_at=NULL,reason=NULL,original_delivery=NULL,version=version+1 WHERE id=$5`,
      [moved?input.date:order.date,moved?input.window_start:order.window_start,moved?input.window_end:order.window_end,
      moved?'pending':'cancelled',id]);
    if(order.trip_id) await rebuildAfterRemoval(tx,order.shift_id,order.trip_id,config,now,inFlight);
    if(order.driver_id)await notifyDriver(tx,user,order.driver_id,id,order.date,order.version+1,moved?'rescheduled':'cancelled');
  }
  await audit(tx,user,'order.'+action,id,{version:input.version});
  return {ok:true};
}

export async function planToday(tx,user,id,config,now,version,{activeOnly=false}={}){
  const {today,minute}=calendar(config,now);
  const order=await one(tx,`SELECT o.*,o.date::text,o.early_delivery_date::text
    FROM orders o JOIN customers c ON c.id=o.customer_id
    WHERE o.id=$1 AND o.origin='office' AND c.team_id=$2`,[id,user.team_id]);
  ensure(order,'Заказ не найден',404);
  ensure(version===undefined||order.version===version,'Заказ уже изменился. Обновите список');
  if(activeOnly){
    ensure(order.date===today&&order.status==='assigned','В текущий рейс можно перенести назначенный заказ на сегодня');
  }else{
    ensure(order.date>=today&&order.status==='pending'&&order.can_deliver_today&&order.early_delivery_date===today,
      'У заказа нет действующего согласия на доставку сегодня');
  }
  const moved=order.date!==today;
  const window_start=moved?order.early_window_start??order.window_start:order.window_start;
  const window_end=moved?order.early_window_end??order.window_end:order.window_end;
  if(window_end<=minute)return {id,assigned:0,date:order.date,reason:'Окно приёма на сегодня уже закончилось'};
  const day=await dayView(tx,user,today,config,now,{includeCustomers:false});
  const source=activeOnly?day.trips.find(t=>t.id===order.trip_id):null;
  if(activeOnly)ensure(source?.status==='planned','Перенос доступен для заказа из запланированного рейса');
  const items=await rows(tx,'SELECT * FROM order_items WHERE order_id=$1',[id]);
  const locations=await currentLocations(tx,user,today,now);
  const trips=await routeTrips(tx,day.trips,day.orders.filter(o=>!source||o.id!==id),locations);
  const result=planOrders({orders:[{...order,window_start,window_end,items}],shifts:day.shifts,
    trips:trips.filter(t=>t.id!==source?.id||t.stops.length),settings:config.routing,nowMin:minute,
    allowActive:true,smart:true,sameDay:true,activeOnly});
  const [picked]=result.suggestions;
  if(!picked)return {id,assigned:0,date:order.date,reason:result.unassigned[0]?.reason||'Подходящего рейса нет'};
  if(moved)await tx.query('UPDATE orders SET date=$1,window_start=$2,window_end=$3,original_delivery=$4 WHERE id=$5',
    [today,window_start,window_end,{date:order.date,window_start:order.window_start,window_end:order.window_end},id]);
  await persistPlans(tx,day.trips,result.trips,config);
  const destination=day.shifts.find(s=>s.id===picked.shift_id);
  if(source){
    await rebuildAfterRemoval(tx,source.shift_id,source.id,config,now);
    await audit(tx,user,'order.reassigned',id,{from_shift:source.shift_id,to_shift:picked.shift_id,version:order.version});
    const former=day.shifts.find(s=>s.id===source.shift_id);
    if(former.driver_id!==destination.driver_id)await notifyDriver(tx,user,former.driver_id,id,today,order.version+1,'removed');
  }else await audit(tx,user,'order.assigned',id,{to_shift:picked.shift_id});
  await notifyDriver(tx,user,destination.driver_id,id,today,order.version+1,'assigned');
  if(moved)await audit(tx,user,'order.brought_forward',id,{original_date:order.date,date:today});
  return {id,date:today,assigned:1,moved,version:order.version+1,driver_name:destination.driver_name,
    trip_number:picked.trip_number,eta:picked.eta};
}

export async function bringForward(tx,user,id,input,config,now){
  const result=await planToday(tx,user,id,config,now,input.version);
  ensure(result.assigned===1,result.reason);
  return result;
}

export async function moveIntoActiveTrip(tx,user,id,input,config,now){
  const result=await planToday(tx,user,id,config,now,input.version,{activeOnly:true});
  ensure(result.assigned===1,result.reason);
  return result;
}

export async function keepOriginalDelivery(tx,user,id,input,config,now){
  const order=await one(tx,`SELECT o.version,o.status,o.date::text AS date,o.original_delivery,
    t.id AS trip_id,t.shift_id,t.status AS trip_status
    FROM orders o JOIN customers c ON c.id=o.customer_id JOIN trips t ON t.id=o.trip_id
    JOIN shifts s ON s.id=t.shift_id
    WHERE o.id=$1 AND c.team_id=$2 AND s.driver_id=$3 AND o.origin='office'`,[id,user.team_id,user.id]);
  ensure(order,'Заказ не найден',404);
  ensure(input.version===order.version,'Заказ уже изменился. Обновите список');
  const {today}=calendar(config,now);
  const original=order.original_delivery;
  ensure(order.status==='assigned'&&['planned','active'].includes(order.trip_status)&&order.date===today&&
    original?.date>today&&original.window_start!=null&&original.window_end!=null,
    'Заказ нельзя вернуть на исходную дату. Уточните окно доставки у оператора.');
  await tx.query(`UPDATE orders SET date=$2,window_start=$3,window_end=$4,status='pending',
    can_deliver_today=false,early_delivery_date=NULL,early_window_start=NULL,early_window_end=NULL,
    original_delivery=NULL,trip_id=NULL,position=NULL,eta=NULL,arrived_at=NULL,reason=NULL,load_deferred=false,version=version+1
    WHERE id=$1`,[id,original.date,original.window_start,original.window_end]);
  await tx.query('DELETE FROM driver_order_updates WHERE driver_id=$1 AND order_id=$2',[user.id,id]);
  await rebuildAfterRemoval(tx,order.shift_id,order.trip_id,config,now,order.trip_status==='active');
  await audit(tx,user,'order.kept_original_delivery',id,{from:today,date:original.date});
  return {ok:true,date:original.date};
}
