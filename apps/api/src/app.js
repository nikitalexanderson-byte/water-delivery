import express from 'express';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {rows,one,writeLock} from './db.js';
import {digest,passwordHash,passwordMatches,ensure} from './auth.js';
import {calendar} from './config.js';
import {dayView,audit,receptionDay} from './day.js';
import {orderArchive,orderCalendar} from './order-calendar.js';
import {findCustomers,readCustomerHistory} from './customers.js';
import {createPlaceSearch,PlaceSearchError} from './places.js';
import {createRoadRouter,exampleStops,tripStops} from './road-routes.js';
import {createOrder,allocate,changeOrder,bringForward,planToday,moveIntoActiveTrip,refreshShiftPlan,suggestAssignments,decideTripLoad,nextDeliveryContext} from './orders.js';
import {ownTrip,confirmShift,startTrip,correctTripStock,requestTripLoad,arrive,deliver,returnTrip,sellPump,settle} from './execution.js';
import {reportCsv} from './csv.js';
import {catalog,createProduct,editProduct} from './products.js';
import {failDelivery,onSiteSale} from './outcomes.js';
import {beginSession,inviteMember,joinTeam,members,register,staffActivity,teamUserColumns} from './teams.js';
import * as v from './validation.js';
import {appRelease} from './app-release.js';
import {currentLocations,updateLocation} from './tracking.js';
import {addBase,chooseBase,teamBases,trainingDepot} from './bases.js';
import {prepareTrafficForecast,forecastRouting} from './traffic-forecast.js';
import {maxTripWater,recommendNextDelivery} from './routing.js';
import {privacyPages} from './privacy.js';

const office=['operator','manager'];
const administrators=['manager'];
const drivers=['driver'];
const reception=['receiver'];
const uuid=z.uuid();
const idOf=req=>v.id.parse(Number(req.params.id));
const blank=z.object({});
const denied='Недостаточно прав для этого действия';
const noTeamPaths=new Set(['/me','/logout','/password','/teams/join']);
const receptionPath=/^\/(?:reception|shifts\/\d+\/settle|reports\/\d+\/review)$/;
const registration=z.object({email:z.email().max(254).transform(v=>v.toLowerCase()),
  name:z.string().trim().min(1).max(120),password:z.string().min(10).max(128),role:v.staffRole,code:v.invitationCode});
const locationSample=z.object({lat:z.number().min(-90).max(90),lon:z.number().min(-180).max(180),
  accuracy:z.number().min(0).max(10000),bearing:z.number().min(0).lt(360).nullable()}).and(z.union([
    z.object({age_ms:z.number().int().min(0).max(45000)}),z.object({observed_at:z.iso.datetime()}),
  ]));
const baseInput=z.object({address:z.string().trim().max(300),lat:z.number().min(-90).max(90).nullable(),
  lon:z.number().min(-180).max(180).nullable()}).refine(p=>(p.lat===null)===(p.lon===null),'Укажите широту и долготу вместе.');

const tokenDigest=req=>{
  const token=req.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  return token?digest(token):null;
};

export function createApp({db,config:settings,clock=()=>new Date(),placeFetch=fetch,roadFetch=fetch,matrixFetch=fetch}){
  const app=express();
  const getAppRelease=appRelease(settings.apkDownloadPath);
  const searchPlaces=createPlaceSearch(settings.geocoder,{fetchImpl:placeFetch});
  const roadRoute=createRoadRouter(settings.roadRouter,{fetchImpl:roadFetch});
  const config={...settings,routing:{...settings.routing,mapProvider:roadRoute.planningMap(settings,settings.routing)}};
  app.disable('x-powered-by');
  if(config.trustProxyHops)app.set('trust proxy',config.trustProxyHops);
  app.use(express.json({limit:'32kb'}));
  app.use((req,res,next)=>{
    res.set('X-Content-Type-Options','nosniff');
    res.set('Referrer-Policy','no-referrer');
    if(req.path.startsWith('/api/')) res.set('Cache-Control','no-store');
    next();
  });
  app.get('/health/ready',async(req,res)=>{
    await db.transaction(tx=>tx.query('SELECT 1 FROM migrations LIMIT 1'));
    res.json({ok:true});
  });
  app.get('/api/app-release',async(req,res)=>{
    const release=await getAppRelease();
    ensure(release,'Подписанное обновление пока недоступно.',404);
    res.json(release);
  });
  async function sessionTeam(req){
    const session=tokenDigest(req);
    return session&&db.transaction(tx=>one(tx,`SELECT a.team_id,t.base_address,t.base_lat,t.base_lon
      FROM sessions s JOIN accounts a ON a.id=s.account_id LEFT JOIN teams t ON t.id=a.team_id
      WHERE s.digest=$1 AND s.expires_at>now()`,[session]));
  }
  app.get('/api/config',async(req,res)=>{
    const {today,tomorrow}=calendar(config,clock());
    const depot=teamConfig(await sessionTeam(req));
    const training=trainingDepot(depot);
    res.json({today,tomorrow,timezone:config.timezone,base_address:depot.address,base_lat:depot.lat,
      base_lon:depot.lon,example_base_address:training.address,example_base_lat:training.lat,example_base_lon:training.lon,
      water_price:config.price,shell_price:config.shellPrice,map_provider:'demo',map_tiles_enabled:config.mapTilesEnabled??false,
      geocoder_enabled:config.geocoder.enabled,registration_enabled:config.registrationEnabled,
      privacy_available:Boolean(config.privacy?.controller&&config.privacy.email&&config.privacy.retention)});
  });
  app.get('/api/road-routes/example/:id',async(req,res)=>{
    res.json(await roadRoute(exampleStops(req.params.id),trainingDepot(teamConfig(await sessionTeam(req)))));
  });

  const attempts=new Map();
  const dummyHash=passwordHash(randomBytes(32).toString('hex'));
  app.post('/api/login',async(req,res)=>{
    const {email,password}=v.login.parse(req.body);
    const key=req.ip;
    const now=Date.now();
    for(const [ip,bucket] of attempts) if(bucket.until<=now) attempts.delete(ip);
    const bucket=attempts.get(key)||{n:0,until:now+60000};
    ensure(bucket.n<24,'Слишком много попыток входа. Повторите через минуту',429);
    bucket.n++;
    attempts.set(key,bucket);
    const value=await db.transaction(async tx=>{
      const user=await one(tx,`SELECT ${teamUserColumns},a.password_hash FROM accounts a
        LEFT JOIN teams t ON t.id=a.team_id WHERE a.email=$1 FOR SHARE OF a`,[email]);
      const ok=await passwordMatches(password,user?.password_hash??await dummyHash);
      ensure(user && ok,'Проверьте email и пароль',401);
      delete user.password_hash;
      return beginSession(tx,user,config.sessionHours);
    });
    bucket.n--;
    res.json(value);
  });
  const signups=new Map();
  app.post('/api/register',async(req,res)=>{
    ensure(config.registrationEnabled,'Регистрация отключена администратором.',403);
    const input=registration.parse(req.body);
    const now=Date.now();
    for(const [ip,bucket] of signups)if(bucket.until<=now)signups.delete(ip);
    const key=req.ip;
    const bucket=signups.get(key)||{count:0,until:now+60000};
    ensure(bucket.count<12,'Слишком много регистраций. Повторите через минуту.',429);
    bucket.count++;
    signups.set(key,bucket);
    res.status(201).json(await db.transaction(tx=>register(tx,input,config.sessionHours)));
  });
  app.use('/api',async(req,res,next)=>{
    req.session=tokenDigest(req);
    ensure(req.session,'Войдите в кабинет',401);
    req.user=await db.transaction(tx=>one(tx,`SELECT ${teamUserColumns},t.base_address,t.base_lat,t.base_lon FROM sessions s JOIN accounts a ON a.id=s.account_id
      LEFT JOIN teams t ON t.id=a.team_id
      WHERE s.digest=$1 AND s.expires_at>now()`,[req.session]));
    ensure(req.user,'Сессия завершена. Войдите снова',401);
    ensure(req.user.team_id!==null||noTeamPaths.has(req.path),'Примите приглашение в команду.',403);
    ensure(req.user.role!=='receiver'||noTeamPaths.has(req.path)||receptionPath.test(req.path),denied,403);
    next();
  });
  // Serialize operational writes for the small fleet. PostgreSQL row locks also cover multiple API processes.
  function action(path,roles,schema,handler,{repeat=false,method='post',prepare}={}){
    app[method]('/api'+path,async(req,res)=>{
      ensure(!roles||roles.includes(req.user.role),denied,403);
      const input=schema.parse(req.body??{});
      const key=req.get('Idempotency-Key');
      if(repeat) ensure(key && uuid.safeParse(key).success,'Нужен Idempotency-Key в формате UUID',400);
      // Optional keys allow office clients to safely retry creation as well.
      if(key) ensure(uuid.safeParse(key).success,'Некорректный Idempotency-Key',400);
      const signature=key&&digest(req.method+' '+req.path+' '+JSON.stringify(input));
      const priorRequest=key&&prepare&&await db.transaction(tx=>one(tx,'SELECT 1 FROM requests WHERE actor=$1 AND key=$2',[req.user.id,key]));
      const prepared=prepare&&!priorRequest?await prepare(req.user,input):null;
      const result=await db.transaction(async tx=>{
        await writeLock(tx);
        ensure(await one(tx,'SELECT 1 FROM sessions WHERE digest=$1 AND expires_at>now()',[req.session]),'Сессия завершена',401);
        if(key){
          const prior=await one(tx,'SELECT signature,result FROM requests WHERE actor=$1 AND key=$2',[req.user.id,key]);
          if(prior){ ensure(prior.signature===signature,'Ключ запроса уже использован для других данных');return prior.result; }
        }
        const base=req.user.team_id===null?null:await one(tx,'SELECT base_address,base_lat,base_lon FROM teams WHERE id=$1',[req.user.team_id]);
        const result=await handler(tx,{...req.user,...base},input,req,prepared);
        if(key) await tx.query('INSERT INTO requests VALUES($1,$2,$3,$4)',[req.user.id,key,signature,JSON.stringify(result)]);
        return result;
      });
      res.json(result);
    });
  }
  app.get('/api/me',(req,res)=>res.json(req.user));
  app.get('/api/team',async(req,res)=>{
    ensure(office.includes(req.user.role),denied,403);
    res.json({members:await db.transaction(tx=>members(tx,req.user.team_id))});
  });
  app.get('/api/team/activity',async(req,res)=>{
    ensure(administrators.includes(req.user.role),denied,403);
    res.json({activity:await db.transaction(tx=>staffActivity(tx,req.user.team_id))});
  });
  action('/teams/join',null,z.object({code:v.invitationCode}),joinTeam);
  action('/team/invitations',administrators,z.object({role:v.staffRole}),inviteMember);
  app.get('/api/team/bases',async(req,res)=>{
    ensure(administrators.includes(req.user.role),denied,403);
    res.json(await db.transaction(tx=>teamBases(tx,req.user.team_id)));
  });
  action('/team/bases',administrators,baseInput.refine(b=>b.address&&b.lat!==null,'Укажите адрес и координаты базы.'),addBase);
  action('/team/bases/active',administrators,z.object({id:v.id}),(tx,user,b)=>chooseBase(tx,user,b.id,teamConfig(user)));
  action('/team/base',administrators,baseInput,async(tx,user,b)=>{
      const base=await addBase(tx,user,b);
      return chooseBase(tx,user,base.id,teamConfig(user));
    },{method:'patch'});
  app.get('/api/road-routes/trip/:id',async(req,res)=>{
    const id=idOf(req);
    const {stops,base}=await db.transaction(async tx=>{
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      return tripStops(tx,req.user,id,config,clock());
    });
    res.json(await roadRoute(stops,base??teamConfig(req.user)));
  });
  app.get('/api/trips/locations',async(req,res)=>{
    const date=v.date.parse(req.query.date);
    res.json({locations:await db.transaction(tx=>currentLocations(tx,req.user,date,clock()))});
  });
  app.get('/api/trips/:id/next-delivery',async(req,res)=>{
    ensure(drivers.includes(req.user.role),denied,403);
    const id=idOf(req);
    const now=clock();
    const context=await db.transaction(async tx=>{
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      return nextDeliveryContext(tx,req.user,id,config,now);
    });
    const {trip,trips}=context;
    if(!trip.stops.length)return res.json({status:'empty'});
    if(trip.stops.some(stop=>stop.arrived_at))return res.json({status:'planned',reason:'Сначала завершите доставку, где отмечено прибытие.'});
    const {lat,lon}=teamConfig(req.user);
    const base={latitude:trip.base_lat??lat,longitude:trip.base_lon??lon};
    const hasPoint=p=>Number.isFinite(p?.latitude)&&Number.isFinite(p?.longitude);
    const live=hasPoint(trip.live_origin);
    const last=hasPoint(trip.last_visit);
    const origin=live?trip.live_origin:last?trip.last_visit:base;
    const points=[...new Set([origin,base,...trips.flatMap(t=>t.stops)])];
    if(points.some(point=>!hasPoint(point)))return res.json({status:'planned',reason:'Для расчёта нужны координаты базы и оставшихся точек.'});
    const roads=await roadRoute.durationMatrix(points);
    const estimated=roadRoute.planningMap({lat:base.latitude,lon:base.longitude},config.routing);
    const map=roads?{travelMinutes:(from,to)=>roads.travelMinutes(from??base,to??base)}:estimated;
    const result=recommendNextDelivery({...context,origin,settings:config.routing,map});
    res.json({status:result.order_id?'ready':'planned',...result,
      origin:live?'live':last?'last_stop':'base',estimated:!roads});
  });
  app.post('/api/trips/:id/location',async(req,res)=>{
    ensure(drivers.includes(req.user.role),denied,403);
    const input=req.body?.stop===true?null:locationSample.parse(req.body);
    const result=await db.transaction(async tx=>{
      ensure(await one(tx,'SELECT 1 FROM sessions WHERE digest=$1 AND expires_at>now() FOR SHARE',[req.session]),'Сессия завершена',401);
      return updateLocation(tx,req.user,idOf(req),input,clock());
    });
    res.json(result);
  });
  function teamConfig(user){
    if(user?.team_id===1&&!user.base_address&&user.base_lat==null)return config;
    const settings={...config,address:user?.base_address??'',lat:user?.base_lat??null,lon:user?.base_lon??null};
    return {...settings,routing:{...settings.routing,mapProvider:roadRoute.planningMap(settings,settings.routing)}};
  }
  app.get('/api/places',async(req,res)=>{
    ensure(office.includes(req.user.role),denied,403);
    const q=v.placeQuery.parse(req.query.q);
    res.json({places:await searchPlaces(q)});
  });
  app.get('/api/trips/:id/sale-customers',async(req,res)=>{
    ensure(drivers.includes(req.user.role),denied,403);
    const q=z.string().trim().min(3).max(200).parse(req.query.q);
    res.json(await db.transaction(async tx=>{
      const trip=await ownTrip(tx,req.user,idOf(req));
      ensure(trip.status==='active','Выбор клиента доступен в активном рейсе');
      return findCustomers(tx,{q},req.user.team_id);
    }));
  });
  app.get('/api/customers',async(req,res)=>{
    ensure(office.includes(req.user.role),denied,403);
    const query=z.object({q:z.string().max(200).optional(),after:z.coerce.number().int().positive().max(2147483647).optional()}).parse(req.query);
    res.json(await db.transaction(tx=>findCustomers(tx,query,req.user.team_id)));
  });
  app.get('/api/customers/:id/history',async(req,res)=>{
    ensure(office.includes(req.user.role),denied,403);
    const id=idOf(req);
    const cursor=z.string().regex(/^\d{4}-\d{2}-\d{2}\.\d{1,10}$/).optional().parse(req.query.after);
    let after;
    if(cursor){
      const [date,value]=cursor.split('.');
      after={date:v.date.parse(date),id:v.id.max(2147483647).parse(Number(value))};
    }
    res.json(await db.transaction(async tx=>{
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      return readCustomerHistory(tx,id,after,req.user.team_id);
    }));
  });
  action('/logout',null,blank,async(tx,user,input,req)=>{
    await tx.query('DELETE FROM sessions WHERE digest=$1',[req.session]);return {ok:true};
  });
  action('/password',null,z.object({current_password:z.string().min(1).max(256),new_password:z.string().min(10).max(128)}),
    async(tx,user,input)=>{
      const account=await one(tx,'SELECT password_hash FROM accounts WHERE id=$1 FOR UPDATE',[user.id]);
      ensure(await passwordMatches(input.current_password,account.password_hash),'Текущий пароль указан неверно',400);
      await tx.query('UPDATE accounts SET password_hash=$1 WHERE id=$2',[await passwordHash(input.new_password),user.id]);
      await tx.query('DELETE FROM sessions WHERE account_id=$1',[user.id]);
      await audit(tx,user,'account.password_changed',user.id);
      return {ok:true};
    });
  app.get('/api/day',async(req,res)=>{
    const date=v.date.parse(req.query.date);
    res.json(await db.transaction(async tx=>{
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      return dayView(tx,req.user,date,config,clock(),{includeCustomers:req.query.include_customers!=='false'});
    }));
  });
  app.get('/api/reception',async(req,res)=>{
    ensure(reception.includes(req.user.role),denied,403);
    const date=v.date.parse(req.query.date);
    res.json(await db.transaction(async tx=>{
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      return receptionDay(tx,req.user,date);
    }));
  });
  app.get('/api/order-calendar',async(req,res)=>{
    const start=v.date.parse(req.query.start);
    res.json(await db.transaction(tx=>orderCalendar(tx,req.user,config,clock(),start)));
  });
  app.get('/api/order-archive',async(req,res)=>{
    const cursor=z.string().regex(/^\d{4}-\d{2}-\d{2}\.\d{1,10}$/).optional().parse(req.query.after);
    const [date,id]=cursor?.split('.')||[];
    res.json(await db.transaction(tx=>orderArchive(tx,req.user,config,clock(),date?v.date.parse(date):null,
      id?v.id.max(2147483647).parse(Number(id)):null)));
  });
  app.get('/api/reports.csv',async(req,res)=>{
    ensure(administrators.includes(req.user.role),denied,403);
    const date=v.date.parse(req.query.date);
    const {reports}=await db.transaction(tx=>dayView(tx,req.user,date,config,clock(),{includeCustomers:false}));
    res.attachment('WaySlate-'+date+'.csv').type('text/csv; charset=utf-8').send(reportCsv(reports));
  });
  app.get('/api/resources',async(req,res)=>{
    ensure(office.includes(req.user.role),denied,403);
    const team=req.user.team_id;
    res.json(await db.transaction(async tx=>({drivers:await rows(tx,"SELECT id,name FROM accounts WHERE role='driver' AND team_id=$1 ORDER BY name",[team]),
      vehicles:await rows(tx,'SELECT * FROM vehicles WHERE team_id=$1 ORDER BY id',[team]),products:await catalog(tx,{teamId:team})})));
  });
  action('/shifts',office,v.shift,async(tx,user,input)=>{
    ensure(await one(tx,"SELECT 1 FROM accounts WHERE id=$1 AND role='driver' AND team_id=$2",[input.driver_id,user.team_id]),'Экспедитор не найден',404);
    ensure(await one(tx,'SELECT 1 FROM vehicles WHERE id=$1 AND team_id=$2',[input.vehicle_id,user.team_id]),'Автомобиль не найден',404);
    const result=await one(tx,`INSERT INTO shifts(date,driver_id,vehicle_id,start_min,end_min,has_loader)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[input.date,input.driver_id,input.vehicle_id,input.start_min,input.end_min,input.has_loader]);
    await audit(tx,user,'shift.created',result.id);return result;
  });
  action('/vehicles/:id',administrators,v.vehicle,async(tx,user,input,req)=>{
    const id=idOf(req);
    const vehicle=await one(tx,'SELECT * FROM vehicles WHERE id=$1 AND team_id=$2',[id,user.team_id]);
    ensure(vehicle,'Автомобиль не найден',404);
    ensure(input.extra_kg<=vehicle.capacity_kg,'Масса оборудования превышает грузоподъёмность');
    const limit=input.load_limit_bottles===undefined?vehicle.load_limit_bottles:input.load_limit_bottles;
    if(limit!=null)ensure(limit<=maxTripWater({...vehicle,extra_kg:input.extra_kg,load_limit_bottles:null}),
      'Лимит бутылей превышает доступную грузоподъёмность');
    if(input.total_height_mm!==vehicle.total_height_mm||input.extra_kg!==vehicle.extra_kg){
      ensure(!await one(tx,`SELECT 1 FROM trips t JOIN shifts s ON t.shift_id=s.id
        WHERE s.vehicle_id=$1 AND t.status IN ('planned','active')`,[id]),'Высоту и дополнительный груз можно изменить до планирования или после возврата');
    }
    if(limit!=null&&limit!==vehicle.load_limit_bottles){
      ensure(!await one(tx,`SELECT 1 FROM trips t JOIN shifts s ON t.shift_id=s.id WHERE s.vehicle_id=$1 AND (
        (t.status='planned' AND (SELECT COALESCE(sum(o.water),0) FROM orders o WHERE o.trip_id=t.id AND o.status='assigned')>$2) OR
        (t.status='active' AND ((SELECT COALESCE(sum(i.full_delta),0) FROM inventory i WHERE i.trip_id=t.id)>$2 OR
          EXISTS(SELECT 1 FROM inventory i WHERE i.trip_id=t.id AND i.kind='load' AND i.full_delta>$2))))`,[id,limit]),
        'В текущем или запланированном рейсе уже больше бутылей, чем в новом лимите');
    }
    await tx.query('UPDATE vehicles SET total_height_mm=$1,extra_kg=$2,load_limit_bottles=$3 WHERE id=$4',
      [input.total_height_mm,input.extra_kg,limit,id]);
    await audit(tx,user,'vehicle.changed',id,input);return {ok:true};
  },{method:'patch'});
  action('/orders',office,v.order,(tx,u,b)=>createOrder(tx,u,b,teamConfig(u),clock()));
  action('/orders/:id/bring-forward',office,v.version,(tx,u,b,r)=>bringForward(tx,u,idOf(r),b,teamConfig(u),clock()));
  action('/orders/:id/active-trip',office,v.version,(tx,u,b,r)=>moveIntoActiveTrip(tx,u,idOf(r),b,teamConfig(u),clock()));
  action('/trips/:id/stock-correction',office,v.stockCorrection,
    (tx,u,b,r)=>correctTripStock(tx,u,idOf(r),b),{repeat:true});
  action('/trips/:id/load-request',drivers,v.loadRequest,
    (tx,u,b,r)=>requestTripLoad(tx,u,idOf(r),b,teamConfig(u),clock()),{repeat:true});
  action('/trips/:id/load-decision',office,v.loadDecision,
    (tx,u,b,r)=>decideTripLoad(tx,u,idOf(r),b,teamConfig(u),clock()),{repeat:true});
  action('/orders/:id',office,v.orderEdit,async(tx,u,b,r)=>{
    const settings=teamConfig(u),now=clock();
    const result=await changeOrder(tx,u,idOf(r),b,'edit',settings,now);
    if(!b.auto_plan_today||result.status!=='pending')return result;
    const same_day=await planToday(tx,u,result.id,settings,now,result.version);
    return {...result,same_day,...(same_day.assigned?{status:'assigned',version:same_day.version,changed:true}:{})};
  },{method:'patch'});
  action('/orders/:id/read-update',drivers,v.version,async(tx,u,b,r)=>{
    await tx.query('DELETE FROM driver_order_updates WHERE driver_id=$1 AND order_id=$2 AND team_id=$3 AND version=$4',
      [u.id,idOf(r),u.team_id,b.version]);
    return {ok:true};
  });
  action('/products',administrators,v.product,createProduct);
  action('/products/:id',administrators,v.product.partial(),(tx,u,b,r)=>editProduct(tx,u,idOf(r),b),{method:'patch'});
  action('/pump-price',administrators,v.pumpPrice,async(tx,u,b)=>{
    await tx.query('UPDATE teams SET pump_price=$2 WHERE id=$1',[u.team_id,b.unit_price]);
    await audit(tx,u,'pump.price_changed',u.team_id,b);
    return {ok:true};
  },{method:'patch'});
  action('/accounts',administrators,v.account,async(tx,u,b)=>{
    const result=await one(tx,'INSERT INTO accounts(email,name,role,password_hash,team_id) VALUES($1,$2,$3,$4,$5) RETURNING id',
      [b.email,b.name,b.role,await passwordHash(b.password),u.team_id]);
    await audit(tx,u,'account.created',result.id,{role:b.role});
    return result;
  });
  action('/vehicles',administrators,v.newVehicle,async(tx,u,b)=>{
    if(b.load_limit_bottles!=null)ensure(b.load_limit_bottles<=maxTripWater({...b,load_limit_bottles:null}),
      'Лимит бутылей превышает доступную грузоподъёмность');
    const result=await one(tx,`INSERT INTO vehicles(name,capacity_kg,extra_kg,length_mm,body_height_mm,total_height_mm,team_id,load_limit_bottles)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,[b.name,b.capacity_kg,b.extra_kg,b.length_mm,b.body_height_mm,b.total_height_mm,u.team_id,b.load_limit_bottles??null]);
    await audit(tx,u,'vehicle.created',result.id);return result;
  });
  for(const op of ['cancel','reschedule','verify-address']){
    action('/orders/:id/'+op,office,op==='reschedule'?v.move:v.version,(tx,u,b,r)=>changeOrder(tx,u,idOf(r),b,op,teamConfig(u),clock()));
  }
  action('/routing-preferences',office,z.object({enabled:z.boolean()}),async(tx,user,{enabled})=>{
    const changed=await one(tx,`UPDATE teams SET smart_routing_enabled=$2
      WHERE id=$1 AND smart_routing_enabled IS DISTINCT FROM $2 RETURNING id`,[user.team_id,enabled]);
    if(changed)await audit(tx,user,'routes.smart_routing_changed',user.team_id,{enabled});
    return {enabled};
  },{method:'patch'});
  app.get('/api/plan-suggestions',async(req,res)=>{
    ensure(office.includes(req.user.role),denied,403);
    const date=v.date.parse(req.query.date);
    res.json(await db.transaction(async tx=>{
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      return suggestAssignments(tx,req.user,date,teamConfig(req.user),clock());
    }));
  });
  action('/plan',office,v.plan,async(tx,user,input,req,forecast)=>{
    const team=teamConfig(user);
    const routing=forecast&&forecastRouting(forecast,team);
    const result=await allocate(tx,user,input,routing?.settings??team,clock());
    return {...result,...(routing?.summary()??{traffic_source:'estimate'})};
  },{prepare:(user,input)=>prepareTrafficForecast(db,user,input,config,clock(),matrixFetch)});
  action('/shifts/:id/confirm',drivers,z.object({has_loader:z.boolean().optional()}),async(tx,u,b,r)=>{
    const settings=teamConfig(u),now=clock(),id=idOf(r);
    const value=await confirmShift(tx,u,id,settings,now,b);
    if(value.loader_changed)await refreshShiftPlan(tx,id,settings,now);
    return value;
  });
  action('/trips/:id/start',drivers,v.start,async(tx,u,b,r)=>{
    const settings=teamConfig(u),now=clock();
    const shiftId=await startTrip(tx,u,idOf(r),b,settings,now);
    await refreshShiftPlan(tx,shiftId,settings,now,false,true);
    return {ok:true};
  },{repeat:true});
  action('/orders/:id/arrive',drivers,v.version,(tx,u,b,r)=>arrive(tx,u,idOf(r),b,clock()),{repeat:true});
  action('/orders/:id/deliver',drivers,v.complete,(tx,u,b,r)=>deliver(tx,u,idOf(r),b),{repeat:true});
  action('/orders/:id/fail',drivers,v.failure,(tx,u,b,r)=>failDelivery(tx,u,idOf(r),b),{repeat:true});
  action('/trips/:id/sale',drivers,v.sale,(tx,u,b,r)=>onSiteSale(tx,u,idOf(r),b,config),{repeat:true});
  action('/trips/:id/pump-sale',drivers,v.pumpSale,(tx,u,b,r)=>sellPump(tx,u,idOf(r),b),{repeat:true});
  action('/trips/:id/return',drivers,v.returned,async(tx,u,b,r)=>{
    const shiftId=await returnTrip(tx,u,idOf(r),b);
    await refreshShiftPlan(tx,shiftId,teamConfig(u),clock(),false);
    return {ok:true};
  },{repeat:true});
  action('/shifts/:id/settle',[...drivers,...reception],v.settlement,(tx,u,b,r)=>settle(tx,u,idOf(r),b,config),{repeat:true});
  action('/reports/:id/review',[...administrators,...reception],blank,async(tx,u,b,r)=>{
    const id=idOf(r);
    const item=await one(tx,`SELECT r.reviewed FROM settlements r JOIN shifts s ON s.id=r.shift_id
      JOIN accounts a ON a.id=s.driver_id WHERE r.id=$1 AND a.team_id=$2 FOR UPDATE OF r`,[id,u.team_id]);
    ensure(item,'Отчёт не найден',404);
    if(!item.reviewed){
      await tx.query('UPDATE settlements SET reviewed=true,reviewed_by=$1 WHERE id=$2',[u.id,id]);
      await audit(tx,u,'settlement.reviewed',id);
    }
    return {ok:true};
  });
  app.use('/api',(req,res)=>res.status(404).json({error:'Метод API не найден'}));
  privacyPages(app,config.privacy,{
    tiles:config.mapTilesEnabled,
    geocoder:config.geocoder.enabled&&new URL(config.geocoder.url).hostname,
    roads:config.roadRouter.enabled&&new URL(config.roadRouter.url).hostname,
    yandex:Boolean(config.yandexMatrix?.apiKey),
    sheets:config.sheets?.enabled,
  });
  app.get('/play-review/location-foreground.mp4',(req,res)=>{
    res.sendFile(fileURLToPath(new URL('../../web/public/play-review/location-foreground.mp4',import.meta.url)));
  });
  app.use(express.static(fileURLToPath(new URL('../../web/dist/',import.meta.url))));
  app.use((err,req,res,next)=>{
    if(err instanceof PlaceSearchError){
      if(err.retryAfter)res.set('Retry-After',String(err.retryAfter));
      return res.status(err.status).json({error:err.message});
    }
    if(err instanceof z.ZodError){
      const issue=err.issues[0],key=issue.path.join('.');
      return res.status(400).json({error:issue.code==='custom'?issue.message:'Проверьте значение поля '+(key||'запроса')});
    }
    if(err.code==='23505')return res.status(409).json({error:'Такая запись уже существует. Проверьте дату и назначение'});
    const status=err.status||500;
    if(status>=500) console.error(err);
    res.status(status).json({error:status>=500?'Ошибка сервера':err.type==='entity.parse.failed'?'Некорректный JSON':err.message});
  });
  return app;
}
