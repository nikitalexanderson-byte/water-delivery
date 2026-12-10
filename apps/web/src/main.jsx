import React,{ useCallback,useEffect,useRef,useState } from 'react';
import {createRoot} from 'react-dom/client';
import {isAndroidOffice,request} from './api';
import {Brand,Icon} from './ui';
import {Journal,NewOrder,OrderDetail} from './Orders';
import {Dispatch} from './Dispatch';
import {DriverOperations,DriverOrderUpdates,DriverShift,DriverStopActions} from './DriverShift';
import {DriverTrackingPanel,useDriverTracking} from './DriverTracking';
import {Reports} from './Reports';
import {Resources} from './Resources';
import {TripStockCorrection} from './TripStockCorrection';
import {PasswordDialog} from './PasswordDialog';
import {Catalog,ProductDialog,PumpPriceDialog} from './Catalog';
import {Registration} from './Registration';
import {Sidebar,DayToolbar,MobileWorkspaceMenu,titles} from './WorkspaceShell';
import {Customers} from './Customers';
import {OrderCalendar} from './OrderCalendar';
import {TeamDialog} from './Teams';
import {Login,TeamOnboarding} from './Access';
import './styles.css';
import './workspace.css';
import './teams.css';
import './driver.css';

const RouteAtlas=React.lazy(()=>import('./RouteAtlas').then(module=>({default:module.RouteAtlas})));

function loadSession() {
  try {
    const session=JSON.parse(sessionStorage.getItem('farvater.session'));
    return session?.user.role==='dispatcher'?{...session,user:{...session.user,role:'operator'}}:session;
  } catch { return null; }
}

function workspaceLocation(role){
  if(role==='receiver')return {tab:'report',demo:false};
  const params=new URLSearchParams(location.search);
  const view=params.get('view');
  const valid=Object.hasOwn(titles,view)&&!(view==='report'&&role!=='manager')&&
    (view!=='shift'||role==='driver')&&
    (role!=='driver'||['shift','orders','atlas'].includes(view));
  return {tab:valid?view:'orders',demo:view==='atlas'&&params.get('example')==='1'};
}

function Workspace({session,exit,theme,toggle}) {
  const {token,user}=session;
  const [{tab,demo},setView]=useState(()=>workspaceLocation(user.role));
  const [date,setDate]=useState('');
  const [config,setConfig]=useState(null);
  const [snapshot,setSnapshot]=useState(null);
  const [configError,setConfigError]=useState('');
  const [dayError,setDayError]=useState(null);
  const [actionError,setActionError]=useState('');
  const [message,setMessage]=useState('');
  const [dialog,setDialog]=useState(null);
  const [driverAction,setDriverAction]=useState(null);
  const [version,setVersion]=useState(0);
  const refresh=()=>setVersion(v=>v+1);
  const response=useCallback(async(path,options={})=>{
    try{return await request(path,{...options,token});}catch(err){if(err.status===401)exit('Сессия истекла. Войдите повторно.');throw err;}
  },[token,exit]);
  const get=useCallback((path,signal)=>response(path,{signal}),[response]);
  const send=useCallback((path,body,method='POST',key)=>response(path,{method,body,key}),[response]);
  const day=snapshot?.date===date?snapshot.data:null;
  const error=actionError||(dayError?.date===date?dayError.message:'')||configError;
  const editable=['operator','manager'].includes(user.role);
  const administrator=user.role==='manager';
  const receiver=user.role==='receiver';
  const canPlan=editable;
  const driver=user.role==='driver';
  const driverToday=driver&&date===config?.today;
  const activeTrip=driverToday&&day?.trips.find(t=>t.status==='active');
  const tracking=useDriverTracking(activeTrip?.id,send);
  const latestDate=useRef(date);latestDate.current=date;
  const dayRequest=useRef(0);
  const appliedDayRequest=useRef(0);
  const loadDay=useCallback(async(targetDate,signal)=>{
    const requestId=++dayRequest.current;
    const path=receiver?'/reception?date='+targetDate:'/day?date='+targetDate+'&include_customers=false';
    const data=await get(path,signal);
    if(!signal?.aborted&&latestDate.current===targetDate&&requestId>appliedDayRequest.current){
      appliedDayRequest.current=requestId;
      setSnapshot({date:targetDate,data,updatedAt:new Date()});
      setDayError(null);
    }
  },[get,receiver]);
  const reloadDriverDay=()=>loadDay(date);
  useEffect(()=>{
    const controller=new AbortController();
    get('/config',controller.signal).then(c=>{if(!controller.signal.aborted){setConfig(c);setDate(d=>d||c.today);setConfigError('');}})
      .catch(err=>{if(!controller.signal.aborted)setConfigError(err.message);});
    return ()=>controller.abort();
  },[get,version]);
  useEffect(()=>{
    if(!date)return;
    const controller=new AbortController();
    let pending=false;
    async function load(){
      if(pending||controller.signal.aborted)return;
      pending=true;
      try{
        await loadDay(date,controller.signal);
      }catch(err){
        if(!controller.signal.aborted&&latestDate.current===date)setDayError({date,message:err.message});
      }finally{pending=false;}
    }
    load();
    const timer=setInterval(()=>{if(document.visibilityState==='visible')load();},20000);
    const visible=()=>{if(document.visibilityState==='visible')load();};
    document.addEventListener('visibilitychange',visible);
    return ()=>{controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
  },[date,version,loadDay]);
  function saved(targetDate,note){setDialog(null);setMessage(note);setDate(targetDate);refresh();}
  function navigate(id,example=false){
    if(tab===id&&demo===example)return;
    const url=new URL(location.href);
    if(id==='orders')url.searchParams.delete('view');else url.searchParams.set('view',id);
    if(example&&id==='atlas')url.searchParams.set('example','1');else url.searchParams.delete('example');
    history.pushState(null,'',url);setView({tab:id,demo:example});setMessage('');setActionError('');setDialog(null);setDriverAction(null);
  }
  useEffect(()=>{
    const back=()=>{setView(workspaceLocation(user.role));setDialog(null);setDriverAction(null);setMessage('');setActionError('');};
    window.addEventListener('popstate',back);
    return ()=>window.removeEventListener('popstate',back);
  },[user.role]);
  async function logout(){
    setDialog(null);setActionError('');
    if(tracking.active)await tracking.stop();
    try{await send('/logout',{});exit('');}catch(err){setActionError(err.message);}
  }
  function mobileNavigate(id){
    navigate(id);setDialog(null);
    window.scrollTo(0,0);
    requestAnimationFrame(()=>document.getElementById('workspace')?.focus({preventScroll:true}));
  }
  const order=dialog?.id!=null&&day?.orders.find(o=>o.id===dialog.id);
  const orderTrip=order&&day.trips.find(t=>t.id===order.trip_id);
  const global=tab==='catalog'||tab==='customers';
  const mobileMenu=['sections','profile'].includes(dialog?.kind)?dialog.kind:null;
  const changePassword=()=>setDialog({kind:'password'});
  const openOrder=id=>setDialog({kind:'order',id});
  const editOrder=(previous,locate=false)=>setDialog({kind:'edit',previous,locate});
  const openDriverAction=(kind,target,stop)=>{setMessage('');setDriverAction({kind,target,stop});};
  const readyForReception=administrator&&tab==='report'?day?.shifts.filter(shift=>{
    const trips=day.trips.filter(trip=>trip.shift_id===shift.id);
    return shift.status==='active'&&trips.length>0&&trips.every(trip=>trip.status==='returned');
  }):undefined;
  return <div className="app-shell"><a className="skip" href="#workspace">К рабочей области</a>
    <Sidebar user={user} tab={tab} navigate={navigate} mobileNavigate={mobileNavigate} openMenu={kind=>setDialog({kind})} menu={mobileMenu}
      theme={theme} toggle={toggle} password={changePassword} logout={logout} privacy={config?.privacy_available}/>
    <div className="work-area"><DayToolbar config={config} date={date} choose={d=>{setDate(d);setMessage('');setDriverAction(null);}} global={global} refresh={refresh} updatedAt={snapshot?.updatedAt}/>
    <main id="workspace" tabIndex="-1"><header className="page-head"><div><h1>{receiver?'Приёмка смен':tab==='orders'&&driver?'Мои заказы':titles[tab]}</h1>
      {date&&!global&&<p className="sub long-date">{new Intl.DateTimeFormat('ru-RU',{weekday:'long',day:'numeric',month:'long',year:'numeric'}).format(new Date(date+'T12:00:00'))}</p>}</div>
      <div className="actions page-actions">
    {(editable||driver)&&tab==='orders'&&<button className="primary" disabled={!day} onClick={()=>setDialog({kind:'new'})}><Icon name="plus"/>Новый заказ</button>}
    {tab==='orders'&&<button disabled={!day} onClick={()=>setDialog({kind:'calendar'})}><Icon name="calendar"/>Календарь заказов</button>}
    {tab==='orders'&&user.role!=='driver'&&<button disabled={!config} onClick={()=>setDialog({kind:'team'})}><Icon name="customers"/>Команда</button>}
    {tab==='routes'&&administrator&&<button className="primary" disabled={!day} onClick={()=>setDialog({kind:'employee'})}><Icon name="plus"/>Добавить сотрудника</button>}
    {canPlan&&tab==='routes'&&<button disabled={!day} onClick={()=>setDialog({kind:'resources'})}><Icon name="truck"/>Смены и машины</button>}
    {tab==='routes'&&administrator&&<button disabled={!day} onClick={()=>setDialog({kind:'vehicle'})}><Icon name="plus"/>Добавить машину</button>}
    {administrator&&tab==='catalog'&&<button className="primary" disabled={!day} onClick={()=>setDialog({kind:'product'})}><Icon name="plus"/>Новый бренд</button>}
  </div></header>
  {error&&<p className="error" role="alert">{error}{day?' Показаны последние полученные данные.':''}</p>}
  {message&&<p className="success" role="status">{message}</p>}
  {day&&user.role==='driver'&&<DriverOrderUpdates key={user.id+':'+date} day={day} userId={user.id} date={date}
    today={driverToday} send={send} reload={reloadDriverDay} onOpen={openOrder}/>}
  {day&&tab==='orders'&&administrator&&!day.products.some(p=>p.active)&&
    <p className="notice">Чтобы принять первый заказ, <button className="link-button" onClick={()=>navigate('catalog')}>добавьте бренд воды в каталог</button>.</p>}
  {!day&&!error&&<p role="status">Загружаем данные дня…</p>}
  {day&&tab==='orders'&&<Journal day={day} driver={driver} operator={user.role==='operator'}
    onOpen={id=>setDialog({kind:'order',id})} onRoutes={()=>navigate(driver?'atlas':'routes')}/>}
  {day&&config&&tab==='shift'&&user.role==='driver'&&<DriverShift key={date} day={day} date={date}
    config={config} get={get} send={send} reload={reloadDriverDay}
    onMap={()=>navigate('atlas')} onOpen={openOrder} open={openDriverAction}/>}
  {day&&tab==='customers'&&editable&&<Customers get={get} onRepeat={previous=>setDialog({kind:'new',previous})}/>}
  {day&&tab==='routes'&&<Dispatch key={date} day={day} date={date} config={config} canPlan={canPlan} get={get} send={send} refresh={refresh} onOpen={openOrder} onEdit={editable?editOrder:undefined}
    onCorrectStock={(trip,shift)=>setDialog({kind:'stock-correction',trip,shift})}/>}
  {day&&tab==='atlas'&&<React.Suspense fallback={<p role="status">Открываем карту рейсов…</p>}><RouteAtlas key={date+':'+demo} day={day} date={date} config={config} get={get} demo={demo} setDemo={next=>navigate('atlas',next)} onOpen={openOrder}
    driver={driver} driverToday={driverToday} onDriverAction={openDriverAction} response={response} send={send} reload={reloadDriverDay}
    trackingActive={tracking.active} trackingFix={tracking.fix}
    locationControls={activeTrip&&<DriverTrackingPanel tracking={tracking}/>}
    onEdit={editable?id=>editOrder(day.orders.find(o=>o.id===id),true):undefined}/></React.Suspense>}
  {day&&tab==='report'&&<Reports key={date} reports={day.reports} date={date} send={send}
    download={path=>response(path,{csv:true})} refresh={refresh} reception={receiver?day.shifts:null} readyForReception={readyForReception}
    onReceive={shift=>openDriverAction('settle',shift)}/>}
  {day&&tab==='catalog'&&<Catalog products={day.products||[]} canEdit={administrator} edit={product=>setDialog({kind:'product',product})}
    pumpPrice={day.pump_price} editPump={()=>setDialog({kind:'pump-price'})}/>}
  </main></div>
  {mobileMenu&&<MobileWorkspaceMenu kind={mobileMenu} user={user} tab={tab} navigate={mobileNavigate} theme={theme}
    toggle={toggle} password={changePassword} logout={logout} close={()=>setDialog(null)} privacy={config?.privacy_available}/>}
  {dialog?.kind==='password'&&<PasswordDialog send={send} close={()=>setDialog(null)} exit={exit}/>}
  {dialog?.kind==='team'&&<TeamDialog user={user} get={get} send={send} config={config} close={()=>setDialog(null)}
    onBase={async()=>{setConfig(await get('/config'));refresh();}}/>}
  {dialog?.kind==='calendar'&&<OrderCalendar get={get} date={date} today={config.today} close={()=>setDialog(null)}
    choose={chosen=>{setDialog(null);setDate(chosen);setMessage('');}}
    open={order=>{setDate(order.date);setDialog({kind:'order',id:order.id});setMessage('');}}/>}
  {day&&(dialog?.kind==='new'||dialog?.kind==='edit')&&<NewOrder date={dialog.kind==='edit'?dialog.previous.date:date} editing={dialog.kind==='edit'} previous={dialog.previous} locate={dialog.locate} get={get} products={day.products||[]} config={config} send={send} close={()=>setDialog(null)} saved={saved} driver={driver}/>}
  {day&&dialog?.kind==='product'&&<ProductDialog product={dialog.product} send={send} close={()=>setDialog(null)} saved={note=>saved(date,note)}/>}
  {day&&dialog?.kind==='pump-price'&&<PumpPriceDialog pumpPrice={day.pump_price} send={send} close={()=>setDialog(null)} saved={note=>saved(date,note)}/>}
  {day&&dialog?.kind==='resources'&&<Resources date={date} get={get} send={send} close={()=>setDialog(null)} refresh={saved} canEditVehicles={administrator}/>}
  {day&&dialog?.kind==='stock-correction'&&<TripStockCorrection trip={dialog.trip} shift={dialog.shift} products={day.products}
    send={send} close={()=>setDialog(null)} saved={note=>saved(date,note)}/>}
  {day&&['employee','vehicle'].includes(dialog?.kind)&&<Registration kind={dialog.kind} send={send} close={()=>setDialog(null)} saved={note=>saved(date,note)}/>}
  {order&&dialog?.kind==='order'&&<OrderDetail key={order.id} order={order} trip={orderTrip} shift={day.shifts.find(s=>s.id===order.shift_id)} shifts={day.shifts} canPlan={canPlan} editable={editable} send={send} close={()=>setDialog(null)} saved={saved} repeat={previous=>setDialog({kind:'new',previous})} edit={editOrder}
    canUseActiveTrip={canPlan&&date===config?.today&&day.trips.some(t=>t.status==='active')}
    driverActions={driver&&<DriverStopActions order={order} trip={orderTrip} products={day.products} today={driverToday} open={openDriverAction}/>}/>}
  {(driver||receiver)&&day&&config&&<DriverOperations key={date} action={driverAction} day={day} config={config} send={send} reload={reloadDriverDay} receiver={receiver}
    onClose={()=>setDriverAction(null)} onSaved={note=>{setDriverAction(null);setMessage(note);}}/>}
  </div>;
}

const emptyDay={orders:[],trips:[],shifts:[]};
const publicGet=(path,signal)=>request(path,{signal});

function App() {
  const [session,setSession]=useState(loadSession);
  const [initialError,setInitialError]=useState('');
  const [publicConfig,setPublicConfig]=useState(null);
  const showMap=new URLSearchParams(location.search).has('public-map');
  const [theme,setTheme]=useState(()=>localStorage.getItem('farvater.theme') || (matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light'));
  useEffect(()=>{document.documentElement.dataset.theme=theme;localStorage.setItem('farvater.theme',theme);},[theme]);
  const exit=useCallback(hint=>{
    sessionStorage.removeItem('farvater.session');
    if(isAndroidOffice()){
      window.location.replace('/__farvater_android/signed-out');
      return;
    }
    setSession(null);setInitialError(hint);
  },[]);
  const login=value=>{sessionStorage.setItem('farvater.session',JSON.stringify(value));setSession(value);};
  useEffect(()=>{
    if(session&&!showMap)return;
    const controller=new AbortController();
    publicGet('/config',controller.signal).then(setPublicConfig).catch(err=>{if(!controller.signal.aborted)setInitialError(err.message);});
    return ()=>controller.abort();
  },[session,showMap]);
  if(showMap)return <div className="team-shell"><header className="team-bar"><Brand/><a href="/">К рабочему кабинету</a></header>
    <main className="public-atlas"><h1>Учебная карта рейсов</h1>{!publicConfig?(initialError?<p role="alert">{initialError}</p>:<p role="status">Загружаем карту…</p>):
      <React.Suspense fallback={<p role="status">Открываем карту…</p>}>
        <RouteAtlas day={emptyDay} config={publicConfig} get={publicGet} demo setDemo={()=>{location.href='/';}}/>
      </React.Suspense>}</main></div>;
  if(session?.user.team_id===null)return <TeamOnboarding session={session} updated={login} exit={exit}/>;
  return session?<Workspace session={session} theme={theme} toggle={()=>setTheme(t=>t==='dark'?'light':'dark')} exit={exit}/>:
    <Login onLogin={login} initialError={initialError} registration={publicConfig?.registration_enabled} privacy={publicConfig?.privacy_available}/>;
}
createRoot(document.getElementById('root')).render(<App/>);
