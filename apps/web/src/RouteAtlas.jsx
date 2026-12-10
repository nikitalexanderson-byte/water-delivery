import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {Icon,Empty,Dialog} from './ui';
import {minuteText} from './api';
import {RoadLeg,RoadSummary,useRoadRoutes} from './RoadRoutes';
import {StopNavigation} from './StopNavigation';
import exampleTrips from '../../../packages/route-map/static/route-map/example.json';
import './route-atlas.css';

const palette=['#16766c','#3865ba','#a55423','#7754a9','#926719','#337f99'];
const number=new Intl.NumberFormat('ru-RU');
const locationTime=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
const validPoint=p=>p && Number.isFinite(p.lat)&&Math.abs(p.lat)<=90&&Number.isFinite(p.lon)&&Math.abs(p.lon)<=180;
function routeLinks(trip,base,fromCurrent,origin){
  const stops=fromCurrent?trip.stops.filter(s=>s.status==='assigned'):trip.stops;
  if((!stops.length&&!fromCurrent)||stops.some(s=>!validPoint(s)))return [];
  const waypoints=[...(fromCurrent?[origin??null]:validPoint(base)?[base]:[]),...stops,...(validPoint(base)?[base]:[])];
  if(waypoints.length===1){
    const p=waypoints[0];
    if(!p)return [];
    return [{url:'https://yandex.ru/maps/?'+new URLSearchParams({pt:p.lon+','+p.lat,z:'16'}),label:'Точка в Яндекс Картах'}];
  }
  const links=[];
  for(let i=0;i<waypoints.length-1;i+=9){
    const path=waypoints.slice(i,i+10).map(p=>p?p.lat+','+p.lon:'').join('~');
    links.push({url:'https://yandex.ru/maps/?'+new URLSearchParams({rtext:path,rtt:'auto'}),
      label:waypoints.length<=10?(fromCurrent?'Оставшийся маршрут в Яндекс Картах':'Открыть в Яндекс Картах'):
        'Яндекс Карты · участок '+(links.length+1)});
  }
  return links;
}

function MapFrame({payload,select,onEscape}){
  const frame=useRef(null);
  const [loaded,setLoaded]=useState(false);
  useEffect(()=>{
    if(loaded)frame.current?.contentWindow?.FarvaterMap?.render(payload);
  },[payload,loaded]);
  useEffect(()=>{
    if(!loaded||!onEscape)return;
    const view=frame.current?.contentWindow;
    function close(event){
      if(event.key==='Escape'&&!event.defaultPrevented)onEscape();
    }
    view?.addEventListener('keydown',close);
    return ()=>view?.removeEventListener('keydown',close);
  },[loaded,onEscape]);
  useEffect(()=>{
    function onMessage(event){
      if(event.origin!==window.location.origin||event.source!==frame.current?.contentWindow||event.data?.type!=='farvater:stop')return;
      select(String(event.data.tripId),String(event.data.id));
    }
    window.addEventListener('message',onMessage);
    return ()=>window.removeEventListener('message',onMessage);
  },[select]);
  return <iframe className="atlas-frame" ref={frame} title="Карта с остановками рейсов" src="/route-map/index.html" onLoad={()=>setLoaded(true)}/>;
}

function liveRoutes(day){
  const shifts=new Map(day.shifts.map(s=>[s.id,s]));
  const stops=new Map();
  for(const order of day.orders){
    if(!order.trip_id||order.origin==='on_site'||order.status==='cancelled')continue;
    const point={id:String(order.id),position:order.position,address:order.address,name:order.name,phone:order.phone,
      water:order.water,eta:order.eta,status:order.status,arrived:order.arrived_at,paid:order.paid,version:order.version,
      start:order.window_start,end:order.window_end,
      lat:order.latitude,lon:order.longitude};
    if(!stops.has(order.trip_id))stops.set(order.trip_id,[]);
    stops.get(order.trip_id).push(point);
  }
  return day.trips.map((trip,index)=>{
    const crew=shifts.get(trip.shift_id);
    return {id:String(trip.id),label:'Рейс '+trip.number+' · '+(crew?.driver_name||'Смена '+trip.shift_id),
      crew:crew?.vehicle_name||'',capacity:crew?.capacity_kg,status:trip.status,stockRevision:trip.stock_revision,colorIndex:index%palette.length,
      base:trip.base_address==null?undefined:{label:trip.base_address,lat:trip.base_lat,lon:trip.base_lon},
      stops:(stops.get(trip.id)??[]).sort((a,b)=>a.position-b.position)};
  });
}

function useLivePositions(get,date){
  const [status,setStatus]=useState({locations:[],unavailable:false});
  useEffect(()=>{
    if(!date)return;
    const controller=new AbortController();
    let timer;
    async function load(){
      if(document.visibilityState==='visible'){
        try{
          const {locations}=await get('/trips/locations?date='+date,controller.signal);
          if(!controller.signal.aborted)setStatus({locations,unavailable:false});
        }catch{
          if(!controller.signal.aborted)setStatus({locations:[],unavailable:true});
        }
      }
      if(!controller.signal.aborted)timer=setTimeout(load,5000);
    }
    load();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[get,date]);
  return status;
}

function useNavigation(get,trip,target){
  const id=trip?.status==='active'?trip.id:null;
  const targetId=target?.id??'base';
  const [current,setCurrent]=useState(null);
  useEffect(()=>{
    if(!id)return;
    const controller=new AbortController();
    let timer;
    async function load(){
      if(document.visibilityState==='visible'){
        try{
          const result=await get('/trips/'+id+'/navigation',controller.signal);
          if(!controller.signal.aborted)setCurrent({id,targetId,result});
        }catch{
          if(!controller.signal.aborted)setCurrent({id,targetId,result:{status:'unavailable'}});
        }
      }
      if(!controller.signal.aborted)timer=setTimeout(load,5000);
    }
    load();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[get,id,targetId]);
  return current?.id===id&&current.targetId===targetId?current.result:null;
}

function useRoutePreview(response,trip,position,retry){
  const key=trip?JSON.stringify([trip.id,trip.stockRevision,trip.stops.map(s=>[s.id,s.version])]):null;
  const [preview,setPreview]=useState(null);
  const currentPosition=useRef(position);
  currentPosition.current=position;
  const hasPosition=Boolean(position);
  useEffect(()=>{
    if(!trip)return;
    const controller=new AbortController();
    let timer;
    async function load(){
      if(!document.hidden){
        try{
          const result=await response('/trips/'+trip.id+'/next-delivery',{method:'POST',signal:controller.signal,
            body:{position:currentPosition.current??undefined,include_road:true}});
          if(!controller.signal.aborted)setPreview({key,result});
        }catch{
          if(!controller.signal.aborted)setPreview(null);
        }
      }
      if(!controller.signal.aborted)timer=setTimeout(load,15000);
    }
    load();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[key,response,hasPosition,retry]);
  return preview?.key===key?preview.result:null;
}

export function RouteAtlas({day,date,config,get,onOpen,onEdit,demo,setDemo,driver=false,driverToday,onDriverAction,locationControls,
  response,send,reload,trackingActive,trackingFix}){
  const [chosen,setChosen]=useState(null);
  const [point,setPoint]=useState(null);
  const [focusRequest,setFocusRequest]=useState(0);
  const [following,setFollowing]=useState(null);
  const [location,setLocation]=useState(null);
  const [locationRequest,setLocationRequest]=useState(0);
  const [locating,setLocating]=useState(false);
  const [locationError,setLocationError]=useState('');
  const [locatedAt,setLocatedAt]=useState(null);
  const [routingFix,setRoutingFix]=useState(null);
  const [routeRetry,setRouteRetry]=useState(0);
  const [applying,setApplying]=useState(false);
  const [applyMessage,setApplyMessage]=useState('');
  const routeWrite=useRef(null);
  const [only,setOnly]=useState(false);
  const [listShown,setListShown]=useState(true);
  const [listOnly,setListOnly]=useState(false);
  const [expanded,setExpanded]=useState(false);
  const closeMap=useCallback(()=>setExpanded(false),[]);
  const [theme,setTheme]=useState(document.documentElement.dataset.theme||'light');
  useEffect(()=>{
    const observer=new MutationObserver(()=>setTheme(document.documentElement.dataset.theme||'light'));
    observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
    return ()=>observer.disconnect();
  },[]);
  const actual=useMemo(()=>liveRoutes(day),[day]);
  const workRoute=driver&&!demo;
  const activeDriverTrip=workRoute&&driverToday?actual.find(t=>t.status==='active'):null;
  useEffect(()=>{
    if(!activeDriverTrip||trackingActive||!navigator.geolocation||!window.isSecureContext)return;
    let watch;
    let cancelled=false;
    navigator.permissions?.query({name:'geolocation'}).then(({state})=>{
      if(cancelled||state!=='granted')return;
      watch=navigator.geolocation.watchPosition(fix=>setRoutingFix(fix),()=>setRoutingFix(null),
        {enableHighAccuracy:true,maximumAge:5000,timeout:15000});
    }).catch(()=>{});
    return ()=>{cancelled=true;if(watch!=null)navigator.geolocation.clearWatch(watch);};
  },[activeDriverTrip?.id,locatedAt!==null,trackingActive]);
  const latestFix=trackingFix??routingFix;
  const lastFix=latestFix?{lat:latestFix.coords.latitude,lon:latestFix.coords.longitude,
    accuracy:latestFix.coords.accuracy,at:latestFix.timestamp}:location&&{...location,at:locatedAt};
  const position=lastFix&&lastFix.accuracy<=100&&Date.now()-lastFix.at<45000?
    {lat:lastFix.lat,lon:lastFix.lon,accuracy:lastFix.accuracy}:null;
  const mapPosition=useMemo(()=>position??location,[position?.lat,position?.lon,position?.accuracy,location]);
  const preview=useRoutePreview(response,activeDriverTrip,position,routeRetry);
  const trips=useMemo(()=>{
    if(demo)return exampleTrips;
    if(!preview?.remaining)return actual;
    return actual.map(trip=>{
      if(trip.id!==activeDriverTrip?.id)return trip;
      const byId=new Map(trip.stops.map(stop=>[Number(stop.id),stop]));
      return {...trip,stops:preview.remaining.filter(row=>byId.has(row.order_id))
        .map(row=>({...byId.get(row.order_id),position:row.position,eta:row.eta,lat:row.lat,lon:row.lon}))};
    });
  },[actual,demo,activeDriverTrip?.id,preview]);
  const active=trips.find(t=>t.id===chosen)??(workRoute?trips.find(t=>t.status==='active'):null)??trips[0];
  const selected=active?.stops.find(s=>s.id===point);
  const destination=active?.stops.find(s=>s.status==='assigned'&&s.arrived)??active?.stops.find(s=>s.status==='assigned');
  const routingPreview=active&&active.id===activeDriverTrip?.id?preview:null;
  const live=useNavigation(get,demo||routingPreview?null:active,destination);
  const navigation=useMemo(()=>routingPreview?{[active.id]:{target:{id:destination?.id??'base'}}}:
    live?{[active.id]:live}:{},[active?.id,destination?.id,live,routingPreview]);
  const shown=useMemo(()=>only&&active?[active]:trips,[only,active,trips]);
  const tracking=useLivePositions(get,demo?null:date);
  const tracked=useMemo(()=>demo?[]:tracking.locations.filter(p=>shown.some(trip=>trip.id===String(p.trip_id))),[demo,tracking.locations,shown]);
  const base=useMemo(()=>{
    const operational={label:config.base_address||'Производственная база',lat:config.base_lat,lon:config.base_lon};
    if(demo&&!validPoint(operational))return {label:config.example_base_address,lat:config.example_base_lat,lon:config.example_base_lon};
    return operational;
  },[config,demo]);
  const roadTargets=useMemo(()=>shown.map(trip=>actual.find(t=>t.id===trip.id)??trip),[shown,actual]);
  const roadActive=roadTargets.find(trip=>trip.id===active?.id);
  const {roads:savedRoads,retry}=useRoadRoutes({get,visible:roadTargets,active:roadActive,base,demo});
  const roads=useMemo(()=>routingPreview?.road?{...savedRoads,[active.id]:routingPreview.road}:savedRoads,
    [savedRoads,active?.id,routingPreview]);
  const road=roads[active?.id];
  const incoming=new Map((road?.legs??[]).map(leg=>[String(leg.to_id),leg]));
  const positions=new Map(active?.stops.map(stop=>[stop.id,stop.position]));
  const stops=useMemo(()=>shown.flatMap(t=>t.stops),[shown]);
  const missingPoints=stops.filter(s=>!validPoint(s)).length;
  const liveMap=!workRoute&&tracked.some(validPoint);
  const preferScheme=missingPoints>0&&!liveMap&&missingPoints===stops.length&&!routingPreview?.road?.geometry;
  const followTripId=shown.some(t=>t.id===following&&t.status==='active')?following:
    workRoute&&!selected&&active?.status==='active'?active.id:null;
  const payload=useMemo(()=>({trips:shown,roads,base,activeTripId:active?.id??null,focusedStopId:selected?.id??null,
    focusRequest,location:mapPosition,tracked,followTripId,navigation,locationRequest,theme,preferScheme,tilesEnabled:config.map_tiles_enabled===true}),
    [shown,roads,base,active,selected,focusRequest,mapPosition,tracked,followTripId,navigation,locationRequest,theme,preferScheme,config.map_tiles_enabled]);
  const choosePoint=useCallback((trip,id)=>{
    if(!trips.find(t=>t.id===trip)?.stops.some(s=>s.id===id))return;
    setFollowing(null);setChosen(trip);setPoint(id);setFocusRequest(n=>n+1);
  },[trips]);
  function changeDemo(){setDemo(!demo);setFollowing(null);setChosen(null);setPoint(null);setOnly(false);setListOnly(false);setListShown(true);}
  function locate(){
    if(!window.isSecureContext){setLocationError('Для геолокации откройте WaySlate через HTTPS или на localhost.');return;}
    if(!navigator.geolocation){setLocationError('Этот браузер не поддерживает геолокацию.');return;}
    setFollowing(null);setLocationError('');setLocating(true);
    navigator.geolocation.getCurrentPosition(position=>{
      const {latitude:lat,longitude:lon,accuracy}=position.coords;
      setLocation({lat,lon,accuracy});setLocatedAt(position.timestamp);
      setLocationRequest(n=>n+1);setLocating(false);
    },error=>{
      const messages={1:'Доступ к геолокации закрыт. Разрешите его в настройках сайта и повторите.',
        2:'Устройству не удалось определить местоположение. Проверьте службу геолокации и повторите.',
        3:'Устройство не ответило вовремя. Попробуйте определить местоположение ещё раз.'};
      setLocationError(messages[error.code]||'Не удалось определить местоположение. Попробуйте ещё раз.');
      setLocating(false);
    },{enableHighAccuracy:true,timeout:12000,maximumAge:0});
  }
  const water=stops.reduce((total,s)=>total+s.water,0);
  const tripWater=active?.stops.reduce((sum,s)=>sum+s.water,0)??0;
  const depot=active?.base??base;
  const links=active?routeLinks(active,depot,workRoute&&active.status==='active',routingPreview?.origin_point):[];
  const trip=workRoute&&day.trips.find(t=>String(t.id)===active?.id);
  const tripStarted=driverToday&&trip?.status==='active';
  const next=tripStarted?destination:null;
  const canStart=driverToday&&trip?.status==='planned'&&
    day.trips.find(t=>t.shift_id===trip.shift_id&&t.status!=='returned')?.id===trip.id&&
    day.shifts.some(s=>s.id===trip.shift_id&&['confirmed','active'].includes(s.status));
  const showList=active&&(listShown||listOnly);
  async function applyRoute(){
    const {order_id,version}=routingPreview;
    const signature=JSON.stringify([active.id,order_id,version]);
    if(routeWrite.current?.signature!==signature)routeWrite.current={signature,key:crypto.randomUUID(),
      body:{order_id,version,position:position??undefined,automatic:!routingPreview.pinned}};
    setApplying(true);setApplyMessage('');
    try{
      await send('/trips/'+active.id+'/route-order',routeWrite.current.body,'POST',routeWrite.current.key);
      await reload();routeWrite.current=null;setApplyMessage('Порядок доставки сохранён.');
    }catch(error){setApplyMessage(error.message);}
    finally{setApplying(false);}
  }
  return <section className="atlas" aria-label="План рейсов на карте">
    <header className="atlas-summary">
      <div className="atlas-stats">{[['Рейсов',shown.length],['Точек',stops.length],['Вода',number.format(water)+' бут.'],['Вес воды',number.format(water*20)+' кг']].map(([label,value],i)=>
        <div key={label}><span>{label}</span><strong className={i>=2?'measure':undefined}>{value}</strong></div>)}</div>
      <div className="atlas-actions">
        <button onClick={changeDemo}>{demo?'Вернуться к рабочим рейсам':'Учебный пример'}</button>
        {(!workRoute||!listOnly)&&<button disabled={locating} onClick={locate}><Icon name="pin"/>Моё местоположение</button>}
      </div>
    </header>
    {demo&&<p className="atlas-note" role="status">Учебный пример · девять районов Москвы. Для работы с заказами вернитесь к рабочим рейсам.</p>}
      {!workRoute&&!demo&&shown.some(t=>t.status==='active')&&<div className="atlas-live">
        <strong>Геопозиции на рейсах</strong>
        {tracking.unavailable?<p className="sub">Связь с сервером прервана. Обновление повторится автоматически.</p>:
          <ul className="atlas-live-crews">{shown.filter(t=>t.status==='active').map(t=>{
            const fix=tracked.find(p=>String(p.trip_id)===t.id);
            return <li key={t.id}><div>
              <strong>{fix?.driver_name??t.label}</strong>
              <small>{fix?<>
                {fix.stale?'Последняя отметка':'В эфире'} в {locationTime.format(new Date(fix.observed_at))}
                {' · точность '+Math.ceil(fix.accuracy)+' м'}
              </>:'Ожидаем геопозицию от экспедитора'}</small>
            </div>{fix&&<button aria-pressed={followTripId===t.id} onClick={()=>{
              setFollowing(followTripId===t.id?null:t.id);setChosen(t.id);setPoint(null);
            }}>{followTripId===t.id?'Остановить слежение':'Следить на карте'}</button>}</li>;
          })}</ul>}
      </div>}
      {active&&<div className="atlas-control">
        <label>Выбранный рейс<select value={active.id} onChange={e=>{setFollowing(null);setChosen(e.target.value);setPoint(null);}}>
          {trips.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
        <button aria-pressed={only} onClick={()=>setOnly(v=>!v)}>{only?'Показать все рейсы':'Только этот рейс'}</button>
        {workRoute?<div className="actions atlas-list-toggle" role="group" aria-label="Вид маршрута">
          <button aria-pressed={!listOnly} onClick={()=>setListOnly(false)}>Карта</button>
          <button aria-pressed={listOnly} onClick={()=>setListOnly(true)}>Список точек</button>
        </div>:<button aria-expanded={listShown} className="atlas-list-toggle" onClick={()=>setListShown(v=>!v)}>{listShown?'Скрыть список':'Показать список'}</button>}
      </div>}
      {(tripStarted||canStart)&&<section className="atlas-live atlas-next" aria-label="Действия по рейсу">
        {next&&<><strong>Следующая точка</strong><p>{next.address}</p>
          <p>Окно доставки {minuteText(next.start)}–{minuteText(next.end)} · {next.arrived?'Прибытие отмечено':'Расчётное прибытие '+minuteText(next.eta)}</p></>}
        {tripStarted&&!next&&<><strong>Возврат на базу</strong><p>{depot.label}</p></>}
        <div className="actions">
          {next&&<button className="primary" onClick={()=>onOpen(Number(next.id))}>Открыть следующую точку</button>}
          {routingPreview?.order_id&&<button disabled={applying} onClick={applyRoute}>Сохранить порядок доставки</button>}
          {canStart&&<button className="primary" onClick={()=>onDriverAction('start',trip)}>Проверить загрузку и выехать</button>}
          {tripStarted&&!next&&<button className="primary" onClick={()=>onDriverAction('return',trip)}>Отметить возврат</button>}
          {tripStarted&&<button onClick={()=>onDriverAction('sale',trip)}>Продажа на месте</button>}
          {tripStarted&&<button onClick={()=>onDriverAction('pump-sale',trip)}>Продажа помпы</button>}
          {next&&!next.arrived&&<StopNavigation address={next.address} lat={next.lat} lon={next.lon}/>}
          {tripStarted&&!next&&<StopNavigation address={depot.label} lat={depot.lat} lon={depot.lon}/>}
        </div>
        {routingPreview&&<p role="status">{applyMessage||routingPreview.reason||{
          live:'Маршрут от текущей геопозиции.',last_stop:'Маршрут от последней посещённой точки.',
          base:'Маршрут от базы. Включите геолокацию для расчёта от телефона.',
        }[routingPreview.origin]}</p>}
        {workRoute&&tripStarted&&<div className="actions">{links.map(link=><a key={link.url}
          target="_blank" rel="noopener noreferrer" href={link.url}>{link.label} ↗</a>)}</div>}
      </section>}
      {active?.status==='active'&&live&&<p className="atlas-note" role="status">{{
        ready:'Синим на карте показан текущий путь · '+(live.target?.address||'Возврат на базу'),
        rerouting:'Перестраиваем путь от текущей геопозиции.',
        missing_target:'Для текущей цели нужны координаты.',
        waiting_location:'Для текущего пути нужна точная геопозиция экспедитора.',
        unavailable:'Сервис дорожных маршрутов временно недоступен.',
        disabled:'Расчёт пути по дорогам отключён на сервере.',
      }[live.status]}</p>}
      <div className="atlas-location" role="status" aria-live="polite">
        {locating?'Определяем местоположение…':locationError}
        {!locating&&location&&<span>{locationError?' Последняя отметка':'Местоположение определено'} в {locationTime.format(locatedAt)} · точность <b className="measure">{number.format(Math.ceil(location.accuracy))} м</b></span>}
      </div>
      {!active&&<Empty title="На этот день рейсов пока нет" detail={workRoute?
        (day.shifts.some(s=>!s.published)?'Маршрут на завтра публикуется с 18:00 по времени базы.':'Назначенные рейсы появятся здесь.'):
        'Распределите заказы в разделе «Маршруты» или откройте учебный пример.'}/>}
      {active&&<RoadSummary road={road} retry={routingPreview?()=>setRouteRetry(n=>n+1):retry}/>}
      {missingPoints>0&&!listOnly&&<p className="atlas-note">Точек без координат: {missingPoints}. Все остановки доступны в режиме «Схема».</p>}
      <div className={'atlas-work'+(!showList||listOnly?' atlas-wide':'')+(listOnly?' atlas-list-only':'')}>
        {showList&&<aside className="atlas-list" aria-label="Остановки выбранного рейса">
          <div className="atlas-trip"><h2>{active.label}</h2><p>{active.crew}</p>
            <strong>{active.stops.length} точ. · <span className="measure">{number.format(tripWater)} бут. · {number.format(tripWater*20)} кг</span></strong></div>
          <ol>{active.stops.map(s=><li key={s.id}>
            <button aria-pressed={selected?.id===s.id} onClick={()=>choosePoint(active.id,s.id)}>
              <span className="atlas-number" style={{backgroundColor:palette[active.colorIndex]}}>{s.position}</span>
              <span><strong>{s.address}</strong><small>{s.name} · <b className="measure">{s.water} бут.</b></small>
                {s.start!=null&&s.end!=null&&<small>Окно доставки {minuteText(s.start)}–{minuteText(s.end)}</small>}
                {s.eta!=null&&<small>Расчётное прибытие {minuteText(s.eta)}</small>}
                {workRoute&&(s.status!=='assigned'||s.arrived||next?.id===s.id)&&
                  <small>{s.status==='delivered'?(s.paid?'Доставлено · оплачено':'Доставлено · без оплаты'):
                    s.status==='failed'?'Доставка не состоялась':s.arrived?'Прибытие отмечено':'Следующая точка'}</small>}
                {incoming.has(s.id)&&<RoadLeg leg={incoming.get(s.id)} from={{base:'От базы',origin:'От начала маршрута'}[incoming.get(s.id).from_id]
                  ??'От точки '+positions.get(String(incoming.get(s.id).from_id))}/>}</span>
            </button>
            {selected?.id===s.id&&<div className="atlas-stop-actions">{s.phone&&<a href={'tel:'+s.phone.replace(/[^+0-9]/g,'')}>{s.phone}</a>}
              {!demo&&<button onClick={()=>onOpen(Number(s.id))}>Заказ № {s.id}</button>}
              {!demo&&driver&&s.status==='assigned'&&<StopNavigation address={s.address} lat={s.lat} lon={s.lon}/>}
              {!demo&&!validPoint(s)&&onEdit&&s.status==='assigned'&&['planned','active'].includes(active.status)&&
                <button onClick={()=>onEdit(Number(s.id))}>Указать координаты</button>}</div>}
          </li>)}</ol>
          <div className="atlas-external">{incoming.has('base')&&<RoadLeg leg={incoming.get('base')} from="Возврат на базу"/>}
            {!tripStarted&&links.map(link=><a key={link.url} target="_blank" rel="noopener noreferrer" href={link.url}>{link.label} ↗</a>)}
            <small>{!links.length?'Для маршрута в Яндекс Картах укажите координаты остановок.':
              !validPoint(depot)?'Координаты базы не заданы.':tripStarted?'Яндекс Карты откроют оставшиеся остановки в указанном порядке.':'Маршрут начинается и заканчивается на базе.'}</small></div>
        </aside>}
        {!listOnly&&<div className="atlas-map">
          <div className="atlas-map-tools"><button type="button" aria-expanded={expanded} onClick={()=>setExpanded(true)}>
            <Icon name="expand"/>На весь экран
          </button></div>
          {expanded?<Dialog className="atlas-fullscreen" title="Карта рейсов" close={closeMap}>
            <MapFrame payload={payload} select={choosePoint} onEscape={closeMap}/>
          </Dialog>:<MapFrame payload={payload} select={choosePoint}/>}
        </div>}
      </div>
      {workRoute&&locationControls}
  </section>;
}
