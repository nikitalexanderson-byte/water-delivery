import {one} from './db.js';
import {ensure} from './auth.js';
import {splitDeliveryAddress} from '../../../packages/delivery-address.js';

export async function navigationContext(tx,user,id,config,now){
  const trip=await one(tx,`SELECT t.status, t.base_lat, t.base_lon, t.base_address,
      l.lat, l.lon, l.accuracy, l.bearing, l.observed_at,
      l.observed_at < $4::timestamptz - interval '45 seconds' AS stale
    FROM trips t JOIN shifts s ON s.id=t.shift_id JOIN accounts a ON a.id=s.driver_id
    LEFT JOIN trip_locations l ON l.trip_id=t.id
    WHERE t.id=$1 AND a.team_id=$2 AND ($3::int IS NULL OR a.id=$3)`,
    [id,user.team_id,user.role==='driver'?user.id:null,now.toISOString()]);
  ensure(trip,'Рейс не найден',404);
  if(trip.status!=='active')return {status:'inactive'};
  const order=await one(tx,`SELECT id::text,address,latitude AS lat,longitude AS lon,arrived_at
    FROM orders WHERE trip_id=$1 AND status='assigned' AND origin='office'
    ORDER BY (arrived_at IS NOT NULL) DESC,position,id LIMIT 1`,[id]);
  const target=order?{...order,address:splitDeliveryAddress(order.address).address||order.address}:
    {id:'base',address:trip.base_address??config.address,
    lat:trip.base_address===null?config.lat:trip.base_lat,lon:trip.base_address===null?config.lon:trip.base_lon};
  const position=trip.observed_at&&!trip.stale?{lat:trip.lat,lon:trip.lon,accuracy:trip.accuracy,bearing:trip.bearing}:null;
  if(target.arrived_at)return {status:'arrived',target,position};
  if(!Number.isFinite(target.lat)||!Number.isFinite(target.lon))return {status:'missing_target',target,position};
  if(!position||position.accuracy>100)return {status:'waiting_location',target,position};
  return {status:'routing',target,position};
}

function project(point,coordinates,first){
  const longitudeScale=111195*Math.cos(point.lat*Math.PI/180);
  const latitudeScale=111195;
  let nearest={distance:Infinity,index:first,fraction:0};
  // Start near the last matched segment to avoid jumping backwards at a crossing.
  for(let index=Math.max(0,first-3);index<coordinates.length-1;index++){
    const [lon,lat]=coordinates[index], [endLon,endLat]=coordinates[index+1];
    const x=(endLon-lon)*longitudeScale, y=(endLat-lat)*latitudeScale;
    const dx=(point.lon-lon)*longitudeScale, dy=(point.lat-lat)*latitudeScale;
    const fraction=Math.min(1,Math.max(0,(dx*x+dy*y)/(x*x+y*y)||0));
    const distance=Math.hypot(dx-fraction*x,dy-fraction*y);
    if(distance<nearest.distance)nearest={distance,index,fraction,
      snapped:[lon+(endLon-lon)*fraction,lat+(endLat-lat)*fraction]};
  }
  return nearest;
}

export function createLiveNavigation(road,clock){
  const trips=new Map();
  return async function navigate(id,context){
    if(context.status!=='routing'){
      if(context.status==='inactive'||context.status==='arrived')trips.delete(id);
      return context;
    }
    const {position,target}=context;
    const key=JSON.stringify([target.id,target.lat,target.lon]);
    const now=+clock();
    let entry=trips.get(id);
    if(!entry||entry.key!==key){
      entry={key,at:-Infinity,index:0,road:null,pending:null};
      if(trips.size>=128)trips.delete(trips.keys().next().value);
      trips.set(id,entry);
    }
    const tolerance=Math.max(65,position.accuracy*1.5);
    const match=()=>entry.road&&project(position,entry.road.geometry.coordinates,entry.index);
    let nearest=match();
    const offRoute=nearest&&nearest.distance>tolerance;
    if((!nearest||offRoute)&&now-entry.at>=8_000&&!entry.pending){
      entry.at=now;
      entry.pending=road([{id:'live',lat:position.lat,lon:position.lon},target],{}).then(result=>{
        entry.status=result.status;
        entry.message=result.message;
        entry.road=result.status==='ready'?result:null;
        entry.index=0;
      }).finally(()=>entry.pending=null);
    }
    if(entry.pending){
      await entry.pending;
      nearest=match();
    }
    if(!nearest||nearest.distance>tolerance){
      return {...context,status:entry.status==='disabled'?'disabled':
        nearest||entry.status==='ready'?'rerouting':'unavailable',message:entry.message};
    }
    entry.index=Math.max(entry.index,nearest.index);
    return {...context,status:'ready',geometry:{type:'LineString',coordinates:[
      nearest.snapped,...entry.road.geometry.coordinates.slice(nearest.index+1),
    ]}};
  };
}
