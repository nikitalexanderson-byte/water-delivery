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
      t.driver_first_order_id,t.stops.map(o=>[o.id,o.version])])]);
}

export async function prepareDriverRoute({db,user,id,config,now,road,input,position,includeRoad=false}){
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
    latitude:t.base_address==null?t.base_lat??config.lat:t.base_lat,
    longitude:t.base_address==null?t.base_lon??config.lon:t.base_lon,
  }]));
  const base=depots.get(trip.id);
  const fix=position??input?.position;
  const live=fix&&fix.accuracy<=100?{latitude:fix.lat,longitude:fix.lon}:trip.live_origin;
  const mode=active&&hasPoint(live)?'live':active&&hasPoint(trip.last_visit)?'last_stop':'base';
  const origin=mode==='live'?live:mode==='last_stop'?trip.last_visit:base;
  const origin_point=hasPoint(origin)?{lat:origin.latitude,lon:origin.longitude}:null;
  const arrived=stops.find(o=>o.arrived_at);
  const pinned=stops.find(o=>o.id===trip.driver_first_order_id);
  if(input){
    ensure(stops.some(o=>o.id===input.order_id&&o.version===input.version),conflict);
    ensure(!arrived,'Сначала завершите доставку, где отмечено прибытие.');
  }
  const unavailable=arrived?'Сначала завершите доставку, где отмечено прибытие.':
    !hasPoint(origin)?'Включите передачу геопозиции или уточните координаты базы.':
      !stops.some(hasPoint)?'Уточните координаты точек доставки.':null;
  async function preview(result,timetable){
    const ordered=timetable?.find(row=>row.number===trip.number)?.stops??
      stops.map(o=>({order_id:o.id,position:o.position,eta:o.eta}));
    const byId=new Map(stops.map(stop=>[stop.id,stop]));
    const remaining=ordered.map(row=>{
      const {latitude:lat,longitude:lon}=byId.get(row.order_id);
      return {...row,lat,lon};
    });
    const response={...result,remaining,missing_points,origin:mode,origin_point};
    if(includeRoad&&active){
      const points=remaining.map(({order_id,lat,lon})=>({id:String(order_id),lat,lon}));
      if(hasPoint(base))points.push({id:'base',lat:base.latitude,lon:base.longitude});
      if(origin_point)points.unshift({id:'origin',...origin_point});
      response.road=await road(points,{}, {allowPartial:true});
    }
    return {response};
  }
  if(!input&&!stops.length)return preview({status:'empty'});
  if(!input&&unavailable)return preview({status:'planned',reason:unavailable});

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
    settings:config.routing,firstOrderId:input?.order_id??pinned?.id,available:hasPoint});
  if(input)return {contextVersion:routeVersion(context,config),plan,nowMin:context.nowMin};
  const {timetable,...result}=plan();
  return preview({status:result.order_id?'ready':'planned',...result,
    pinned:Boolean(pinned),estimated:!roads||missing_points.length>0||[...depots.values()].some(p=>!hasPoint(p))},timetable);
}

export async function applyDriverRoute(tx,user,id,config,now,prepared,automatic){
  const context=await nextDeliveryContext(tx,user,id,config,now);
  ensure(prepared&&prepared.contextVersion===routeVersion(context,config),conflict);
  const plan=prepared.plan(Math.max(context.nowMin,prepared.nowMin));
  ensure(plan.order_id,plan.reason);
  await saveDriverRoute(tx,user,context,plan,config);
  await tx.query('UPDATE trips SET driver_first_order_id=$2 WHERE id=$1',[id,automatic?null:plan.order_id]);
  return {order_id:plan.order_id};
}
