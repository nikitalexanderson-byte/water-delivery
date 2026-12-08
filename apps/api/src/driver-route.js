import {ensure} from './auth.js';
import {nextDeliveryContext,saveDriverRoute} from './orders.js';
import {recommendNextDelivery} from './routing.js';

const hasPoint=p=>Number.isFinite(p?.latitude)&&Number.isFinite(p?.longitude);
const assigned=o=>o.status==='assigned';
const conflict='Рейс изменился. Обновите маршрут и выберите первую точку ещё раз.';

function routeVersion({shift,trips},config){
  return JSON.stringify([config.lat,config.lon,shift.id,shift.date,shift.status,shift.start_min,shift.end_min,shift.has_loader,
    shift.capacity_kg,shift.extra_kg,shift.total_height_mm,shift.load_limit_bottles,
    trips.map(t=>[t.id,t.status,t.actual_start,t.actual_return,t.stock_revision,t.base_lat,t.base_lon,t.approved_load,
      t.stops.map(o=>[o.id,o.version])])]);
}

export async function prepareDriverRoute({db,user,id,config,now,road,input}){
  const context=await db.transaction(async tx=>{
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    return nextDeliveryContext(tx,user,id,config,now);
  });
  const {trip,trips}=context;
  const stops=trip.stops.filter(assigned);
  const active=trip.status==='active';
  const open=trips.filter(t=>t.status!=='returned');
  const upcoming=open.flatMap(t=>t.stops.filter(assigned));
  const missing_points=upcoming.filter(o=>!hasPoint(o)).map(o=>({id:o.id,address:o.address}));
  const depots=new Map(open.map(t=>[t.id,{
    latitude:t.base_lat??config.lat,longitude:t.base_lon??config.lon,
  }]));
  const base=depots.get(trip.id);
  const mode=active&&hasPoint(trip.live_origin)?'live':active&&hasPoint(trip.last_visit)?'last_stop':'base';
  const origin=mode==='live'?trip.live_origin:mode==='last_stop'?trip.last_visit:base;
  const arrived=stops.find(o=>o.arrived_at);
  if(input){
    ensure(stops.some(o=>o.id===input.order_id&&o.version===input.version),conflict);
    ensure(!arrived,'Сначала завершите доставку, где отмечено прибытие.');
  }
  const unavailable=arrived?'Сначала завершите доставку, где отмечено прибытие.':
    !hasPoint(origin)?'Включите передачу геопозиции или уточните координаты базы.':
      !stops.some(hasPoint)?'Уточните координаты точек доставки.':null;
  if(!input&&!stops.length)return {response:{status:'empty',missing_points}};
  if(!input&&unavailable)return {response:{status:'planned',reason:unavailable,missing_points}};

  const points=[...new Set([origin,...depots.values(),...upcoming])].filter(hasPoint)
    .sort((a,b)=>a.latitude-b.latitude||a.longitude-b.longitude);
  const roads=await road.durationMatrix(points);
  const estimate=road.planningMap(config,config.routing);
  const unknownLeg=Math.max(30,config.routing.legMinutes*2);
  const map={travelMinutes(from,to,t){
    const start=from??depots.get(t.id);
    const destination=to??depots.get(t.id);
    if(!hasPoint(start)||!hasPoint(destination))return unknownLeg;
    return roads?roads.travelMinutes(start,destination):estimate.travelMinutes(start,destination);
  }};
  const plan=(nowMin=context.nowMin)=>recommendNextDelivery({...context,nowMin,origin,map,
    settings:config.routing,firstOrderId:input?.order_id,available:hasPoint});
  if(input)return {contextVersion:routeVersion(context,config),plan,nowMin:context.nowMin};
  const {timetable,...result}=plan();
  return {response:{status:result.order_id?'ready':'planned',...result,missing_points,
    origin:mode,estimated:!roads||missing_points.length>0||[...depots.values()].some(p=>!hasPoint(p))}};
}

export async function applyDriverRoute(tx,user,id,config,now,prepared){
  const context=await nextDeliveryContext(tx,user,id,config,now);
  ensure(prepared&&prepared.contextVersion===routeVersion(context,config),conflict);
  const plan=prepared.plan(Math.max(context.nowMin,prepared.nowMin));
  ensure(plan.order_id,plan.reason);
  await saveDriverRoute(tx,user,context,plan,config);
  return {order_id:plan.order_id};
}
