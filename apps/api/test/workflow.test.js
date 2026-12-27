import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { createApp } from '../src/app.js';
import { calendar, configuration } from '../src/config.js';
import { database } from '../src/db.js';
import { seed } from '../src/seed.js';

const config = { ...configuration(), timezone: 'Europe/Moscow', address: '', lat: null, lon: null };
const password = 'fixture-password-19';
const accounts = {};
const placeQueries = [];
const roadQueries = [];
let db, server, origin, today, tomorrow, now, seededCounts;

// Фактическая дата тестового сида привязана к дню инициализации. Часы API управляемы.
function localTime(time) {
  return new Date(`${today}T${time}:00+03:00`);
}

async function http(method, path, user, body, key) {
  const headers = {};
  if (user) headers.Authorization = 'Bearer ' + accounts[user].token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (key) headers['Idempotency-Key'] = key;
  return fetch(origin + '/api' + path, { method, headers, body: JSON.stringify(body) });
}

async function success(response) {
  const res = await response;
  const body = await res.json();
  assert.ok(res.ok, `HTTP ${res.status} (${res.url}): ${JSON.stringify(body)}`);
  return body;
}

const day = (user, date = today) => success(http('GET', '/day?date=' + date, user));
const post = (user, path, body, key = randomUUID()) => success(http('POST', path, user, body, key));
const execute = (query, params) => db.transaction(async tx => (await tx.query(query, params)).rows);

const inspectSeed = () => execute(`SELECT
  (SELECT count(*)::int FROM accounts) AS accounts,
  (SELECT count(*)::int FROM vehicles) AS vehicles,
  (SELECT count(*)::int FROM shifts) AS shifts,
  (SELECT count(*)::int FROM customers) AS customers,
  (SELECT count(*)::int FROM orders) AS orders`);

before(async () => {
  db = await database(process.env.TEST_DATABASE_URL ? { url: process.env.TEST_DATABASE_URL } : { memory: true });
  await seed(db, config, password);
  seededCounts = await inspectSeed();
  ({ today, tomorrow } = calendar(config));
  now = localTime('12:00');
  server = createApp({ db, config:{...config,geocoder:{...config.geocoder,enabled:true,minIntervalMs:0},roadRouter:{...config.roadRouter,enabled:true}}, clock: () => now,
    roadFetch:async url=>{
      const coordinates=decodeURIComponent(url.pathname.split('/').at(-1)).split(';').map(s=>s.split(',').map(Number));
      if(url.pathname.includes('/table/v1/')){
        const points=coordinates.map(location=>({location}));
        return Response.json({code:'Ok',sources:points,destinations:points,
          durations:coordinates.map((_,from)=>coordinates.map((_,to)=>from===to?0:300))});
      }
      roadQueries.push(coordinates);
      const legs=coordinates.slice(1).map(()=>({distance:100,duration:30}));
      return Response.json({code:'Ok',waypoints:coordinates.map(location=>({location})),routes:[{distance:legs.length*100,
        duration:legs.length*30,legs,geometry:{type:'LineString',coordinates}}]});
    },
    placeFetch:async url=>{
      placeQueries.push([...url.searchParams]);
      if(url.searchParams.get('q')==='Москва, Учебная улица, 19')return Response.json({features:[
        {geometry:{type:'Point',coordinates:[37.61,55.72]},properties:{city:'Москва',street:'Учебная улица',housenumber:'19'}},
        {geometry:{type:'Point',coordinates:[37.62,55.73]},properties:{city:'Москва',street:'Учебная улица',housenumber:'1'}},
      ]});
      return Response.json({features:[{geometry:{type:'Point',coordinates:[20,10]},properties:{name:'Учебная улица'}}]});
    },
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  for (const login of ['operator', 'dispatcher', 'driver1', 'driver2', 'manager']) {
    accounts[login] = await success(http('POST', '/login', null,
      { email: login + '@farvater.test', password }));
  }
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  if (db) await db.close();
});

function details(date = today) {
  return {
    name: 'Тестовая точка', phone: '+70000000009', address: 'Учебный проезд, 19', address_verified: true,
    date, window_start: 600, window_end: 1080, water: 3, new_shells: 1, water_price: 19999,
    payment_method: 'cash', category: 'retail',
  };
}

const deliveryAccess = {
  alt_phone:'+7 (000) 000-12-34', entrance:'Со двора', unit:'Офис 12А', intercom:'Ключ 42',
  access_instructions:'Охрана встречает у северных ворот', paid_entry:true,parking_minutes:6,has_cart:true,
};

test('Самостоятельный выезд открывает смену на знакомой машине, учитывает продажи и повтор запроса', async()=>{
  const saved=now;
  try{
    now=new Date(localTime('12:00').getTime()+130*86400000);
    const {today:date}=calendar(config,now);
    const initial=await day('driver1',date);
    assert.equal(initial.shifts.length,0);
    const product=initial.products[0];
    const load={actual_start:720,water:6,items:[{product_id:product.id,water:6}],has_loader:false};
    const path='/trips/start-unassigned',key=randomUUID();
    assert.equal((await http('POST',path,'operator',load,key)).status,403);
    const [trip,retry]=await Promise.all([post('driver1',path,load,key),post('driver1',path,load,key)]);
    assert.deepEqual(trip,retry);
    assert.equal((await http('POST',path,'driver1',load,randomUUID())).status,409);
    const sale=await post('driver1',`/trips/${trip.id}/sale`,{
      new_customer:{name:'Выездной покупатель',phone:'+70000001230',address:'Новая улица, 21',category:'retail'},
      product_id:product.id,water:2,new_shells:0,water_price:40000,payment_method:'cash',empty:2,paid:true});
    const afterSale=await day('driver1',date);
    assert.equal(afterSale.trips.length,1);
    assert.equal(afterSale.trips[0].water_left,4);
    assert.equal(afterSale.orders.find(order=>order.id===sale.id).address,'Новая улица, 21');
    await post('driver1',`/trips/${trip.id}/return`,{actual_return:750});
    const report=await post('driver1',`/shifts/${trip.shift_id}/settle`,
      {water:4,items:[{product_id:product.id,water:4}],empty:2,cash:80000,bank:0,loader_minutes:0});
    assert.equal(report.matched,true);
  }finally{now=saved;}
});

test('Живой путь обрезается по движению, перестраивается при отклонении и меняет следующую цель', async()=>{
  const saved=now;
  try{
    now=new Date(localTime('12:00').getTime()+129*86400000);
    const {today:date}=calendar(config,now);
    const {vehicles}=await success(http('GET','/resources','operator'));
    const shift=await post('operator','/shifts',{date,driver_id:accounts.driver1.user.id,
      vehicle_id:vehicles[0].id,start_min:500,end_min:1200});
    await post('driver1',`/shifts/${shift.id}/confirm`,{});
    for(const [index,lon] of [37.62,37.63,37.64].entries()){
      const order=await post('operator','/orders',{...details(date),latitude:index===2?null:55.75,longitude:index===2?null:lon,
        address:index===0?'Москва, Касимовская улица, 13, подъезд 3, кв. 109, этаж 4-й, домофон 130К4854':'Москва, Варшавское шоссе, 23'});
      assert.equal((await post('operator','/plan',{date,order_id:order.id,shift_id:shift.id})).assigned,1);
    }
    const snapshot=await day('driver1',date);
    const trip=snapshot.trips[0];
    const planned=snapshot.orders.sort((a,b)=>a.position-b.position);
    const first=planned[0],second=planned[1];
    const mixed=snapshot.orders.find(order=>order.address.includes('Касимовская'));
    assert.deepEqual([mixed.address,mixed.entrance,mixed.unit,mixed.floor,mixed.intercom],
      ['Москва, Касимовская улица, 13','3','109',4,'130К4854']);
    await post('driver1',`/trips/${trip.id}/start`,{actual_start:720,water:9});
    const path=`/trips/${trip.id}/navigation`;
    const read=(user='driver1')=>success(http('GET',path,user));
    const loc=async(lat,lon)=>{
      now=new Date(+now+10_000);
      await post('driver1',`/trips/${trip.id}/location`,{lat,lon,accuracy:8,bearing:90,observed_at:now.toISOString()});
    };
    assert.equal((await http('GET',path,'driver2')).status,404);
    assert.equal((await read()).status,'waiting_location');
    const staticRoute=await success(http('GET',`/road-routes/trip/${trip.id}`,'operator'));
    assert.equal(staticRoute.status,'partial');
    assert.deepEqual(staticRoute.legs.map(leg=>[leg.from_id,leg.to_id]),[[String(first.id),String(second.id)]]);
    const count=roadQueries.length;
    const origin=first.longitude-.01;
    await loc(55.75,origin);
    const original=await read();
    assert.equal(original.status,'ready');
    assert.equal(original.target.id,String(first.id));
    assert.deepEqual(original.geometry.coordinates[0],[origin,55.75]);
    await loc(55.75,origin+.002);
    const moving=await read('operator');
    assert.ok(Math.abs(moving.geometry.coordinates[0][0]-(origin+.002))<1e-8);
    assert.equal(roadQueries.length,count+1);
    await loc(55.76,origin+.002);
    const rerouted=await read();
    assert.equal(roadQueries.length,count+2);
    assert.deepEqual(rerouted.geometry.coordinates[0],[origin+.002,55.76]);
    const latest=(await day('driver1',date)).orders.find(order=>order.id===first.id);
    await post('driver1',`/orders/${first.id}/arrive`,{version:latest.version});
    assert.equal((await read()).status,'arrived');
    const arrived=(await day('driver1',date)).orders.find(order=>order.id===first.id);
    await post('driver1',`/orders/${first.id}/deliver`,{version:arrived.version,empty:0,paid:true});
    const next=await read();
    assert.equal(next.target.id,String(second.id));
    assert.equal(next.status,'ready');
    assert.deepEqual(next.geometry.coordinates.at(-1),[second.longitude,second.latitude]);
    now=new Date(+now+46_000);
    assert.equal((await read()).status,'waiting_location');
  }finally{now=saved;}
});

test('Фактический выезд и возврат пересчитывают ETA, отметка прибытия доступна только своему водителю', async()=>{
  const saved=now;
  try {
    now=new Date(localTime('07:00').getTime()+16*86400000);
    const {today:date}=calendar(config,now);
    const {vehicles}=await success(http('GET','/resources','dispatcher'));
    const shift=await post('dispatcher','/shifts',{date,driver_id:accounts.driver1.user.id,
      vehicle_id:vehicles[0].id,start_min:480,end_min:1250});
    await post('driver1','/shifts/'+shift.id+'/confirm',{});
    for(const water of [90,80]){
      const order=await post('operator','/orders',{...details(date),water,window_start:480,window_end:1220});
      assert.equal((await post('dispatcher','/plan',{date,order_id:order.id,shift_id:shift.id})).assigned,1);
    }
    const view=()=>day('driver1',date);
    const original=await view();
    const [first,second]=original.trips;
    const point=(snapshot,trip)=>snapshot.orders.find(order=>order.trip_id===trip.id);
    const arrival='/orders/'+point(original,first).id+'/arrive';
    assert.equal((await http('POST',arrival,'driver1',{version:point(original,first).version},randomUUID())).status,409);
    await post('driver1','/trips/'+first.id+'/start',{actual_start:600,water:first.planned_water});
    const departed=await view();
    const nextDelivery='/trips/'+first.id+'/next-delivery';
    assert.equal((await http('GET',nextDelivery,'operator')).status,403);
    assert.equal((await http('GET',nextDelivery,'driver2')).status,404);
    assert.match((await success(http('GET',nextDelivery,'driver1'))).reason,/координаты/);
    let stop=point(departed,first);
    assert.ok(stop.eta>point(original,first).eta);
    assert.ok(point(departed,second).eta>point(original,second).eta);
    now=new Date(now.getTime()+210*60000);
    await execute('UPDATE trips SET base_lat=55.7,base_lon=37.6 WHERE shift_id=$1',[shift.id]);
    await execute('UPDATE orders SET latitude=55.7+position/100.0,longitude=37.61 WHERE trip_id=ANY($1)',[[first.id,second.id]]);
    await post('driver1','/trips/'+first.id+'/location',{lat:55.71,lon:37.62,accuracy:25,bearing:null,observed_at:now.toISOString()});
    const suggested=await success(http('GET',nextDelivery,'driver1'));
    assert.deepEqual([suggested.status,suggested.order_id,suggested.minutes,suggested.origin,suggested.estimated],
      ['ready',stop.id,5,'live',false]);
    const position={lat:55.721,lon:37.621,accuracy:12};
    const map=await post('driver1',nextDelivery,{position,include_road:true});
    assert.deepEqual(map.origin_point,{lat:position.lat,lon:position.lon});
    assert.deepEqual(map.remaining.map(p=>p.order_id),[stop.id]);
    assert.deepEqual(map.road.legs.map(l=>[l.from_id,l.to_id]),[['origin',String(stop.id)],[String(stop.id),'base']]);
    assert.deepEqual(map.road.geometry.coordinates[0],[position.lon,position.lat]);
    const key=randomUUID();
    assert.equal((await http('POST',arrival,'driver2',{version:stop.version},key)).status,404);
    await post('driver1',arrival,{version:stop.version},key);
    await post('driver1',arrival,{version:stop.version},key);
    stop=point(await view(),first);
    assert.equal(new Date(stop.arrived_at).toISOString(),now.toISOString());
    assert.match((await success(http('GET',nextDelivery,'driver1'))).reason,/прибытие/);
    await post('driver1',arrival,{version:stop.version});
    assert.equal((await execute("SELECT count(*)::int AS total FROM audit WHERE event='order.arrived' AND entity_id=$1",[stop.id]))[0].total,1);
    await post('driver1','/orders/'+stop.id+'/deliver',{version:stop.version,empty:0,paid:true});
    await post('driver1','/trips/'+first.id+'/return',{actual_return:900});
    assert.ok(point(await view(),second).eta>=935);
  } finally { now=saved; }
});

test('Экспедитор выбирает первую точку до выезда и в пути, частичная геопривязка сохраняет подсказку',async()=>{
  const initial=now;
  now=new Date(localTime('10:00').getTime()+111*86400000);
  const {today:date}=calendar(config,now);
  try{
    const {vehicles}=await success(http('GET','/resources','operator'));
    const shift=await post('operator','/shifts',{date,driver_id:accounts.driver1.user.id,
      vehicle_id:vehicles[0].id,start_min:480,end_min:1300});
    await post('driver1','/shifts/'+shift.id+'/confirm',{});
    const orders=[];
    for(const coordinate of [{latitude:55.71,longitude:37.61},{},{latitude:55.73,longitude:37.63}]){
      const order=await post('operator','/orders',{...details(date),...coordinate,water:3,window_end:1250});
      await post('operator','/plan',{date,order_id:order.id,shift_id:shift.id});
      orders.push(order);
    }
    const own=()=>day('driver1',date);
    const [trip]=(await own()).trips;
    await execute('UPDATE trips SET base_lat=55.7,base_lon=37.6 WHERE id=$1',[trip.id]);
    const endpoint='/trips/'+trip.id+'/route-order';
    const ordered=async user=>(await day(user,date)).orders.filter(o=>o.trip_id===trip.id).sort((a,b)=>a.position-b.position);
    const initialOrders=await ordered('driver1');
    const first=initialOrders.at(-1);
    const payload={order_id:first.id,version:first.version};
    assert.equal((await http('POST',endpoint,'driver2',payload,randomUUID())).status,404);
    assert.equal((await http('POST',endpoint,'operator',payload,randomUUID())).status,403);
    const choiceKey=randomUUID();
    await post('driver1',endpoint,payload,choiceKey);
    await post('driver1',endpoint,payload,choiceKey);
    assert.equal((await ordered('operator'))[0].id,first.id);
    await post('driver1','/trips/'+trip.id+'/start',{actual_start:600,water:9});
    await post('driver1','/trips/'+trip.id+'/location',{lat:55.74,lon:37.62,accuracy:20,bearing:null,age_ms:0});
    const before=await ordered('driver1');
    const inProgress='/trips/'+trip.id+'/next-delivery';
    const preview=await success(http('GET',inProgress,'driver1'));
    assert.equal(preview.status,'ready');
    assert.equal(preview.origin,'live');
    assert.equal(preview.estimated,true);
    assert.deepEqual(preview.missing_points.map(point=>point.id),[orders[1].id]);
    const next=before.at(-1);
    const action={order_id:next.id,version:next.version};
    await post('driver1',endpoint,action);
    assert.equal((await ordered('operator'))[0].id,next.id);
    const manual=await success(http('GET',inProgress,'driver1'));
    assert.equal(manual.order_id,next.id);
    assert.equal(manual.pinned,true);
    assert.equal((await http('POST',endpoint,'driver1',{...action,version:action.version-1},randomUUID())).status,409);
  }finally{now=initial;}
});

test('Досрочная доставка действует только в день согласия и сохраняет исходную дату при неудачном назначении',async()=>{
  const initial=now;
  now=new Date(localTime('12:00').getTime()+79*86400000);
  const {today:early,tomorrow:due}=calendar(config,now);
  try{
    for(const parking_minutes of [-1,121,1.5]){
      assert.equal((await http('POST','/orders','operator',{...details(due),parking_minutes})).status,400);
    }
    const fields={...details(due),parking_minutes:5,has_cart:true,can_deliver_today:true};
    const {id}=await post('operator','/orders',fields);
    const future=await day('dispatcher',due);
    const order=future.orders.find(o=>o.id===id);
    assert.deepEqual([order.date,order.early_delivery_date,order.can_deliver_today],[due,early,true]);
    assert.ok((await day('dispatcher',early)).early_orders.some(o=>o.id===id));
    assert.deepEqual((await day('driver1',early)).early_orders,[]);
    const bring=(user,version)=>http('POST','/orders/'+id+'/bring-forward',user,{version},randomUUID());
    assert.equal((await bring('driver1',order.version)).status,403);
    assert.equal((await bring('dispatcher',order.version)).status,409);
    assert.deepEqual((await day('dispatcher',due)).orders.find(o=>o.id===id),order);
    const {vehicles}=await success(http('GET','/resources','dispatcher'));
    const shift=await post('dispatcher','/shifts',{date:early,driver_id:accounts.driver1.user.id,vehicle_id:vehicles[0].id,start_min:600,end_min:1170});
    await post('driver1','/shifts/'+shift.id+'/confirm',{});
    assert.equal((await bring('dispatcher',order.version+1)).status,409);
    await success(bring('dispatcher',order.version));
    const moved=(await day('dispatcher',early)).orders.find(o=>o.id===id);
    assert.deepEqual([moved.status,moved.date,moved.window_start,moved.window_end,moved.parking_minutes,moved.has_cart],
      ['assigned',early,fields.window_start,fields.window_end,5,true]);
    const later=new Date(now.getTime()+2*86400000).toISOString().slice(0,10);
    const other=await post('operator','/orders',{...fields,date:later});
    now=new Date(now.getTime()+86400000);
    assert.equal((await day('dispatcher',due)).early_orders.some(o=>o.id===other.id),false);
    assert.equal((await http('POST','/orders/'+other.id+'/bring-forward','dispatcher',{version:1})).status,409);
  }finally{now=initial;}
});
test('Экспедитор видит оба окна и может доставить досрочно или вернуть заказ на плановую дату',async()=>{
  const initial=now;
  now=new Date(localTime('12:00').getTime()+96*86400000);
  const {today:date,tomorrow:due}=calendar(config,now);
  try{
    const {vehicles}=await success(http('GET','/resources','dispatcher'));
    const shift=await post('dispatcher','/shifts',{date,driver_id:accounts.driver1.user.id,
      vehicle_id:vehicles[0].id,start_min:720,end_min:1200});
    await post('driver1',`/shifts/${shift.id}/confirm`,{});
    const fields={...details(due),window_start:930,window_end:1100,water:1,new_shells:0};
    const early={can_deliver_today:true,auto_plan_today:true,early_window_start:730,early_window_end:900};
    const regular=await post('operator','/orders',fields);
    const first=await post('operator','/orders',{...fields,...early});
    const second=await post('operator','/orders',{...fields,...early});
    assert.equal(first.same_day.assigned,1);
    assert.equal(second.same_day.assigned,1);
    const before=await day('driver1',date);
    const trip=before.trips[0];
    assert.ok(!before.orders.some(o=>o.id===regular.id));
    const moved=before.orders.find(o=>o.id===first.id);
    assert.deepEqual([moved.window_start,moved.window_end,moved.original_delivery],
      [730,900,{date:due,window_start:930,window_end:1100}]);

    await post('driver1',`/trips/${trip.id}/start`,{actual_start:720,water:2});
    await post('driver1',`/orders/${moved.id}/deliver`,{version:moved.version,empty:1,paid:true});
    const snapshot=await day('driver1',date);
    const remaining=snapshot.orders.find(o=>o.id===second.id);
    const endpoint=`/orders/${remaining.id}/keep-original-delivery`;
    const key=randomUUID();
    assert.equal((await http('POST',endpoint,'driver2',{version:remaining.version},randomUUID())).status,404);
    assert.equal((await http('POST',endpoint,'driver1',{version:remaining.version-1},randomUUID())).status,409);
    const keep=()=>success(http('POST',endpoint,'driver1',{version:remaining.version},key));
    assert.deepEqual(await keep(),{ok:true,date:due});
    assert.deepEqual(await keep(),{ok:true,date:due});
    const current=await day('driver1',date);
    assert.equal(current.orders.find(o=>o.id===first.id).status,'delivered');
    assert.ok(!current.orders.some(o=>o.id===remaining.id));
    assert.equal(current.trips[0].water_left,1);
    const tomorrow=await day('dispatcher',due);
    const restored=tomorrow.orders.find(o=>o.id===second.id);
    assert.deepEqual([restored.status,restored.window_start,restored.window_end,restored.trip_id,restored.can_deliver_today],
      ['pending',930,1100,null,false]);
    assert.equal(tomorrow.orders.find(o=>o.id===regular.id).original_delivery,null);
    assert.ok(!tomorrow.orders.some(o=>o.id===first.id));
  }finally{now=initial;}
});

test('Срочный заказ использует фактический запас, переносится во второй рейс или другому водителю по окнам',async()=>{
  const initial=now;
  now=new Date(localTime('12:00').getTime()+86*86400000);
  const {today:date,tomorrow:due}=calendar(config,now);
  try{
    const {vehicles}=await success(http('GET','/resources','dispatcher'));
    const startShift=async (driver,index)=>{
      const shift=await post('dispatcher','/shifts',{date,driver_id:accounts[driver].user.id,vehicle_id:vehicles[index].id,
        start_min:720,end_min:1200});
      await post(driver,'/shifts/'+shift.id+'/confirm',{});
      return shift;
    };
    const first=await startShift('driver1',0);
    const regular={...details(date),window_start:720,window_end:760,new_shells:0};
    const original=await post('operator','/orders',regular);
    await post('dispatcher','/plan',{date,order_id:original.id,shift_id:first.id});
    const active=(await day('driver1',date)).trips[0];
    await post('driver1','/trips/'+active.id+'/start',{actual_start:720,water:9});
    const find=async(id,dayDate=date)=>(await day('dispatcher',dayDate)).orders.find(o=>o.id===id);
    const before=await find(original.id);
    const consent={can_deliver_today:true,auto_plan_today:true};
    const urgent=await post('operator','/orders',{...regular,...consent,water:2,window_start:760,window_end:825});
    assert.equal(urgent.same_day.trip_number,1);
    assert.equal((await find(urgent.id)).trip_id,active.id);
    assert.equal((await find(original.id)).eta,before.eta);
    assert.ok((await day('driver1',date)).order_updates.some(o=>o.order_id===urgent.id&&o.kind==='assigned'));

    const future={...regular,...consent,date:due,water:5,window_start:1030,window_end:1150,early_window_start:825,early_window_end:945};
    const extra=await post('operator','/orders',future);
    assert.equal(extra.same_day.trip_number,2);
    const planned=await find(extra.id);
    assert.deepEqual([planned.date,planned.window_start,planned.window_end],[date,825,945]);
    assert.equal((await http('POST','/orders/'+extra.id+'/active-trip','operator',{version:planned.version})).status,409);
    assert.deepEqual(await find(extra.id),planned);
    const reduced=await success(http('PATCH','/orders/'+extra.id,'operator',{...regular,window_start:825,window_end:945,water:2,
      customer_id:planned.customer_id,version:planned.version,keep_assignment:true}));
    const moved=await post('operator','/orders/'+extra.id+'/active-trip',{version:reduced.version});
    assert.equal(moved.trip_number,1);
    assert.equal((await find(extra.id)).trip_id,active.id);
    assert.equal((await day('driver1',date)).trips.length,1);

    await startShift('driver2',1);
    const tight=await post('operator','/orders',{...regular,...consent,water:1,window_end:746});
    assert.equal((await day('driver2',date)).orders[0].id,tight.id);
    assert.equal((await find(original.id)).eta,before.eta);
    const later=await post('operator','/orders',{...future,early_window_start:500,early_window_end:600});
    assert.equal(later.same_day.assigned,0);
    assert.deepEqual([(await find(later.id,due)).window_start,(await find(later.id,due)).window_end],[1030,1150]);
  }finally{now=initial;}
});

test('Срочное назначение сохраняет факты рейса и атомарно конкурирует с продажей последней свободной бутыли',async()=>{
  const initial=now;
  now=new Date(localTime('12:00').getTime()+60*86400000);
  const {today:date}=calendar(config,now);
  try{
    const {vehicles}=await success(http('GET','/resources','dispatcher'));
    const {id:shift_id}=await post('dispatcher','/shifts',{date,vehicle_id:vehicles[0].id,driver_id:accounts.driver1.user.id,
      start_min:600,end_min:1080,has_loader:false});
    await post('driver1',`/shifts/${shift_id}/confirm`,{});
    const create=(fields={})=>post('operator','/orders',{...details(date),water:1,new_shells:0,...fields});
    const a=await create({window_end:835}),b=await create({window_end:860}),late=await create({window_start:900});
    await post('dispatcher','/plan',{date});
    const start=await day('driver1',date),trip=start.trips[0];
    const lookup=(snapshot,id)=>snapshot.orders.find(o=>o.id===id);
    await post('driver1',`/trips/${trip.id}/start`,{actual_start:720,water:4});
    await post('driver1',`/orders/${a.id}/deliver`,{version:lookup(start,a.id).version,empty:1,paid:true});
    await post('driver1',`/orders/${b.id}/fail`,{version:lookup(start,b.id).version,reason:'Закрыто'});
    const afterOutcomes=await day('driver1',date);
    const urgent=await create({window_end:780});
    const assign=id=>http('POST','/plan','dispatcher',{date,shift_id,order_id:id},randomUUID());
    assert.equal((await success(assign(urgent.id))).assigned,1);
    const inserted=await day('driver1',date);
    assert.equal(lookup(inserted,urgent.id).trip_id,trip.id);
    assert.ok(lookup(inserted,urgent.id).position<lookup(inserted,late.id).position);
    for(const id of [a.id,b.id])assert.deepEqual(lookup(inserted,id),lookup(afterOutcomes,id));
    let balances=inserted.trips[0].stock_items[0];
    assert.deepEqual([balances.water_left,balances.reserved_water],[3,2]);
    const final=await create({window_end:780});
    const sale={customer_order_id:a.id,water:1,water_price:19000,new_shells:0,empty:0,paid:true,payment_method:'cash'};
    const [selling,allocation]=await Promise.all([http('POST',`/trips/${trip.id}/sale`,'driver1',sale,randomUUID()),assign(final.id)]);
    const allocationResult=await success(allocation);
    assert.ok([200,409].includes(selling.status));
    assert.equal(allocationResult.assigned+(selling.ok?1:0),1);
    const settled=await day('dispatcher',date);
    assert.equal(settled.trips.length,1);
    balances=settled.trips[0].stock_items[0];
    assert.equal(balances.water_left,balances.reserved_water);
    assert.equal(lookup(settled,final.id).status,selling.ok?'pending':'assigned');
    for(const id of [a.id,b.id])assert.deepEqual(lookup(settled,id),lookup(afterOutcomes,id));
  }finally{now=initial;}
});
test('Умный подбор учитывает свежую геопозицию и проверяет запас заново при подтверждении',async()=>{
  const saved=now;
  now=new Date(localTime('12:00').getTime()+99*86400000);
  const {today:date}=calendar(config,now);
  const preference=enabled=>success(http('PATCH','/routing-preferences','operator',{enabled}));
  const preview=(role='operator')=>http('GET','/plan-suggestions?date='+date,role);
  try{
    const {vehicles}=await success(http('GET','/resources','operator'));
    const crews=[];
    const create=fields=>post('operator','/orders',{...details(date),water:1,new_shells:0,
      latitude:55.55,longitude:37.55,window_end:840,...fields});
    for(const [index,driver] of ['driver1','driver2'].entries()){
      const {id:shift}=await post('operator','/shifts',{date,vehicle_id:vehicles[index].id,driver_id:accounts[driver].user.id,
        start_min:600,end_min:870,has_loader:false});
      await post(driver,`/shifts/${shift}/confirm`,{});
      const {id:stop}=await create({latitude:55.56});
      await post('operator','/plan',{date,order_id:stop,shift_id:shift});
      const [trip]=(await day(driver,date)).trips;
      await post(driver,`/trips/${trip.id}/start`,{actual_start:720,water:2});
      crews.push({shift,trip:trip.id,driver,stop});
    }
    const location=(crew,lat,accuracy=12)=>post(crew.driver,`/trips/${crew.trip}/location`,{
      lat,lon:37.55,accuracy,bearing:null,observed_at:now.toISOString()});
    await location(crews[0],55.62);
    await location(crews[1],55.55);
    const {id}=await create({});
    assert.deepEqual(await success(preview()),{suggestions:[],unassigned:[]});
    assert.equal((await preview('driver1')).status,403);
    await preference(true);
    const pick=async()=>(await success(preview())).suggestions.find(item=>item.order_id===id);
    let suggestion=await pick();
    assert.equal(suggestion.shift_id,crews[1].shift);
    assert.equal(suggestion.uses_live_location,true);
    assert.equal((await day('operator',date)).orders.find(o=>o.id===id).status,'pending');
    now=new Date(+now+46_000);
    assert.equal((await pick()).uses_live_location,false);
    await location(crews[1],55.55,500);
    assert.equal((await pick()).uses_live_location,false);
    now=new Date(+now+1000);
    await location(crews[1],55.55);
    suggestion=await pick();
    const confirm=item=>http('POST','/plan','operator',{date,order_id:id,shift_id:item.shift_id,
      version:item.version,suggested_trip:item.trip_number},randomUUID());
    await post('driver2',`/trips/${crews[1].trip}/sale`,{customer_order_id:crews[1].stop,water:1,water_price:19000,
      new_shells:0,empty:0,paid:true,payment_method:'cash'});
    assert.equal((await confirm(suggestion)).status,409);
    assert.equal((await day('operator',date)).orders.find(o=>o.id===id).status,'pending');
    await preference(false);
    assert.equal((await confirm(suggestion)).status,409);
    await preference(true);
    await location(crews[0],55.62);
    const replacement=await pick();
    assert.equal(replacement.shift_id,crews[0].shift);
    assert.equal((await success(confirm(replacement))).assigned,1);
    assert.equal((await day('operator',date)).orders.find(o=>o.id===id).trip_id,crews[0].trip);
  }finally{
    await preference(false);
    now=saved;
  }
});

test('Дорожный путь рабочего рейса доступен офису и только назначенному водителю после публикации',async()=>{
  const baseline=roadQueries.length;
  const initial=now;
  const work=new Date(localTime('12:00').getTime()+55*86400000);
  now=work;
  const {tomorrow:date}=calendar(config,now);
  try{
    const demo='/road-routes/example/demo-0';
    const publicExample=await success(http('GET',demo));
    assert.equal(publicExample.status,'ready');
    assert.equal(publicExample.has_base,true);
    assert.equal((await http('GET','/road-routes/example/unknown','operator')).status,404);
    const example=await success(http('GET',demo,'driver2'));
    assert.equal(example.status,'ready');assert.equal(example.has_base,true);
    assert.equal(example.legs[0].from_id,'base');
    assert.equal(example.legs.at(-1).to_id,'base');
    const {vehicles}=await success(http('GET','/resources','dispatcher'));
    const {id:shift_id}=await post('dispatcher','/shifts',{date,vehicle_id:vehicles[0].id,driver_id:accounts.driver1.user.id,
      start_min:600,end_min:1200,has_loader:false});
    const a=await post('operator','/orders',{...details(date),latitude:5,longitude:10});
    const b=await post('operator','/orders',{...details(date),latitude:5.002,longitude:10.01});
    for(const order of [a,b])assert.equal((await post('dispatcher','/plan',{date,order_id:order.id,shift_id})).assigned,1);
    const snapshot=await day('dispatcher',date),trip=snapshot.trips[0];
    assert.equal(snapshot.shifts[0].status,'pending');
    const calendarPath='/order-calendar?start='+date;
    const countOnDate=async user=>(await success(http('GET',calendarPath,user))).days.find(d=>d.date===date)?.count??0;
    const ownArchive=async user=>(await success(http('GET','/order-archive',user))).orders.filter(o=>o.date===date);
    assert.equal(await countOnDate('dispatcher'),2);
    assert.equal(await countOnDate('driver1'),0);
    assert.deepEqual(await ownArchive('driver1'),[]);
    const path='/road-routes/trip/'+trip.id;
    assert.equal((await http('GET',path)).status,401);
    assert.equal((await http('GET',path,'driver1')).status,403);
    assert.equal((await http('GET',path,'driver2')).status,404);
    assert.equal(roadQueries.length,baseline+1);
    const office=await success(http('GET',path,'manager'));
    assert.equal(office.status,'ready');
    const positions=snapshot.orders.sort((x,y)=>x.position-y.position);
    assert.deepEqual(office.legs.map(l=>[l.from_id,l.to_id]),[[String(positions[0].id),String(positions[1].id)]]);
    now=new Date(work.getTime()+6*3600000);
    const pending=await day('driver1',date);
    assert.equal(pending.shifts[0].status,'pending');
    assert.equal(pending.shifts[0].published,false);
    assert.deepEqual([pending.orders,pending.trips], [[],[]]);
    assert.equal((await http('GET',path,'driver1')).status,403);
    assert.equal((await http('GET',`/trips/${trip.id}/next-delivery`,'driver1')).status,404);
    assert.equal(await countOnDate('driver1'),0);
    assert.deepEqual(await ownArchive('driver1'),[]);
    await post('driver1',`/shifts/${shift_id}/confirm`,{});
    const confirmed=await day('driver1',date);
    assert.equal(confirmed.shifts[0].published,true);
    assert.deepEqual(confirmed.orders.map(o=>o.id),[a.id,b.id]);
    assert.equal(confirmed.trips[0].id,trip.id);
    assert.deepEqual(await success(http('GET',path,'driver1')),office);
    assert.equal(await countOnDate('driver1'),2);
    assert.equal(await countOnDate('driver2'),0);
    assert.deepEqual((await ownArchive('driver1')).map(o=>o.id),[b.id,a.id]);
    assert.deepEqual(await ownArchive('driver2'),[]);
    assert.equal(roadQueries.length,baseline+2);
  }finally{now=initial;}
});
test('Адресный поиск доступен офису по запросу, передаёт Photon только адрес и размер выдачи',async()=>{
  const observed=placeQueries.length;
  const endpoint='/places?q='+encodeURIComponent('Учебная улица');
  assert.equal((await http('GET',endpoint)).status,401);
  assert.equal((await http('GET',endpoint,'driver1')).status,403);
  assert.equal((await http('GET','/places?q=ab','operator')).status,400);
  assert.equal((await http('GET','/places?q='+'a'.repeat(201),'dispatcher')).status,400);
  for(const query of ['Учебная ул., 5, +7 (000) 000-00-00','Учебный проезд, 1, домофон: 123']){
    assert.equal((await http('GET','/places?q='+encodeURIComponent(query),'operator')).status,400);
  }
  assert.equal(placeQueries.length,observed);
  const result=await success(http('GET',endpoint+'&phone=70000000&intercom=1234','operator'));
  assert.deepEqual(result,{places:[{label:'Учебная улица',lat:10,lon:20}]});
  assert.deepEqual(await success(http('GET',endpoint,'dispatcher')),result);
  assert.deepEqual(await success(http('GET',endpoint,'manager')),result);
  assert.deepEqual(placeQueries.slice(observed),[[['q','Учебная улица'],['limit','5']]]);
});

test('Заказ экспедитора на прошедшую дату доступен ему и оператору, координаты берутся только по зданию',async()=>{
  const date=new Date(localTime('12:00').getTime()-86400000).toISOString().slice(0,10);
  const address='Москва, Учебная улица, 19, кв. 21, код: #42, +7 (000) 000-12-34';
  const before=placeQueries.length;
  const payload={...details(date),address,address_verified:false,note:'Забрать документы на производстве'};
  const created=await post('driver1','/driver-orders',payload);
  assert.deepEqual(placeQueries.slice(before),[[['q','Москва, Учебная улица, 19'],['limit','5']]]);
  for(const user of ['driver1','operator']){
    const row=(await day(user,date)).orders.find(o=>o.id===created.id);
    assert.deepEqual([row.status,row.latitude,row.longitude,row.address,row.note,row.intercom,row.unit],
      ['pending',55.72,37.61,'Москва, Учебная улица, 19',payload.note,'#42','21']);
  }
  assert.ok(!(await day('driver2',date)).orders.some(o=>o.id===created.id));
  assert.equal((await http('POST','/driver-orders','driver1',{...payload,customer_id:1},randomUUID())).status,400);
  const office=await post('operator','/orders',payload);
  assert.ok((await day('operator',date)).orders.some(o=>o.id===office.id&&o.latitude===55.72));
});
function checkAccess(order, expected = deliveryAccess) {
  assert.deepEqual(Object.fromEntries(Object.keys(expected).map(k=>[k,order[k]])),expected);
}

test('Уличная карта включена по умолчанию, автономный режим задаётся конфигурацией', async()=>{
  const previous=process.env.MAP_TILES_ENABLED;
  try{
    delete process.env.MAP_TILES_ENABLED;
    assert.equal(configuration().mapTilesEnabled,true);
    process.env.MAP_TILES_ENABLED='false';
    assert.equal(configuration().mapTilesEnabled,false);
    process.env.MAP_TILES_ENABLED='true';
    assert.equal(configuration().mapTilesEnabled,true);
    process.env.MAP_TILES_ENABLED='sometimes';
    assert.throws(configuration,/MAP_TILES_ENABLED/);
    assert.equal((await success(http('GET','/config'))).map_tiles_enabled,config.mapTilesEnabled);
  }finally{
    if(previous===undefined) delete process.env.MAP_TILES_ENABLED;
    else process.env.MAP_TILES_ENABLED=previous;
  }
});

test('Координаты привязаны к адресу: проверка пары, сохранение из старой формы, сброс и явная замена', async()=>{
  const customer=(await day('operator')).customers[0];
  const input={...details(),customer_id:customer.id};
  for(const point of [{latitude:0}, {longitude:0}, {latitude:null}, {latitude:null,longitude:20},
    {latitude:90.01,longitude:0},{latitude:0,longitude:-180.01},{latitude:'0',longitude:'0'}]){
    assert.equal((await http('POST','/orders','operator',{...input,...point})).status,400);
  }
  const {id}=await post('operator','/orders',{...input,latitude:0,longitude:-180});
  const read=async()=>(await day('operator')).orders.find(o=>o.id===id);
  const point=order=>[order.latitude,order.longitude];
  const save=async payload=>{
    const {version}=await read();
    return success(http('PATCH','/orders/'+id,'operator',{...input,...payload,version},randomUUID()));
  };
  assert.deepEqual(point(await read()),[0,-180]);
  await assert.rejects(execute('UPDATE orders SET latitude=NULL WHERE id=$1',[id]),error=>error.code==='23514');
  await assert.rejects(execute('UPDATE orders SET longitude=181 WHERE id=$1',[id]),error=>error.code==='23514');
  await save({note:'Уточнили детали'});
  assert.deepEqual(point(await read()),[0,-180]);
  const history=await success(http('GET',`/customers/${customer.id}/history`,'operator'));
  assert.deepEqual(point(history.orders.find(o=>o.id===id)),[0,-180]);
  await save({address:'Тестовый адрес после уточнения'});
  assert.deepEqual(point(await read()),[null,null]);
  await save({address:'Тестовая точка у ворот',latitude:90,longitude:180});
  assert.deepEqual(point(await read()),[90,180]);
  await save({address:'Тестовая точка у ворот',latitude:null,longitude:null});
  assert.deepEqual(point(await read()),[null,null]);
});

test('Контакты и инструкции точки сохраняются в заказе и истории; старый PATCH не затирает поля', async()=>{
  const customer=(await day('operator')).customers[0];
  const input={...details(),customer_id:customer.id};
  for(const invalid of [{alt_phone:'(---) --'}, {alt_phone:'+7000000x'}, {alt_phone:'1'.repeat(16)},
    {entrance:'а'.repeat(41)}, {unit:'а'.repeat(41)}, {intercom:'0'.repeat(81)},
    {access_instructions:'а'.repeat(1001)}, {paid_entry:'да'}]){
    assert.equal((await http('POST','/orders','operator',{...input,...invalid})).status,400);
  }
  const {id}=await post('operator','/orders',{...input,...deliveryAccess});
  const read=async()=>(await day('operator')).orders.find(o=>o.id===id);
  const original=await read();
  checkAccess(original);
  const path='/orders/'+id;
  const oldClient=await success(http('PATCH',path,'operator',{...input,version:original.version,note:'Старая форма'},randomUUID()));
  assert.equal(oldClient.changed,true);
  checkAccess(await read());
  const history=await success(http('GET',`/customers/${customer.id}/history`,'operator'));
  checkAccess(history.orders.find(o=>o.id===id));
  const cleared={...deliveryAccess,alt_phone:'',intercom:'',paid_entry:false};
  await success(http('PATCH',path,'operator',{...input,version:oldClient.version,alt_phone:'',intercom:'',paid_entry:false},randomUUID()));
  checkAccess(await read(),cleared);
});

test('Правка заказа сохраняет архивную цену, возвращает изменённую точку в очередь и защищает рейс после выезда',async()=>{
  const initialTime=now;
  now=new Date(localTime('12:00').getTime()+32*86400000);
  const {today:date}=calendar(config,now);
  try{
    const brand=await post('manager','/products',{name:'Историческая вода для проверки правки',water_price:22345});
    const customer=(await day('operator',date)).customers[0];
    const {vehicles}=await success(http('GET','/resources','dispatcher'));
    const {id:shift_id}=await post('dispatcher','/shifts',{date,vehicle_id:vehicles[0].id,driver_id:accounts.driver1.user.id,
      start_min:600,end_min:1200,has_loader:false});
    await post('driver1',`/shifts/${shift_id}/confirm`,{});
    const base={...details(date),customer_id:customer.id,name:customer.name,phone:customer.phone,address:customer.address};
    const archived={product_id:brand.id,water:2,water_price:21234};
    const first=await post('operator','/orders',{...base,items:[archived]});
    const second=await post('operator','/orders',{...base,items:[{product_id:1,water:1,water_price:22222}]});
    for(const order of [first,second]) await post('dispatcher','/plan',{date,order_id:order.id,shift_id});
    const office=()=>day('operator',date);
    const getOrder=async id=>(await office()).orders.find(o=>o.id===id);
    const assigned=await getOrder(first.id);
    const following=await getOrder(second.id);
    assert.equal(assigned.position,1);
    await success(http('PATCH','/products/'+brand.id,'manager',{name:'Архив новой редакции',active:false,water_price:29999}));
    const path='/orders/'+first.id;
    const patch=(data,role='operator')=>http('PATCH',path,role,data,randomUUID());
    const snapshot={...base,items:[archived],version:assigned.version};
    assert.equal((await patch({...snapshot,version:undefined})).status,400);
    assert.equal((await patch(snapshot,'driver1')).status,403);
    const noop=await success(patch(snapshot));
    assert.equal(noop.version,assigned.version);
    assert.equal(noop.status,'assigned');
    assert.equal(noop.changed,false);
    assert.equal(noop.released_assignment,false);
    assert.equal((await patch({...snapshot,items:[{...archived,water:3}]})).status,409);
    assert.equal((await getOrder(first.id)).trip_id,assigned.trip_id);
    const changes={...snapshot,name:'Получатель на месте',phone:'+70000000016',address:'Уточнённый учебный проезд, 4'};
    const attempts=await Promise.all([patch({...changes,note:'Первый вход'}),patch({...changes,note:'Второй вход'})]);
    assert.deepEqual(attempts.map(r=>r.status).sort(),[200,409]);
    const edited=await success(attempts.find(r=>r.ok));
    assert.equal(edited.id,first.id);
    assert.equal(edited.version,assigned.version+1);
    assert.equal(edited.status,'pending');
    assert.equal(edited.released_assignment,true);
    assert.equal(Number(edited.total),67468);
    const after=await office();
    const pending=after.orders.find(o=>o.id===first.id);
    assert.equal(pending.trip_id,null);
    assert.equal(pending.phone,changes.phone);
    assert.equal(pending.name,changes.name);
    assert.equal(pending.items[0].name,brand.name);
    assert.equal(after.customers.find(c=>c.id===customer.id).phone,customer.phone);
    const next=after.orders.find(o=>o.id===second.id);
    assert.equal(next.position,1);
    assert.ok(next.eta<following.eta);
    assert.equal(after.trips[0].planned_water,1);
    assert.equal(after.orders.length,2);
    const replaced=await success(patch({...changes,version:edited.version,items:[{product_id:1,water:4,water_price:13333}]}));
    assert.equal(replaced.released_assignment,false);
    assert.equal(Number(replaced.total),78332);
    assert.deepEqual((await getOrder(first.id)).items.map(i=>[i.product_id,i.water]),[[1,4]]);
    await post('driver1',`/trips/${next.trip_id}/start`,{actual_start:720,water:1});
    assert.equal((await http('PATCH','/orders/'+next.id,'dispatcher',{...base,version:next.version,note:'После выезда'})).status,409);
    await post('operator',path+'/cancel',{version:replaced.version});
    const cancelled=await getOrder(first.id);
    assert.equal((await patch({...changes,version:cancelled.version})).status,409);
  }finally{
    now=initialTime;
  }
});

test('Миграции и сид создают две машины; повторный сид сохраняет существующие данные', async () => {
  assert.equal((await execute('SELECT name FROM migrations')).filter(x => x.name === '001_core.sql').length, 1);
  const initial = await inspectSeed();
  await seed(db, config, password);
  assert.deepEqual(await inspectSeed(), initial);
  assert.deepEqual(seededCounts, [{ accounts: 5, vehicles: 2, shifts: 4, customers: 3, orders: 3 }]);
  const vehicles = await execute('SELECT capacity_kg,length_mm,body_height_mm,total_height_mm FROM vehicles ORDER BY capacity_kg');
  assert.deepEqual(vehicles, [
    { capacity_kg: 2600, length_mm: 4200, body_height_mm: 2400, total_height_mm: null },
    { capacity_kg: 3200, length_mm: 4200, body_height_mm: 2200, total_height_mm: null },
  ]);
  const publicConfig = await success(http('GET', '/config'));
  assert.equal(publicConfig.today, today);
  assert.equal(publicConfig.tomorrow, tomorrow);
  assert.equal(publicConfig.base_lat, null);
  assert.equal(publicConfig.base_lon, null);
});

test('Для действий нужны действующий токен и нужная роль', async () => {
  assert.equal((await http('GET', '/day?date=' + today)).status, 401);
  assert.equal((await http('POST', '/login', null, { email: 'operator@farvater.test', password: 'wrong' })).status, 401);
  assert.equal(accounts.driver1.user.role, 'driver');
  assert.equal(accounts.operator.user.role, 'operator');
  assert.equal((await http('POST', '/plan', 'driver1', { date: today })).status, 403);
  assert.equal((await http('POST', '/orders', 'driver1', details())).status, 403);
  assert.equal((await http('GET', '/reports.csv?date=' + today, 'driver2')).status, 403);
  accounts.extra = await success(http('POST', '/login', null, { email: 'MANAGER@FARVATER.TEST', password }));
  await post('extra', '/logout', {});
  assert.equal((await http('GET', '/day?date=' + today, 'extra')).status, 401);
});

test('Смена пароля отзывает обе сессии одного аккаунта', async () => {
  const email = 'password-check@farvater.test';
  await execute(`INSERT INTO accounts(email,name,role,password_hash)
    SELECT $1,'Проверка входа','operator',password_hash FROM accounts WHERE email='operator@farvater.test'`, [email]);
  const login = value => http('POST', '/login', null, { email, password: value });
  const next = 'new-fixture-password-20';
  accounts.browser = await success(login(password));
  accounts.handset = await success(login(password));
  assert.equal((await http('POST', '/password', 'browser', { current_password: 'invalid', new_password: next })).status, 400);
  assert.equal((await http('GET', '/me', 'handset')).status, 200);
  await post('browser', '/password', { current_password: password, new_password: next });
  for (const device of ['browser','handset']) assert.equal((await http('GET', '/me', device)).status, 401);
  assert.equal((await login(password)).status, 401);
  assert.equal((await success(login(next))).user.email, email);
});

test('Контроль окна, тары и компании; версию заказа может изменить только один запрос', async () => {
  for (const fields of [{ window_end: 550 }, { new_shells: 4 }, { payment_method: 'bank', company: ' ' },
    { phone: '------' }, { phone: '+7 (00)' }, { phone: '+1234567890123456' }]) {
    assert.equal((await http('POST', '/orders', 'operator', { ...details(), ...fields })).status, 400);
  }
  const { id, total } = await post('operator', '/orders', details());
  assert.equal(Number(total), 84997);
  const { version } = (await day('operator')).orders.find(o => o.id === id);
  const results = await Promise.all([
    http('POST', `/orders/${id}/cancel`, 'operator', { version }, randomUUID()),
    http('POST', `/orders/${id}/reschedule`, 'operator',
      { version, date: tomorrow, window_start: 601, window_end: 1035 }, randomUUID()),
  ]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
});

test('Для продажи на месте нужен номер телефона, а не только форматирующие знаки',async()=>{
  const response=await http('POST','/trips/1/sale','driver1',{
    new_customer:{name:'Учебный клиент',phone:'() () ()',address:'Тестовый адрес',category:'retail'},
    water:1,new_shells:0,water_price:35000,payment_method:'cash',paid:true,empty:0
  },randomUUID());
  assert.equal(response.status,400);
  assert.match((await response.json()).error,/телефон/);
});

test('Завтрашний маршрут скрыт до 18:00; чужие контакты и рейсы скрыты и после публикации', async () => {
  const { shifts } = await day('driver1', tomorrow);
  assert.equal(shifts.length, 1);
  const shiftId = shifts[0].id;
  await post('driver1', `/shifts/${shiftId}/confirm`, {});
  const { id } = await post('operator', '/orders', details(tomorrow));
  const result = await post('dispatcher', '/plan', { date: tomorrow, order_id: id, shift_id: shiftId });
  assert.equal(result.assigned, 1);
  try {
    now = localTime('17:59');
    const early = await day('driver1', tomorrow);
    assert.equal(early.shifts[0].published, false);
    assert.deepEqual([early.orders, early.trips, early.customers], [[], [], []]);
    now = localTime('18:00');
    const published = await day('driver1', tomorrow);
    assert.equal(published.shifts[0].published, true);
    assert.deepEqual(published.orders.map(o => o.id), [id]);
    assert.equal(published.trips.length, 1);
    const other = await day('driver2', tomorrow);
    assert.deepEqual([other.orders, other.trips, other.customers], [[], [], []]);
    assert.ok((await day('dispatcher', tomorrow)).customers.length >= 3);
    assert.ok([403, 404].includes((await http('POST', `/shifts/${shiftId}/confirm`, 'driver2', {}, randomUUID())).status));
  } finally {
    now = localTime('12:00');
  }
});

async function assignedTrip(user, inputs, loaded) {
  const { shifts } = await day(user);
  const shiftId = shifts[0].id;
  await post(user, `/shifts/${shiftId}/confirm`, {});
  for (const input of inputs) {
    const { id } = await post('operator', '/orders', { ...details(), ...input });
    const result = await post('dispatcher', '/plan', { date: today, order_id: id, shift_id: shiftId });
    assert.equal(result.assigned, 1, JSON.stringify(result));
  }
  const { trips, orders } = await day(user);
  assert.equal(trips.length, 1);
  const tripId = trips[0].id;
  const startPath = `/trips/${tripId}/start`;
  assert.equal((await http('POST', startPath, user, { actual_start: 720, water: 1 }, randomUUID())).status, 409);
  assert.equal((await http('POST', startPath, user, { actual_start: 720, water: 200 }, randomUUID())).status, 409);
  assert.equal((await day(user)).trips[0].water_left, 0);
  await post(user, startPath, { actual_start: 720, water: loaded });
  const earlyReturn = await http('POST', `/trips/${tripId}/return`, user, { actual_return: 750 }, randomUUID());
  assert.equal(earlyReturn.status, 409);
  return { shiftId, tripId, orders: orders.sort((a,b) => a.position - b.position) };
}

test('Оплаченная и неоплаченная доставки, одновременный повтор, остатки и точная сдача', async () => {
  const { shiftId, tripId, orders } = await assignedTrip('driver1', [
    {}, { category: 'wholesale', company: 'Учебный офис', payment_method: 'bank', water: 2, new_shells: 0, water_price: 12500 },
  ], 8);
  assert.equal(orders.length, 2);
  const started = (await day('driver1')).trips[0];
  assert.equal(started.actual_start, 720);
  assert.equal(started.water_left, 8);
  assert.equal((await http('POST', `/orders/${orders[0].id}/verify-address`, 'operator',
    { version: orders[0].version }, randomUUID())).status, 409);
  for (const order of orders) {
    const paid = order.payment_method === 'cash';
    const path = `/orders/${order.id}/deliver`;
    const body = { version: order.version, empty: paid ? 3 : 2, paid };
    assert.ok([403, 404].includes((await http('POST', path, 'driver2', body, randomUUID())).status));
    const key = randomUUID();
    const [first, replay] = await Promise.all([post('driver1', path, body, key), post('driver1', path, body, key)]);
    assert.deepEqual(first, replay);
    assert.equal((await http('POST', path, 'driver1', { ...body, empty: 0 }, key)).status, 409);
    assert.equal((await http('POST', path, 'driver1', body, randomUUID())).status, 409);
  }
  const completed = await day('driver1');
  assert.equal(completed.trips[0].water_left, 3);
  assert.equal(completed.trips[0].empty_collected, 5);
  assert.equal(completed.orders.filter(o => o.status === 'delivered').length, 2);
  const deliveries = await execute('SELECT order_id FROM inventory WHERE trip_id=$1 AND kind=\'delivery\' ORDER BY order_id', [tripId]);
  assert.deepEqual(deliveries.map(d => d.order_id), orders.map(o => o.id).sort((a,b) => a-b));
  await post('driver1', `/trips/${tripId}/return`, { actual_return: 800 });
  const expected = { water: 3, empty: 5, cash: 84997, bank: 0 };
  const report = await post('driver1', `/shifts/${shiftId}/settle`, { ...expected, loader_minutes: 0 });
  assert.equal(report.matched, true);
  assert.deepEqual(report.expected, expected);
  assert.deepEqual(report.actual, expected);
  assert.deepEqual(report.difference, { water: 0, empty: 0, cash: 0, bank: 0 });
  assert.equal(Number(report.unpaid), 25000);
  assert.equal(Number(report.earnings), 95000);
  assert.equal(report.delivered_stops, 2);
  assert.equal(report.delivered_water, 5);
  assert.equal(report.sold_shells, 1);
  assert.equal((await day('driver1')).shifts[0].status, 'closed');
  assert.ok((await day('manager')).reports.some(r => r.id === report.id && r.matched));
  assert.equal((await day('driver2')).reports.some(r => r.id === report.id), false);
});

test('Расхождения по деньгам, воде и таре сохраняются для проверки диспетчером и выгрузки', async () => {
  const { shiftId, tripId, orders: [order] } = await assignedTrip('driver2', [
    { water: 4, new_shells: 2, water_price: 25000, payment_method: 'bank', category: 'wholesale', company: 'Учебный банк' },
  ], 6);
  await post('driver2', `/orders/${order.id}/deliver`, { version: order.version, empty: 2, paid: true });
  await post('driver2', `/trips/${tripId}/return`, { actual_return: 820 });
  const actual = { water: 1, empty: 3, cash: 100, bank: 149990 };
  const report = await post('driver2', `/shifts/${shiftId}/settle`, { ...actual, loader_minutes: 60 });
  assert.equal(report.matched, false);
  assert.deepEqual(report.actual, actual);
  assert.deepEqual(report.expected, { water: 2, empty: 2, cash: 0, bank: 150000 });
  assert.deepEqual(report.difference, { water: -1, empty: 1, cash: 100, bank: -10 });
  assert.equal(Number(report.earnings), 42200);
  assert.equal(report.loader_minutes, 60);
  assert.equal(report.reviewed, false);
  assert.equal((await http('POST', `/reports/${report.id}/review`, 'driver2', {}, randomUUID())).status, 403);
  assert.equal((await http('POST', `/reports/${report.id}/review`, 'operator', {})).status, 403);
  await post('manager', `/reports/${report.id}/review`, {});
  const reviewed = (await day('manager')).reports.find(r => r.id === report.id);
  assert.equal(reviewed.reviewed, true);
  assert.equal(reviewed.matched, false);
  assert.deepEqual(reviewed.difference, report.difference);
  const csv = await http('GET', '/reports.csv?date=' + today, 'manager');
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  const bytes = Buffer.from(await csv.arrayBuffer());
  assert.equal(bytes.subarray(0, 3).toString('hex'), 'efbbbf');
  assert.ok(bytes.toString().includes(reviewed.driver_name));
});

test('Допродажа сохраняет резерв других точек, а недоставка переносится одним новым заказом', async () => {
  const originalTime = now;
  const workDate = calendar(config, new Date(tomorrow + 'T12:00:00+03:00')).tomorrow;
  now = new Date(workDate + 'T12:00:00+03:00');
  const nextDate = calendar(config, now).tomorrow;
  try {
    const { vehicles } = await success(http('GET', '/resources', 'dispatcher'));
    const { id: shiftId } = await post('dispatcher', '/shifts', {
      date: workDate, vehicle_id: vehicles[0].id, driver_id: accounts.driver1.user.id,
      start_min: 480, end_min: 1080, has_loader: false,
    });
    await post('driver1', `/shifts/${shiftId}/confirm`, {});
    const create = fields => post('operator', '/orders', { ...details(workDate), ...deliveryAccess, latitude:0,longitude:0,new_shells: 0, water_price: 20000, ...fields });
    const point = await create({ name: 'Учебная точка А', water: 2 });
    const missed = await create({ name: 'Учебная точка Б', water: 4 });
    const plan = await post('dispatcher', '/plan', { date: workDate });
    assert.equal(plan.assigned, 2);
    const route = await day('driver1', workDate);
    assert.equal(route.trips.length, 1);
    checkAccess(route.orders.find(o=>o.id===point.id));
    const tripId = route.trips[0].id;
    await post('driver1', `/trips/${tripId}/start`, { actual_start: 720, water: 8 });
    const version = id => route.orders.find(o => o.id === id).version;
    await post('driver1', `/orders/${point.id}/deliver`, { version: version(point.id), paid: true, empty: 2 });

    const path = `/trips/${tripId}/sale`;
    const sale = {
      customer_order_id: point.id, water: 2, new_shells: 1, water_price: 19000,
      payment_method: 'cash', company: '', paid: true, empty: 1,
    };
    assert.equal((await http('POST', path, 'driver1', { ...sale, water: 3 }, randomUUID())).status, 409);
    assert.ok([403,404].includes((await http('POST', path, 'driver2', sale, randomUUID())).status));
    assert.equal((await day('driver1', workDate)).trips[0].water_left, 6);
    const saleKey = randomUUID();
    const [sold, retry] = await Promise.all([
      post('driver1', path, sale, saleKey), post('driver1', path, sale, saleKey),
    ]);
    assert.deepEqual(retry, sold);
    const soldOrder=(await day('driver1', workDate)).orders.find(o=>o.id===sold.id);
    checkAccess(soldOrder);
    assert.deepEqual([soldOrder.latitude,soldOrder.longitude],[0,0]);
    assert.equal((await day('driver1', workDate)).trips[0].water_left, 4);

    const failure = { version: version(missed.id), reason: 'Клиент перенёс встречу' };
    await post('driver1', `/orders/${missed.id}/fail`, failure);
    const failed = (await day('operator', workDate)).orders.find(o => o.id === missed.id);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.failure_reason, failure.reason);
    await post('driver1', `/trips/${tripId}/return`, { actual_return: 810 });
    const report = await post('driver1', `/shifts/${shiftId}/settle`,
      { water: 4, empty: 3, cash: 103000, bank: 0, loader_minutes: 0 });
    assert.equal(report.matched, true);
    assert.equal(Number(report.earnings), 45000);
    assert.equal(report.delivered_water, 4);
    assert.equal(report.delivered_stops, 1);
    assert.equal(report.sold_shells, 1);

    const movePath = `/orders/${missed.id}/reschedule`;
    const move = { version: failed.version, date: nextDate, window_start: 771, window_end: 934 };
    await post('operator', movePath, move);
    const old = (await day('operator', workDate)).orders.find(o => o.id === missed.id);
    assert.equal(old.status, 'failed');
    const attempted = await http('POST', movePath, 'operator', { ...move, version: old.version }, randomUUID());
    assert.ok([200,409].includes(attempted.status));
    const renewed = (await day('operator', nextDate)).orders;
    assert.equal(renewed.length, 1);
    checkAccess(renewed[0]);
    assert.deepEqual([renewed[0].latitude,renewed[0].longitude],[0,0]);
    assert.notEqual(renewed[0].id, missed.id);
    assert.equal(renewed[0].status, 'pending');
    assert.equal(renewed[0].customer_id, old.customer_id);
    assert.equal(renewed[0].water, 4);
    assert.deepEqual([renewed[0].window_start, renewed[0].window_end], [771,934]);
  } finally {
    now = originalTime;
  }
});

test('Ручное переназначение атомарно и пересчитывает ETA, как отмена и перенос', async () => {
  const originalTime = now;
  now = new Date(localTime('12:00').getTime() + 7 * 86400000);
  const { today: date, tomorrow: next } = calendar(config, now);
  try {
    const { vehicles } = await success(http('GET', '/resources', 'dispatcher'));
    const createShift = async (driver, index, end) => {
      const { id } = await post('dispatcher', '/shifts', { date, driver_id: accounts[driver].user.id,
        vehicle_id: vehicles[index].id, start_min: 600, end_min: end, has_loader: false });
      await post(driver, `/shifts/${id}/confirm`, {});
      return id;
    };
    const source = await createShift('driver2', 1, 1320);
    const target = await createShift('driver1', 0, 1080);
    const office = () => day('dispatcher', date);
    const input = (order, shift_id) => ({ date, order_id: order.id, shift_id, version: order.version });
    for (const [i, start] of [600,600,600,600,1100].entries()) {
      const { id } = await post('operator', '/orders', {
        ...details(date), name: 'Точка ' + i, water: 1, window_start: start, window_end: start === 1100 ? 1300 : 1060,
      });
      assert.equal((await post('dispatcher', '/plan', { date, order_id: id, shift_id: source })).assigned, 1);
    }
    const before = await office();
    const [first, second, third, fourth, late] = [...before.orders].sort((a,b) => a.position-b.position);
    for (const body of [input(late, target), { ...input(first, target), version: first.version - 1 },
      { date, order_id: first.id, shift_id: target }]) {
      const rejected = await http('POST','/plan','dispatcher',body,randomUUID());
      assert.equal(rejected.status,409);
      assert.ok((await rejected.json()).error);
    }
    assert.deepEqual((await office()).orders, before.orders);
    assert.deepEqual((await office()).trips, before.trips);

    const key = randomUUID();
    await post('dispatcher', '/plan', input(first, target), key);
    await post('dispatcher', '/plan', input(first, target), key);
    const after = (await office()).orders;
    const at = (orders, point) => orders.find(o => o.id === point.id);
    assert.equal(at(after, first).shift_id, target);
    assert.equal(at(after, second).position, 1);
    assert.equal(at(after, second).eta, first.eta);
    assert.ok(at(after, second).eta < second.eta);
    assert.ok(at(after, second).version > second.version);

    await post('operator', `/orders/${second.id}/cancel`, { version: at(after, second).version });
    const afterCancel = (await office()).orders;
    assert.equal(at(afterCancel, third).position, 1);
    assert.equal(at(afterCancel, third).eta, first.eta);
    await post('operator', `/orders/${third.id}/reschedule`, {
      version: at(afterCancel, third).version, date: next, window_start: 700, window_end: 900,
    });
    const afterReschedule = (await office()).orders;
    assert.equal(at(afterReschedule, fourth).position, 1);
    assert.equal(at(afterReschedule, fourth).eta, first.eta);
    assert.equal((await day('operator',next)).orders.find(o => o.id === third.id).status,'pending');

    const moved = at(afterReschedule, first);
    await post('driver1', `/trips/${moved.trip_id}/start`, { actual_start: 720, water: 1 });
    assert.equal((await http('POST','/plan','dispatcher',input(moved, source),randomUUID())).status,409);
    assert.equal(at((await office()).orders, first).shift_id, target);

    // Заполненный второй рейс становится первым, когда от первого не остаётся точек.
    const heavy = await post('operator','/orders',{ ...details(date), water: 160, window_end: 1320 });
    assert.equal((await post('dispatcher','/plan',{ date,order_id:heavy.id,shift_id:source })).assigned,1);
    const withTwo = await office();
    const fullTripId = at(withTwo.orders,heavy).trip_id;
    assert.equal(withTwo.trips.find(t => t.id === fullTripId).number,2);
    for (const point of [fourth,late]) {
      const current = at((await office()).orders,point);
      await post('operator',`/orders/${point.id}/cancel`,{ version:current.version });
    }
    const compact = await office();
    assert.deepEqual(compact.trips.filter(t => t.shift_id === source).map(t => [t.id,t.number]), [[fullTripId,1]]);
    assert.equal(at(compact.orders,heavy).eta, first.eta);
  } finally {
    now = originalTime;
  }
});

test('Смешанный заказ резервирует бренды отдельно и выявляет пересортицу при равном общем остатке', async () => {
  const previous=now;
  try {
    now=new Date(localTime('09:00').getTime()+12*86400000);
    const {today:date}=calendar(config,now);
    const {vehicles}=await success(http('GET','/resources','dispatcher'));
    const brand=await post('manager','/products',{name:'Проверка бренда 19 л',water_price:23000});
    assert.equal((await http('POST','/products','driver1',{name:'Чужая марка',water_price:1})).status,403);
    const shift=await post('dispatcher','/shifts',{date,driver_id:accounts.driver1.user.id,vehicle_id:vehicles[0].id,start_min:480,end_min:1080});
    await post('driver1','/shifts/'+shift.id+'/confirm',{});
    const line=(product_id,water)=>({product_id,water});
    const order=await post('operator','/orders',{...details(date),water:undefined,water_price:undefined,
      items:[{...line(1,2),water_price:17000},line(brand.id,1)]});
    assert.equal(Number(order.total),82000);
    await post('dispatcher','/plan',{date,order_id:order.id,shift_id:shift.id});
    const before=await day('driver1',date);
    const trip=before.trips[0];
    const start='/trips/'+trip.id+'/start';
    assert.equal((await http('POST',start,'driver1',{actual_start:550,water:5},randomUUID())).status,400);
    assert.equal((await http('POST',start,'driver1',{actual_start:550,water:5,items:[line(1,1),line(brand.id,4)]},randomUUID())).status,409);
    await post('driver1',start,{actual_start:550,water:5,items:[line(1,2),line(brand.id,3)]});
    const sale={customer_order_id:order.id,water:1,new_shells:0,water_price:23000,payment_method:'cash',empty:0,paid:true};
    const salePath='/trips/'+trip.id+'/sale';
    assert.equal((await http('POST',salePath,'driver1',{...sale,product_id:1},randomUUID())).status,409);
    await post('driver1',salePath,{...sale,product_id:brand.id});
    await success(http('PATCH','/products/'+brand.id,'manager',{name:'Новое имя',water_price:99999,active:false}));
    const delivery=before.orders.find(o=>o.id===order.id);
    await post('driver1','/orders/'+order.id+'/deliver',{version:delivery.version,empty:2,paid:true});
    const completed=await day('driver1',date);
    const history=completed.orders.find(o=>o.id===order.id);
    assert.equal(history.items.find(i=>i.product_id===brand.id).name,'Проверка бренда 19 л');
    assert.deepEqual(completed.trips[0].stock_items.map(p=>[p.product_id,p.water_left]),[[1,0],[brand.id,1]]);
    await post('driver1','/trips/'+trip.id+'/return',{actual_return:650});
    const report=await post('driver1','/shifts/'+shift.id+'/settle',{water:1,empty:2,cash:105000,bank:0,loader_minutes:0,items:[line(1,1)]});
    assert.deepEqual(report.actual,report.expected);
    assert.equal(report.matched,false);
    assert.equal(Number(report.earnings),45000);
    assert.deepEqual(report.stock_items.map(p=>[p.product_id,p.difference]),[[1,1],[brand.id,-1]]);
    assert.match(await (await http('GET','/reports.csv?date='+date,'manager')).text(),/Новое имя · разница/);
  } finally { now=previous; }
});

test('Телефонный справочник и история по датам сохраняют корзину и доступны только офису',async()=>{
  const earlier=new Date(Date.parse(today+'T00:00:00Z')-45*86400000).toISOString().slice(0,10);
  const first=await post('operator','/orders',{...details(earlier),name:'Ёлкин и сын',phone:'+7 (999) 123-45-67',
    address:'Улица Ёлок, 4',water:2,water_price:17654,new_shells:1});
  const search=q=>success(http('GET','/customers?q='+encodeURIComponent(q),'operator'));
  const directory=await search('8 (999) 123-45-67');
  assert.equal(directory.customers.length,1);
  const customer=directory.customers[0];
  assert.equal((await search('елкИН')).customers[0].id,customer.id);
  assert.equal((await search('ЕЛОК')).customers[0].id,customer.id);
  assert.equal((await search('%')).customers.length,0);
  const repeat={...details(today),customer_id:customer.id,name:'Склад получателя',phone:'+70000058883',
    alt_phone:'+7 (000) 005-88-85',address:'Шестой учебный тупик'};
  for(let i=0;i<15;i++)await post('operator','/orders',repeat);
  for(const query of ['склад получателя','58883','8 (000) 005-88-85','учебный тупик']){
    assert.deepEqual((await search(query)).customers,[customer]);
  }
  const path='/customers/'+customer.id+'/history';
  const recent=await success(http('GET',path,'dispatcher'));
  assert.equal(recent.orders.length,15);
  assert.equal(recent.orders[0].name,repeat.name);
  assert.equal(recent.orders[0].phone,repeat.phone);
  const previous=await success(http('GET',path+'?after='+recent.next,'operator'));
  assert.deepEqual(previous.orders.map(o=>o.id),[first.id]);
  assert.equal(previous.orders[0].items[0].water_price,17654);
  assert.equal(previous.orders[0].date,earlier);
  assert.equal(previous.next,null);
  assert.equal((await http('GET',path+'?after=oops','operator')).status,400);
  for(const endpoint of [path,'/customers?q=999']){
    assert.equal((await http('GET',endpoint,'driver1')).status,403);
    assert.equal((await http('GET',endpoint)).status,401);
  }
});

test('Лимит машины 518 запрещает 131 бутыль и разрешает добавить 30 из загрузки 130 при плане 100',async()=>{
  const initial=now;
  now=new Date(localTime('08:00').getTime()+89*86400000);
  const {today:date}=calendar(config,now);
  try{
    const vehicle=await post('manager','/vehicles',{name:'Учебная ГАЗель 518',capacity_kg:3200,extra_kg:0,length_mm:4200,
      body_height_mm:2200,total_height_mm:2600});
    const shift=await post('dispatcher','/shifts',{date,driver_id:accounts.driver1.user.id,vehicle_id:vehicle.id,start_min:480,end_min:1200});
    await post('driver1','/shifts/'+shift.id+'/confirm',{});
    const regular={...details(date),window_start:480,window_end:1100,new_shells:0};
    const old=await post('operator','/orders',{...regular,water:100});
    await post('dispatcher','/plan',{date,order_id:old.id,shift_id:shift.id});
    const trip=(await day('driver1',date)).trips[0];
    const limit=load_limit_bottles=>http('PATCH','/vehicles/'+vehicle.id,'manager',
      {total_height_mm:2600,extra_kg:0,load_limit_bottles});
    assert.equal((await limit(90)).status,409);
    await success(limit(130));
    assert.equal((await day('driver1',date)).shifts[0].load_limit_bottles,130);
    assert.equal((await http('POST','/trips/'+trip.id+'/start','driver1',{actual_start:480,water:131},randomUUID())).status,409);
    await post('driver1','/trips/'+trip.id+'/start',{actual_start:480,water:130});
    const created=await post('operator','/orders',{...regular,water:30,window_start:650,window_end:1100,
      can_deliver_today:true,auto_plan_today:true});
    assert.equal(created.same_day.trip_number,1);
    const stock=(await day('driver1',date)).trips[0].stock_items[0];
    assert.deepEqual([stock.water_left,stock.reserved_water],[130,130]);
  }finally{now=initial;}
});

test('Оператор сверяет полные бутыли и тару рейса, сохраняет выдачу и открывает свободный запас',async()=>{
  const initial=now;
  now=new Date(localTime('08:00').getTime()+90*86400000);
  const {today:date}=calendar(config,now);
  try{
    const {vehicles}=await success(http('GET','/resources','operator'));
    const shift=await post('operator','/shifts',{date,driver_id:accounts.driver1.user.id,vehicle_id:vehicles[0].id,
      start_min:480,end_min:1200});
    await post('driver1','/shifts/'+shift.id+'/confirm',{});
    const regular={...details(date),window_start:480,window_end:1100,new_shells:0};
    const issued=await post('operator','/orders',{...regular,water:40});
    const reserved=await post('operator','/orders',{...regular,water:10});
    for (const order of [issued,reserved]) await post('operator','/plan',{date,order_id:order.id,shift_id:shift.id});
    const [active]= (await day('driver1',date)).trips;
    await post('driver1','/trips/'+active.id+'/start',{actual_start:480,water:50});
    const issuedVersion=(await day('driver1',date)).orders.find(o=>o.id===issued.id).version;
    await post('driver1','/orders/'+issued.id+'/deliver',{version:issuedVersion,empty:40,paid:true});
    const extra=await post('operator','/orders',{...regular,water:17,can_deliver_today:true,auto_plan_today:true});
    assert.equal(extra.same_day.trip_number,2);
    const snapshot=()=>day('operator',date);
    const before=(await snapshot()).trips[0];
    const order=(await snapshot()).orders.find(o=>o.id===extra.id);
    const move=()=>http('POST','/orders/'+extra.id+'/active-trip','operator',{version:order.version},randomUUID());
    assert.equal((await move()).status,409);
    assert.deepEqual([before.water_left,before.empty_collected,before.stock_items[0].reserved_water],[10,40,10]);

    const path='/trips/'+active.id+'/stock-correction';
    const input={revision:before.stock_revision,items:[{product_id:before.stock_items[0].product_id,water:30}],
      empty:70,reason:'Пересчёт экспедитором после проведённой доставки'};
    const key=randomUUID();
    assert.equal((await http('POST',path,'driver1',input,randomUUID())).status,403);
    assert.equal((await http('POST',path,'operator',{...input,items:[{...input.items[0],water:10000}]},randomUUID())).status,409);
    assert.deepEqual(await post('operator',path,input,key),{changed:true});
    assert.deepEqual(await post('operator',path,input,key),{changed:true});
    assert.equal((await http('POST',path,'operator',input,randomUUID())).status,409);
    const corrected=(await snapshot()).trips[0];
    assert.deepEqual([corrected.water_left,corrected.empty_collected,corrected.stock_items[0].reserved_water],[30,70,10]);
    assert.equal((await execute("SELECT count(*)::int AS total FROM audit WHERE event='trip.stock_adjusted' AND entity_id=$1",[active.id]))[0].total,1);
    assert.equal((await execute('SELECT count(*)::int AS total FROM receipts WHERE order_id=$1',[issued.id]))[0].total,1);
    assert.equal((await success(move())).trip_number,1);
    const updated=(await day('driver1',date)).trips[0];
    assert.deepEqual([updated.water_left,updated.empty_collected,updated.stock_items[0].reserved_water],[30,70,27]);
    assert.ok((await day('driver1',date)).order_updates.some(o=>o.order_id===extra.id&&o.kind==='assigned'));

    const salePath='/trips/'+active.id+'/sale';
    const sale={new_customer:{name:'Продажа по пути',phone:'+70000012320',address:'Учебный проезд, 21',category:'retail'},
      product_id:input.items[0].product_id,water:40,new_shells:0,water_price:28000,payment_method:'cash',paid:true,empty:3};
    assert.equal((await http('POST',salePath,'driver1',sale,randomUUID())).status,409);
    const past={...sale,past_sale:{revision:updated.stock_revision,water_left:30}};
    const saleKey=randomUUID();
    const recorded=await post('driver1',salePath,past,saleKey);
    assert.deepEqual(await post('driver1',salePath,past,saleKey),recorded);
    assert.equal((await http('POST',salePath,'driver1',past,randomUUID())).status,409);
    const final=(await day('driver1',date)).trips[0];
    assert.deepEqual([final.water_left,final.empty_collected,final.stock_items[0].reserved_water],[30,73,27]);
    assert.deepEqual(await execute('SELECT amount,confirmed FROM receipts WHERE order_id=$1',[recorded.id]),
      [{amount:1120000,confirmed:true}]);
  }finally{now=initial;}
});

test('Согласование загрузки возвращает лишний заказ в очередь и ждёт подтверждения дежурной смены',async()=>{
  const initial=now;
  now=new Date(localTime('08:00').getTime()+91*86400000);
  const {today:date}=calendar(config,now);
  try{
    const {vehicles}=await success(http('GET','/resources','operator'));
    const shift=await post('operator','/shifts',{date,driver_id:accounts.driver1.user.id,vehicle_id:vehicles[0].id,
      start_min:480,end_min:1200});
    await post('driver1','/shifts/'+shift.id+'/confirm',{});
    const first=await post('operator','/orders',{...details(date),water:100,window_start:480,window_end:590});
    const excess=await post('operator','/orders',{...details(date),water:30,window_start:480,window_end:635});
    const second=await post('operator','/orders',{...details(date),water:100,window_start:805,window_end:1050});
    for (const order of [first,excess,second]){
      assert.equal((await post('operator','/plan',{date,order_id:order.id,shift_id:shift.id})).assigned,1);
    }
    const snapshot=()=>day('operator',date);
    const [trip,next]=(await snapshot()).trips;
    assert.deepEqual([trip.planned_water,next.planned_water],[130,100]);
    const input={water:100,items:[{product_id:trip.stock_items[0].product_id,water:100}]};
    await post('driver1','/trips/'+trip.id+'/load-request',input);
    const start='/trips/'+trip.id+'/start';
    assert.equal((await http('POST',start,'driver1',{...input,actual_start:480},randomUUID())).status,409);
    const review=(await snapshot()).trips[0].load_review;
    assert.deepEqual(review.deferred.map(o=>o.id),[excess.id]);
    const decision={id:review.id,approve:true,deferred:review.deferred.map(({id,version})=>({id,version}))};
    assert.equal((await http('POST','/trips/'+trip.id+'/load-decision','driver1',decision,randomUUID())).status,403);
    assert.deepEqual(await post('operator','/trips/'+trip.id+'/load-decision',decision),{deferred:1});

    const updated=await snapshot();
    assert.deepEqual(updated.trips.map(t=>t.planned_water),[100,100]);
    const deferredOrder=updated.orders.find(o=>o.id===excess.id);
    assert.equal(deferredOrder.status,'pending');
    const notice=(await day('driver1',date)).order_updates.find(item=>item.order_id===excess.id);
    assert.deepEqual([notice.kind,notice.version],['removed',deferredOrder.version]);
    const suggestions=()=>success(http('GET','/plan-suggestions?date='+date,'operator'));
    assert.ok((await suggestions()).unassigned.some(o=>o.order_id===excess.id));
    const duty=await post('operator','/shifts',{date,driver_id:accounts.driver2.user.id,vehicle_id:vehicles[1].id,
      start_min:480,end_min:1100});
    assert.ok((await suggestions()).unassigned.some(o=>o.order_id===excess.id));
    await post('driver2','/shifts/'+duty.id+'/confirm',{});
    const option=(await suggestions()).suggestions.find(o=>o.order_id===excess.id);
    assert.equal(option.shift_id,duty.id);
    assert.equal((await snapshot()).orders.find(o=>o.id===excess.id).status,'pending');
    await post('operator','/plan',{date,order_id:excess.id,shift_id:duty.id,version:option.version,suggested_trip:option.trip_number});
    assert.equal((await snapshot()).orders.find(o=>o.id===excess.id).shift_id,duty.id);
    assert.equal((await day('driver2',date)).order_updates.find(item=>item.order_id===excess.id)?.kind,'assigned');
    await post('driver1',start,{...input,actual_start:480});
    assert.equal((await day('driver1',date)).trips[0].water_left,100);
  }finally{now=initial;}
});

test('Продажа помпы входит в оплату смены и не создаёт движение воды и тары',async()=>{
  const initial=now;
  now=new Date(localTime('08:00').getTime()+92*86400000);
  const {today:date}=calendar(config,now);
  try{
    const {vehicles}=await success(http('GET','/resources','operator'));
    const shift=await post('operator','/shifts',{date,driver_id:accounts.driver1.user.id,vehicle_id:vehicles[0].id,
      start_min:480,end_min:1200});
    await post('driver1','/shifts/'+shift.id+'/confirm',{});
    const order=await post('operator','/orders',{...details(date),new_shells:0});
    await post('operator','/plan',{date,order_id:order.id,shift_id:shift.id});
    const [trip]=(await day('driver1',date)).trips;
    await post('driver1','/trips/'+trip.id+'/start',{actual_start:480,water:3});
    const path='/trips/'+trip.id+'/pump-sale';
    const sale={address:'Учебный адрес продажи',quantity:1,unit_price:60000,payment_method:'cash',paid:true};
    const key=randomUUID();
    assert.equal((await http('POST',path,'driver2',sale,key)).status,404);
    assert.deepEqual(await post('driver1',path,sale,key),await post('driver1',path,sale,key));
    const after=await day('driver1',date);
    assert.deepEqual([after.trips[0].water_left,after.trips[0].empty_collected,after.trips[0].pump_sales.length],[3,0,1]);
    const delivery=after.orders.find(o=>o.id===order.id);
    await post('driver1','/orders/'+order.id+'/deliver',{version:delivery.version,empty:0,paid:true});
    await post('driver1','/trips/'+trip.id+'/return',{actual_return:710});
    const settlement=await post('driver1','/shifts/'+shift.id+'/settle',{water:0,empty:0,
      cash:Number(delivery.total)+60000,bank:0,loader_minutes:0});
    assert.equal(settlement.matched,true);
    assert.equal(settlement.delivered_water,3);
    assert.equal(settlement.delivered_stops,1);
    assert.equal((await http('POST',path,'driver1',sale,randomUUID())).status,409);
  }finally{now=initial;}
});

test('Итог визита объединяет заказ и допродажу, а продажи ТЦ суммируются по этажам',async()=>{
  const initial=now;
  now=new Date(localTime('08:00').getTime()+94*86400000);
  const {today:date}=calendar(config,now);
  try{
    const {vehicles}=await success(http('GET','/resources','operator'));
    const shift=await post('operator','/shifts',{date,driver_id:accounts.driver1.user.id,vehicle_id:vehicles[0].id,
      start_min:480,end_min:1200});
    await post('driver1','/shifts/'+shift.id+'/confirm',{});
    const order=await post('operator','/orders',{...details(date),name:'Клиент А',water:30,new_shells:0});
    await post('operator','/plan',{date,order_id:order.id,shift_id:shift.id});
    const [trip]=(await day('driver1',date)).trips;
    await post('driver1','/trips/'+trip.id+'/start',{actual_start:480,water:70});
    const initialOrder=(await day('driver1',date)).orders.find(o=>o.id===order.id);
    await post('driver1','/orders/'+order.id+'/deliver',{version:initialOrder.version,empty:0,paid:true});
    const salePath='/trips/'+trip.id+'/sale';
    const sale={water_price:25000,new_shells:0,empty:0,paid:true,payment_method:'cash'};
    await post('driver1',salePath,{...sale,customer_order_id:order.id,water:10});
    await post('driver1',salePath,{...sale,water:2,new_customer:{name:'Клиент Б',phone:'+70000000009',
      address:initialOrder.address,category:'retail'}});
    await post('driver1',salePath,{...sale,mall_floor:2,water:3});
    await post('driver1',salePath,{...sale,mall_floor:2,water:4});
    await post('driver1',salePath,{...sale,mall_floor:3,water:5});
    const current=await day('operator',date);
    const groups=current.trips[0].sale_groups;
    const client=groups.find(g=>g.name==='Клиент А');
    assert.deepEqual(client.delivery_ids,[order.id]);
    assert.deepEqual([client.water,client.amount],[40,Number(initialOrder.total)+250000]);
    assert.equal(groups.find(g=>g.name==='Клиент Б').water,2);
    assert.deepEqual(current.shifts[0].mall_sales.map(g=>[g.mall_floor,g.water]),[[2,7],[3,5]]);
    assert.ok(current.orders.filter(o=>o.mall_floor!=null).every(o=>o.phone===''));
  }finally{now=initial;}
});

test('Подтверждение фактической выдачи сохраняет план, резерв других заказов, остаток и оплату',async()=>{
  const initial=now;
  now=new Date(localTime('08:00').getTime()+95*86400000);
  const {today:date}=calendar(config,now);
  try{
    const {vehicles}=await success(http('GET','/resources','operator'));
    const first=(await day('driver1',date)).products[0];
    const second=await post('manager','/products',{name:'Бренд фактической выдачи',water_price:22000});
    const shift=await post('operator','/shifts',{date,driver_id:accounts.driver1.user.id,vehicle_id:vehicles[0].id,
      start_min:480,end_min:1200});
    await post('driver1','/shifts/'+shift.id+'/confirm',{});
    const item=(product,water)=>({product_id:product.id,water});
    const order=await post('operator','/orders',{...details(date),new_shells:2,
      items:[{...item(first,5),water_price:13750},item(second,2)]});
    const next=await post('operator','/orders',{...details(date),new_shells:0,items:[item(first,4)]});
    for(const entry of [order,next])await post('operator','/plan',{date,order_id:entry.id,shift_id:shift.id});
    const [trip]=(await day('driver1',date)).trips;
    await post('driver1','/trips/'+trip.id+'/start',{actual_start:480,water:13,items:[item(first,10),item(second,3)]});
    const before=(await day('driver1',date)).orders.find(entry=>entry.id===order.id);
    const path='/orders/'+order.id+'/deliver';
    const input={version:before.version,new_shells:1,empty:3,paid:true,items:[item(first,6),item(second,0)]};
    assert.equal((await http('POST',path,'driver1',{...input,items:[item(first,7),item(second,0)]},randomUUID())).status,409);
    assert.equal((await http('POST',path,'driver1',{...input,items:[item(first,6)]},randomUUID())).status,400);
    assert.equal((await http('POST',path,'driver1',{...input,items:[item(first,0),item(second,0)]},randomUUID())).status,400);
    const key=randomUUID();
    assert.deepEqual(await post('driver1',path,input,key),await post('driver1',path,input,key));
    const after=await day('operator',date);
    const delivered=after.orders.find(entry=>entry.id===order.id);
    assert.equal(delivered.status,'delivered');
    assert.deepEqual(delivered.items.map(({product_id,water,water_price})=>({product_id,water,water_price})),
      [{...item(first,6),water_price:13750}]);
    assert.deepEqual([delivered.water,delivered.new_shells,Number(delivered.total)],[6,1,6*13750+config.shellPrice]);
    assert.deepEqual([delivered.delivery_plan.water,delivered.delivery_plan.new_shells,delivered.delivery_plan.total],
      [7,2,before.total]);
    assert.deepEqual([after.trips[0].water_left,after.trips[0].empty_collected,after.trips[0].planned_water],[7,3,11]);
    assert.deepEqual(after.trips[0].stock_items.map(row=>[row.product_id,row.planned_water,row.water_left,row.reserved_water]),
      [[first.id,9,4,4],[second.id,2,3,0]]);
    const receipts=await execute('SELECT amount,confirmed FROM receipts WHERE order_id=$1',[order.id]);
    assert.deepEqual(receipts,[{amount:delivered.total,confirmed:true}]);
    const legacy=after.orders.find(entry=>entry.id===next.id);
    await post('driver1','/orders/'+next.id+'/deliver',{version:legacy.version,empty:0,paid:true});
    assert.equal((await day('operator',date)).orders.find(entry=>entry.id===next.id).delivery_plan,null);
  }finally{now=initial;}
});

test('Неполная доставка, продажа остатка клиенту команды и повтор подтверждения',async()=>{
  const initial=now;
  now=new Date(localTime('08:00').getTime()+97*86400000);
  const {today:date}=calendar(config,now);
  try{
    const {vehicles}=await success(http('GET','/resources','operator'));
    const product=(await day('driver1',date)).products[0];
    const shift=await post('operator','/shifts',{date,driver_id:accounts.driver1.user.id,vehicle_id:vehicles[0].id,
      start_min:480,end_min:1200});
    await post('driver1','/shifts/'+shift.id+'/confirm',{});
    const create=(water,fields)=>post('operator','/orders',{...details(date),water,new_shells:0,water_price:35000,...fields});
    const partial=await create(4,{new_shells:2});
    const reserved=await create(2,{address:'Остаточная улица, 17',phone:'+70000097197'});
    for(const order of [partial,reserved])await post('operator','/plan',{date,order_id:order.id,shift_id:shift.id});
    const [trip]=(await day('driver1',date)).trips;
    await post('driver1','/trips/'+trip.id+'/start',{actual_start:480,water:6});
    const orders=(await day('driver1',date)).orders;
    const delivery={version:orders.find(o=>o.id===partial.id).version,items:[{product_id:product.id,water:2}],
      new_shells:0,empty:2,paid:true};
    const deliverPath='/orders/'+partial.id+'/deliver';
    const deliveryKey=randomUUID();
    await post('driver1',deliverPath,delivery,deliveryKey);
    await post('driver1',deliverPath,delivery,deliveryKey);
    const balance=async()=>{
      const state=(await day('driver1',date)).trips[0];
      const brand=state.stock_items.find(row=>row.product_id===product.id);
      return [brand.water_left,brand.reserved_water,state.empty_collected];
    };
    assert.deepEqual(await balance(),[4,2,2]);
    const recipient=orders.find(o=>o.id===reserved.id).customer_id;
    const [otherTeam]=await execute("INSERT INTO teams(name) VALUES ('Команда для проверки остатка') RETURNING id");
    const [foreign]=await execute(`INSERT INTO customers(name,phone,address,team_id) VALUES
      ('Другой покупатель','+70000097197','Остаточная улица, 17',$1) RETURNING id`,[otherTeam.id]);
    const search='/trips/'+trip.id+'/sale-customers?q=';
    for(const term of ['0000097197','Остаточная улица']){
      const page=await success(http('GET',search+encodeURIComponent(term),'driver1'));
      assert.deepEqual(page.customers.map(c=>c.id),[recipient]);
    }
    assert.equal((await http('GET',search+'97197','driver2')).status,404);
    const salePath='/trips/'+trip.id+'/sale';
    const sale={existing_customer:{id:recipient,category:'retail'},product_id:product.id,water:2,
      new_shells:0,water_price:35000,payment_method:'cash',empty:0,paid:true};
    assert.equal((await http('POST',salePath,'driver1',{...sale,water:3},randomUUID())).status,409);
    assert.equal((await http('POST',salePath,'driver1',{...sale,existing_customer:{id:foreign.id,category:'retail'}},randomUUID())).status,404);
    assert.deepEqual(await balance(),[4,2,2]);
    const saleKey=randomUUID();
    const [first,retry]=await Promise.all([post('driver1',salePath,sale,saleKey),post('driver1',salePath,sale,saleKey)]);
    assert.deepEqual(first,retry);
    assert.deepEqual(await balance(),[2,2,2]);
    assert.equal((await http('POST',salePath,'driver1',{...sale,water:1},randomUUID())).status,409);
    await post('driver1','/orders/'+reserved.id+'/deliver',{...delivery,version:orders.find(o=>o.id===reserved.id).version,
      empty:0,new_shells:2});
    assert.deepEqual(await balance(),[0,0,2]);
    const completed=(await day('operator',date)).orders;
    const sold=completed.find(o=>o.id===first.id);
    assert.deepEqual([sold.customer_id,sold.origin,sold.source_order_id,sold.water],[recipient,'on_site',null,2]);
    const ids=[partial.id,reserved.id,first.id];
    const receipts=await execute('SELECT amount FROM receipts WHERE order_id=ANY($1) ORDER BY order_id',[ids]);
    assert.deepEqual(receipts.map(r=>Number(r.amount)),[70000,120000,70000]);
    const movements=await execute("SELECT full_delta,empty_delta,sold_shells FROM inventory WHERE order_id=ANY($1) AND kind='delivery' ORDER BY order_id",[ids]);
    assert.deepEqual(movements.map(r=>[r.full_delta,r.empty_delta,r.sold_shells]),[[-2,2,0],[-2,0,2],[-2,0,0]]);
  }finally{ now=initial; }
});
