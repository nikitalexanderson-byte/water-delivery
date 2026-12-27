import React, {useEffect,useMemo,useRef,useState} from 'react';
import {money,Dialog,Empty,Field} from './ui';
import {deliveryDay,minuteText,originalDeliveryText,shiftStates,toMinutes,tripStates} from './api';
import {Status} from './Orders';
import {customerSaleTotal,CustomerSaleTotal,MallWaterSales,TripSales} from './TripSales';
import {StopNavigation} from './StopNavigation';

const operations = {
  confirm:'Подтвердить выход', start:'Начать рейс', arrive:'Прибыл',
  'start-unassigned':'Начать рейс без заказов',
  deliver:'Подтвердить доставку', fail:'Проблема с доставкой',
  'keep-original-delivery':'Оставить на плановую дату',
  return:'Отметить возврат', settle:'Сдать тару и деньги', sale:'Продажа на месте',
};
const amounts = [
  ['water','Полная вода, бут.'], ['empty','Пустая тара, шт.'],
  ['cash','Наличные'], ['bank','Безналичный расчёт'],
];

function shiftStock(trips) {
  const products = new Map();
  for (const trip of trips) {
    for (const item of trip.stock_items) {
      if (!products.has(item.product_id)) products.set(item.product_id,item);
    }
  }
  return Array.from(products.values());
}

function operationInput(kind,target,form,products,shift) {
  const count = key => Number(form.get(key));
  const items = products.map(p=>({product_id:p.product_id,water:count('product-'+p.product_id)}));
  const water = items.reduce((sum,item)=>sum+item.water,0);
  switch (kind) {
    case 'confirm': return {has_loader:form.has('loader')};
    case 'start': return {actual_start:toMinutes(form.get('time')),items,water};
    case 'start-unassigned': return {actual_start:toMinutes(form.get('time')),items,water,has_loader:form.has('loader')};
    case 'arrive':
    case 'keep-original-delivery': return {version:target.version};
    case 'deliver': return {version:target.version,items,new_shells:count('new_shells'),empty:count('empty'),paid:form.get('paid')==='yes'};
    case 'fail': return {version:target.version,reason:String(form.get('reason')).trim()};
    case 'return': return {actual_return:toMinutes(form.get('time'))};
    case 'settle': return {items,water,empty:count('empty'),cash:Math.round(count('cash')*100),
      bank:Math.round(count('bank')*100),loader_minutes:shift.has_loader?count('loader'):0};
  }
}

function operationPath(kind,id) {
  if(kind==='start-unassigned')return '/trips/start-unassigned';
  if (['confirm','settle'].includes(kind)) return '/shifts/'+id+'/'+kind;
  if(kind==='load-request')return '/trips/'+id+'/load-request';
  if (['start','return','sale','pump-sale'].includes(kind)) return '/trips/'+id+'/'+kind;
  return '/orders/'+id+'/'+kind;
}

function Quantity({label,name,initial,min=0,max=10000,step=1,value,onChange}) {
  return <Field label={label}><input name={name} type="number" inputMode={step===1?'numeric':'decimal'}
    defaultValue={initial} min={min} max={max} step={step} value={value}
    onChange={onChange&&((event)=>onChange(event.target.value))} required/></Field>;
}

function OperationForm({kind,target,shift,trips,config,products,busy,error,close,submit,receiver}) {
  const standalone=kind==='start-unassigned';
  const loading=kind==='start'||standalone;
  const [extraBrands,setExtraBrands]=useState(()=>standalone?products.filter(p=>p.active).slice(0,1).map(p=>p.id):
    (target.approved_load??[]).filter(item=>item.water>0&&!target.stock_items.some(p=>p.product_id===item.product_id)).map(item=>item.product_id));
  const [startCounts,setStartCounts]=useState(()=>{
    const planned=target.stock_items??[];
    const approved=new Map((target.approved_load??[]).map(item=>[item.product_id,item.water]));
    return Object.fromEntries([...approved,...planned.map(item=>[item.product_id,approved.get(item.product_id)??
      (planned.length===1?shift.start_load_default??item.reserved_water:item.reserved_water)])]);
  });
  const deliveryItems=kind==='deliver'?target.items??[]:[];
  const [deliveryCounts,setDeliveryCounts]=useState(()=>Object.fromEntries(deliveryItems.map(item=>[item.product_id,String(item.water)])));
  const [deliveryShells,setDeliveryShells]=useState(String(target.new_shells??0));
  const deliveryWater=deliveryItems.reduce((sum,item)=>sum+Number(deliveryCounts[item.product_id]),0);
  const deliveryTotal=deliveryItems.reduce((sum,item)=>sum+Number(deliveryCounts[item.product_id])*item.water_price,0)+
    Number(deliveryShells)*(target.shell_price??0);
  const deliveryComplete=deliveryItems.every(item=>deliveryCounts[item.product_id]!=='')&&deliveryShells!=='';
  const deliveryValid=deliveryComplete&&deliveryWater>0&&deliveryWater<=10000&&Number(deliveryShells)<=deliveryWater;
  const spareOptions=loading?products.filter(p=>p.active&&!target.stock_items.some(item=>item.product_id===p.id)):[];
  const reserve=spareOptions.filter(p=>extraBrands.includes(p.id)).map(p=>({product_id:p.id,name:p.name,reserved_water:0}));
  const stock = loading?[...target.stock_items,...reserve]:kind==='settle'?shiftStock(trips):[];
  const hasLoad=stock.some(item=>Number(startCounts[item.product_id])>0);
  const smaller=kind==='start'&&stock.some(p=>Number(startCounts[p.product_id]??0)<p.reserved_water);
  const review=kind==='start'?target.load_review:null;
  const now = new Intl.DateTimeFormat('ru-RU',{timeZone:config.timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date());
  const label = receiver?'Принять смену':kind==='return'?'Зафиксировать возврат':operations[kind];
  const stop = ['arrive','deliver','fail','keep-original-delivery'].includes(kind);
  return <Dialog title={receiver?'Принять смену · '+shift.driver_name:operations[kind]+(stop?' · заказ №'+target.id:'')} close={close}>
    <form onSubmit={e=>{
      e.preventDefault();
      if(kind==='deliver'&&!deliveryValid)return;
      const body=operationInput(kind,target,new FormData(e.currentTarget),kind==='deliver'?deliveryItems:stock,shift);
      if(smaller)submit('load-request',target,{water:body.water,items:body.items});
      else submit(kind,target,body);
    }}>
      <div className="form-body"><div className="form-grid">
        {stop&&<p className="wide sub">{target.address}</p>}
        {kind==='keep-original-delivery'&&<p className="wide sub">
          Заказ уйдёт из текущего рейса и появится в очереди оператора на {originalDeliveryText(target.original_delivery)}.
        </p>}
        {(kind==='confirm'||(standalone&&(!shift||shift.status==='pending')))&&
          <label className="check wide"><input type="checkbox" name="loader" defaultChecked={shift?.has_loader}/>С грузчиком</label>}
        {(loading||kind==='return')&&<Field label={loading?'Фактическое время выезда':'Фактическое время возврата'} wide>
          <input type="time" name="time" defaultValue={now}
            min={smaller||(!shift&&standalone)?undefined:minuteText(loading?shift.start_min:target.actual_start)}
            max={loading&&shift&&!smaller?minuteText(shift.end_min-1):undefined} required={!smaller}/>
        </Field>}
        {stock.map(p=><Quantity key={p.product_id}
          label={p.name+(kind==='start'?' · фактически загружено, полные бутыли (по плану '+p.reserved_water+')':' · полные бутыли')}
          name={'product-'+p.product_id} value={loading?startCounts[p.product_id]??(standalone?'':0):undefined}
          onChange={loading?value=>setStartCounts(counts=>({...counts,[p.product_id]:value})):undefined}/>)}
        {standalone&&<p className="sub wide">После доставки используйте «Продажа на месте», чтобы записать адрес, выдачу воды, тару и оплату.</p>}
        {kind==='start'&&<p className="sub wide">По плану {target.planned_water} бут.{shift.start_load_default!=null&&` Лимит машины ${shift.start_load_default} бут.`} Укажите всё, что фактически загрузили, включая запас.</p>}
        {smaller&&<p className="notice wide">Воды меньше, чем нужно по плану. Отправьте новое количество оператору на согласование.</p>}
        {review?.status==='pending'&&<p className="notice wide">Запрошено {review.water} бут. Ожидается согласование оператора.</p>}
        {spareOptions.length>0&&<details className="wide"><summary>Добавить воду в запас</summary>
          {spareOptions.map(p=><label key={p.id} className="check"><input type="checkbox" checked={extraBrands.includes(p.id)}
            onChange={event=>setExtraBrands(ids=>event.target.checked?[...ids,p.id]:ids.filter(id=>id!==p.id))}/>{p.name}</label>)}
        </details>}
        {kind==='deliver'&&<>
          {deliveryItems.map(item=><Quantity key={item.product_id} name={'product-'+item.product_id}
            label={'Фактически выдано, бут. · '+item.name+' · по заказу '+item.water+' по '+money(item.water_price)}
            value={deliveryCounts[item.product_id]} onChange={value=>setDeliveryCounts(counts=>({...counts,[item.product_id]:value}))}/>)}
          <Quantity label="Выдано новой тары, шт." name="new_shells" max={deliveryWater} value={deliveryShells} onChange={setDeliveryShells}/>
          <Quantity label="Принято пустой тары, шт." name="empty"/>
          <p className="sub wide">Если с клиентом согласовали другую цену, попросите оператора изменить заказ перед подтверждением.</p>
          {deliveryComplete&&deliveryWater===0&&<p className="sub wide">Если клиент ничего не принял, выберите «Проблема с доставкой».</p>}
          {Number(deliveryShells)>deliveryWater&&<p className="sub wide">Укажите количество выданной новой тары в пределах выданных бутылей.</p>}
          <Field label={'Оплата · '+(deliveryValid?money(deliveryTotal):'уточните количество')}><select name="paid" defaultValue="" required>
            <option value="" disabled>Выберите результат</option><option value="yes">Оплата подтверждена</option>
            <option value="no">Пока не оплачено</option>
          </select></Field></>}
        {kind==='fail'&&<Field label="Причина срыва доставки" wide><textarea name="reason" rows="3" maxLength="500" required/></Field>}
        {kind==='settle'&&<>
          <Quantity label="Пустая тара, шт." name="empty"/>
          <Quantity label="Наличные, ₽" name="cash" max={20000000} step={0.01}/>
          <Quantity label="Безналичный расчёт, ₽" name="bank" max={20000000} step={0.01}/>
          {shift.has_loader&&<Quantity label="Работа грузчика, мин" name="loader" max={1439}/>}
        </>}
      </div>{error&&<p className="error" role="alert">{error}</p>}</div>
      <footer className="dialog-footer"><button type="button" onClick={close} disabled={busy}>Закрыть</button>
        <button className="primary" disabled={busy||(standalone&&!hasLoad)||(kind==='deliver'&&!deliveryValid)||(!smaller&&review?.status==='pending')}>
          {busy?'Сохраняем…':smaller?'Запросить согласование':label}</button></footer>
    </form>
  </Dialog>;
}

function saleOptions(trip, products) {
  const stock=new Map(trip.stock_items.map(item=>[item.product_id,item.water_left-item.reserved_water]));
  return products.map(product=>({...product,free:stock.get(product.id)??0})).filter(product=>product.free>0);
}

function SaleForm({trip,stop,products,shellPrice,pumpPrice,busy,error,close,submit}) {
  const freeOptions=saleOptions(trip,products);
  const stockRevision=useRef(trip.stock_revision);
  const [past,setPast]=useState(false);
  const [mall,setMall]=useState(false);
  const options=past?products:freeOptions;
  const [brand,setBrand]=useState(options[0]?.id);
  const [payment,setPayment]=useState(stop?.payment_method??'cash');
  const product=options.find(option=>option.id===brand);
  const [water,setWater]=useState('');
  const [shells,setShells]=useState('0');
  const [price,setPrice]=useState(product?String(product.water_price/100):'');
  const [pump,setPump]=useState(false);
  const [pumpUnits,setPumpUnits]=useState('1');
  const [pumpRubles,setPumpRubles]=useState(pumpPrice==null?'':String(pumpPrice/100));
  const total=Number(water)*Math.round(Number(price)*100)+Number(shells)*shellPrice+
    (pump?Number(pumpUnits)*Math.round(Number(pumpRubles)*100):0);
  const previousTotal=stop&&customerSaleTotal(trip,stop.id);
  const includeOrder=stop&&!previousTotal?.delivery_ids.includes(stop.id);
  const customerWater=stop&&(previousTotal?.water??0)+(includeOrder?stop.water:0)+Number(water);
  const customerAmount=stop&&(previousTotal?.amount??0)+(includeOrder?Number(stop.total):0)+total;
  function chooseProduct(next) {
    setBrand(next?.id);
    setPrice(next?String(next.water_price/100):'');
  }
  function save(event){
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    const value=key=>String(form.get(key)??'').trim();
    const count=key=>Number(value(key));
    const customer=stop?{customer_order_id:stop.id}:mall?{mall_floor:count('mall_floor')}:{new_customer:{name:value('name'),phone:value('phone'),
      address:value('address'),category:value('category')}};
    submit('sale',trip,{...customer,product_id:product.id,water:count('water'),new_shells:count('shells'),
      empty:count('empty'),water_price:Math.round(count('price')*100),payment_method:payment,
      company:payment==='bank'?value('company'):'',paid:value('paid')==='yes',
      ...(pump?{pump:{quantity:count('pump_quantity'),unit_price:Math.round(count('pump_price')*100)}}:{}),
      ...(past?{past_sale:{revision:stockRevision.current,water_left:count('water_left')}}:{})});
  }
  return <Dialog title={operations.sale} close={close}>
    <form onSubmit={save}>
      <div className="form-body"><fieldset className="form-grid" disabled={busy}>
        {stop?<p className="wide sub">{stop.name} · {stop.address}</p>:<>
          <label className="check wide"><input type="checkbox" checked={mall} onChange={event=>setMall(event.target.checked)}/>
            ТЦ Тёплый Стан, учёт по этажам</label>
          {mall?<Field label="Этаж ТЦ" wide><input type="number" step="1" min="-5" max="150" name="mall_floor" inputMode="numeric" required/></Field>:<>
          <Field label="Имя клиента"><input name="name" required maxLength={300}/></Field>
          <Field label="Телефон"><input name="phone" type="tel" required minLength={6} maxLength={24}/></Field>
          <Field label="Адрес выдачи" wide><input name="address" required maxLength={300}/></Field>
          <Field label="Категория"><select name="category"><option value="retail">Розница</option><option value="wholesale">Опт</option></select></Field>
          </>}
        </>}
        {stockRevision.current!=null&&<label className="check wide"><input type="checkbox" checked={past} onChange={event=>{
          const checked=event.target.checked;
          const next=checked?products:freeOptions;
          setPast(checked);
          if(!next.some(p=>p.id===brand))chooseProduct(next[0]);
        }}/>Уже продано, но продажи ещё нет в WaySlate</label>}
        <Field label={past?'Бренд проданной воды':'Свободная вода'} wide><select value={product?.id??''}
          onChange={event=>chooseProduct(options.find(option=>option.id===Number(event.target.value)))} required>
          {!product&&<option value="" disabled>Выберите бренд</option>}
          {options.map(option=><option key={option.id} value={option.id}>{option.name}{!past&&' · '+option.free+' бут.'}</option>)}
        </select></Field>
        <Quantity label="Выдано воды, бут." name="water" min={1} max={past?10000:product?.free??0} value={water} onChange={setWater}/>
        <Quantity label="Цена за бутыль, ₽" name="price" max={100000} step={0.01} value={price} onChange={setPrice}/>
        {past&&<div className="wide">
          <Quantity label="Осталось полных бутылей этого бренда в машине, шт." name="water_left"/>
          <small className="sub">Введите фактический остаток после выдачи. Пустую тару укажите только по этой продаже.</small>
        </div>}
        <Quantity label={'Продано новой тары по '+money(shellPrice)+', шт.'} name="shells" max={Number(water)} value={shells} onChange={setShells}/>
        <Quantity label="Принято пустой тары, шт." name="empty" initial={0}/>
        <label className="check wide"><input type="checkbox" checked={pump}
          onChange={event=>setPump(event.target.checked)}/>Добавить помпу для воды</label>
        {pump&&<>
          <Quantity label="Количество помп, шт." name="pump_quantity" min={1} value={pumpUnits} onChange={setPumpUnits}/>
          <Quantity label="Цена за помпу, ₽" name="pump_price" min={0.01} max={100000} step={0.01}
            value={pumpRubles} onChange={setPumpRubles}/>
        </>}
        <Field label="Способ оплаты"><select value={payment} onChange={event=>setPayment(event.target.value)}>
          <option value="cash">Наличные</option><option value="bank">Безналичный расчёт</option>
        </select></Field>
        {payment==='bank'&&<Field label="Название компании"><input name="company" defaultValue={stop?.company} maxLength={200} required/></Field>}
        <Field label="Получена ли оплата" wide><select name="paid" defaultValue="" required>
          <option value="" disabled>Выберите результат</option><option value="yes">Оплата подтверждена</option><option value="no">Пока не оплачено</option>
        </select></Field>
      </fieldset>{!options.length&&<p className="sub">На борту нет свободной воды для продажи.</p>}
      {stop&&<p className="notice">После продажи этому клиенту всего <b>{customerWater} бут. · {money(customerAmount)}</b>.</p>}
      {error&&<p className="error" role="alert">{error}</p>}</div>
      <footer className="dialog-footer"><strong aria-live="polite">Итого {money(total)}</strong>
        <button type="button" onClick={close} disabled={busy}>Закрыть</button>
        <button className="primary" disabled={busy||!product}>{busy?'Сохраняем…':'Записать продажу'}</button></footer>
    </form>
  </Dialog>;
}

function PumpSaleForm({trip,pumpPrice,busy,error,close,submit}) {
  const [payment,setPayment]=useState('cash');
  return <Dialog title="Продажа помпы" close={close}><form onSubmit={event=>{
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    submit('pump-sale',trip,{address:String(form.get('address')).trim(),quantity:Number(form.get('quantity')),
      unit_price:Math.round(Number(form.get('price'))*100),payment_method:payment,
      company:String(form.get('company')??'').trim(),paid:form.get('paid')==='yes'});
  }}>
    <div className="form-body"><fieldset className="form-grid" disabled={busy}>
      <Field label="Адрес продажи" wide><input name="address" required maxLength={300}/></Field>
      <Quantity label="Количество помп, шт." name="quantity" min={1} initial={1}/>
      <Quantity label="Цена за помпу, ₽" name="price" min={0.01} max={100000} step={0.01}
        initial={pumpPrice==null?undefined:pumpPrice/100}/>
      <Field label="Способ оплаты"><select value={payment} onChange={event=>setPayment(event.target.value)}>
        <option value="cash">Наличные</option><option value="bank">Безналичный расчёт</option>
      </select></Field>
      {payment==='bank'&&<Field label="Название компании"><input name="company" maxLength={200} required/></Field>}
      <Field label="Получена ли оплата"><select name="paid" defaultValue="" required>
        <option value="" disabled>Выберите результат</option>
        <option value="yes">Оплата подтверждена</option><option value="no">Пока не оплачено</option>
      </select></Field>
    </fieldset>{error&&<p className="error" role="alert">{error}</p>}</div>
    <footer className="dialog-footer"><button type="button" onClick={close} disabled={busy}>Закрыть</button>
      <button className="primary" disabled={busy}>Записать продажу</button></footer>
  </form></Dialog>;
}

function Settlement({report}) {
  return <section className="panel driver-panel" aria-label="Итог смены">
    <h2>{report.matched?'Отчёт совпал':'Есть расхождения'}</h2>
    <p className="sub">Доставлено {report.delivered_water} бут. · {report.delivered_stops} точек · Не оплачено {money(report.unpaid)}</p>
    <div className="table-scroll"><table><thead><tr>
      <th scope="col">Показатель</th><th scope="col">Ожидалось</th><th scope="col">Сдано</th>
    </tr></thead><tbody>
      {amounts.map(([key,label])=>{
        const format = ['cash','bank'].includes(key)?money:Number;
        return <tr key={key}><th scope="row">{label}</th><td>{format(report.expected[key])}</td><td>{format(report.actual[key])}</td></tr>;
      })}
      {report.stock_items.map(item=><tr key={item.product_id}><th scope="row">{item.name}</th>
        <td>{item.expected}</td><td>{item.actual}</td></tr>)}
    </tbody></table></div>
  </section>;
}

function orderUpdateTitle(update) {
  const action={assigned:'добавил в рейс заказ',removed:'снял с рейса заказ',
    cancelled:'отменил заказ',rescheduled:'перенёс на другую дату заказ'}[update.kind]??'изменил заказ';
  return `Оператор ${action} №${update.order_id}`;
}

export function DriverOrderUpdates({day,userId,date,today,send,reload,onOpen}) {
  const [reading,setReading]=useState(null);
  const [error,setError]=useState('');
  const [readVersions,setReadVersions]=useState({});
  const [popup,setPopup]=useState([]);
  const [expanded,setExpanded]=useState(false);
  const preference='wayslate:driver-notifications:'+userId;
  const delivered=preference+':'+date;
  const [enabled,setEnabled]=useState(()=>localStorage.getItem(preference)!=='off');
  const updates=useMemo(()=>{
    const distinct=new Map();
    for(const update of day.order_updates??[]){
      if(update.version<=(readVersions[update.order_id]??0))continue;
      if(update.version>(distinct.get(update.order_id)?.version??0))distinct.set(update.order_id,update);
    }
    return [...distinct.values()];
  },[day.order_updates,readVersions]);
  useEffect(()=>{
    if(!today)return;
    let seen={};
    try {seen=JSON.parse(localStorage.getItem(delivered)??'{}')??{};} catch { /* Start with an empty history. */ }
    const fresh=updates.filter(update=>update.version>(seen[update.order_id]??0));
    if(!fresh.length)return;
    for(const update of fresh)seen[update.order_id]=update.version;
    localStorage.setItem(delivered,JSON.stringify(seen));
    if(enabled)setPopup(fresh);
  },[today,delivered,updates,enabled]);
  useEffect(()=>{
    if(!popup.length)return;
    const timer=setTimeout(()=>setPopup([]),5000);
    return ()=>clearTimeout(timer);
  },[popup]);
  async function markRead(update){
    setReading(update.order_id);setError('');
    try{
      await send('/orders/'+update.order_id+'/read-update',{version:update.version});
      setReadVersions(read=>({...read,[update.order_id]:update.version}));
      setPopup(previous=>{
        const remaining=previous.filter(item=>item.order_id!==update.order_id||item.version>update.version);
        return remaining.length===previous.length?previous:remaining;
      });
      await reload();
    }catch(err){setError(err.message);}finally{setReading(null);}
  }
  return <>
    <details className="driver-notification-settings"><summary>Уведомления</summary>
      <label className="check"><input type="checkbox" checked={enabled} onChange={event=>{
        const checked=event.target.checked;
        localStorage.setItem(preference,checked?'on':'off');
        setEnabled(checked);
        if(!checked)setPopup([]);
      }}/>Показывать всплывающие уведомления</label>
    </details>
    {popup.length>0&&<div className="driver-order-popup" role="status">
      <strong>{popup.length===1?orderUpdateTitle(popup[0]):`Новые изменения заказов · ${popup.length}`}</strong>
      <button type="button" className="icon-button" aria-label="Закрыть уведомление" onClick={()=>setPopup([])}>×</button>
    </div>}
    {updates.length>0&&<section className="notice driver-updates" aria-label="Изменения заказов">
    <ul>{(expanded?updates:updates.slice(0,3)).map(update=><li key={update.order_id}>
      <strong>{orderUpdateTitle(update)}</strong>
      <div className="actions">
        {day.orders.some(order=>order.id===update.order_id)&&<button onClick={()=>onOpen(update.order_id)}>Открыть заказ</button>}
        <button disabled={reading!==null} onClick={()=>markRead(update)}>{reading===update.order_id?'Сохраняем…':'Отметить прочитанным'}</button>
      </div>
    </li>)}</ul>
    {updates.length>3&&<button type="button" onClick={()=>setExpanded(value=>!value)}>
      {expanded?'Свернуть уведомления':`Показать все уведомления (${updates.length})`}
    </button>}
    {error&&<p role="alert" className="error">{error}</p>}
  </section>}</>;
}

export function DriverOperations({action,day,config,send,reload,onClose,onSaved,receiver=false}) {
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const pending = useRef(null);
  const writing = useRef(false);
  if(!action)return null;
  const {kind,target,stop}=action;
  const trip=day.trips.find(t=>t.id===(target.trip_id??target.id));
  const shiftId=['confirm','settle'].includes(kind)?target.id:trip?.shift_id??target.shift_id;
  const shift=receiver?target:day.shifts.find(s=>s.id===shiftId);
  const trips=day.trips.filter(t=>t.shift_id===shiftId);
  function close(){if(!writing.current){setError('');onClose();}}
  async function run(kind,target,body) {
    if (writing.current) return;
    const path = operationPath(kind,target.id);
    const signature = JSON.stringify([path,body]);
    if (pending.current?.signature!==signature) pending.current = {signature,key:crypto.randomUUID()};
    writing.current = true;
    setBusy(true);setError('');
    try {
      await send(path,body,'POST',pending.current.key);
      await reload();
      pending.current = null;
      onSaved(receiver?'Смена принята.':kind==='load-request'?'Запрос на изменение загрузки отправлен оператору.':
        kind==='arrive'?'Прибытие отмечено.':kind==='sale'?'Продажа записана. Остатки и оплата учтены в смене.':
        kind==='pump-sale'?'Продажа помпы записана в смену.':
        kind==='keep-original-delivery'?'Заказ оставлен на '+deliveryDay(target.original_delivery.date)+'.':'Сохранено.');
    } catch (err) {
      setError(err.message);
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  if(kind==='sale')return <SaleForm trip={trip??target} stop={stop} products={day.products} shellPrice={config.shell_price}
    pumpPrice={day.pump_price} busy={busy} error={error} close={close} submit={run}/>;
  if(kind==='pump-sale')return <PumpSaleForm trip={trip??target} pumpPrice={day.pump_price} busy={busy} error={error} close={close} submit={run}/>;
  const operationTrip=kind==='start'?(trip??target):target;
  return <OperationForm key={operationTrip.load_review?.id+':'+operationTrip.load_review?.status} kind={kind} target={operationTrip}
    shift={shift} trips={trips} config={config} products={day.products} busy={busy} receiver={receiver}
    error={error} close={close} submit={run}/>;
}

export function DriverStopActions({order,trip,products,today,open}) {
  if(!today||!trip||order.origin==='on_site')return null;
  const active=trip.status==='active';
  const original=order.original_delivery;
  const keep=order.status==='assigned'&&['planned','active'].includes(trip.status)&&original?.window_start!=null&&original.window_end!=null;
  const work=active&&order.status==='assigned';
  const sell=active&&['assigned','delivered'].includes(order.status)&&
    (saleOptions(trip,products).length>0||(trip.stock_revision!=null&&products.some(product=>product.active)));
  if(!work&&!sell&&!keep)return null;
  return <div className="actions">
    {work&&<>
      {!order.arrived_at&&<button onClick={()=>open('arrive',order)}>Прибыл</button>}
      <button className="primary" onClick={()=>open('deliver',order)}>Подтвердить доставку</button>
      <button onClick={()=>open('fail',order)}>Проблема с доставкой</button>
    </>}
    {keep&&<button onClick={()=>open('keep-original-delivery',order)}>Оставить на {deliveryDay(original.date)}</button>}
    {sell&&<button onClick={()=>open('sale',trip,order)}>Продажа этому клиенту</button>}
  </div>;
}

function DriverNextDelivery({trip,orders,get,send,reload,onOpen}) {
  const [revision,setRevision]=useState(0);
  const [chosen,setChosen]=useState('');
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const pending=useRef(null);
  const stops=orders.filter(o=>o.trip_id===trip.id&&o.status==='assigned'&&o.origin!=='on_site')
    .sort((a,b)=>a.position-b.position);
  const signature=JSON.stringify([trip.stock_revision,orders.filter(o=>o.status==='assigned'&&o.origin!=='on_site')
    .map(o=>[o.id,o.version])]);
  const requestKey=signature+':'+revision;
  const [snapshot,setSnapshot]=useState(null);
  const result=snapshot?.key===requestKey?snapshot.result:null;
  const first=stops.find(o=>String(o.id)===chosen)??stops[0];
  useEffect(()=>{
    const controller=new AbortController();
    get('/trips/'+trip.id+'/next-delivery',controller.signal).then(result=>{
      if(!controller.signal.aborted)setSnapshot({key:requestKey,result});
    }).catch(error=>{
      if(error.name!=='AbortError'&&!controller.signal.aborted)
        setSnapshot({key:requestKey,result:{reason:'Не удалось рассчитать маршрут. Обновите подсказку.'}});
    });
    return ()=>controller.abort();
  },[trip.id,requestKey,get]);
  useEffect(()=>{
    if(trip.status!=='active')return;
    const timer=setInterval(()=>{if(!document.hidden)setRevision(v=>v+1);},60000);
    return ()=>clearInterval(timer);
  },[trip.status]);
  const stop=stops.find(o=>o.id===result?.order_id&&o.version===result.version);
  const from={live:'от вашего местоположения',last_stop:'от последней точки',base:'от базы'}[result?.origin];
  async function apply(order){
    if(!order||busy)return;
    const signature=order.id+':'+order.version;
    if(pending.current?.signature!==signature)pending.current={signature,key:crypto.randomUUID()};
    setBusy(true);setNotice('');setError('');
    try{
      await send('/trips/'+trip.id+'/route-order',{order_id:order.id,version:order.version},'POST',pending.current.key);
      await reload();
      pending.current=null;
      setNotice('Маршрут перестроен.');
      setRevision(v=>v+1);
    }catch(err){setError(err.message);}
    finally{setBusy(false);}
  }
  return <section className="panel driver-panel">
    <h2>{trip.status==='active'?'Ближайшая доступная доставка':'Первая точка маршрута'}</h2>
    <div aria-live="polite">
      {!result?<p className="sub">Считаем время в пути…</p>:stop?<>
        <button className="link-button" onClick={()=>onOpen(stop.id)}>{stop.address} · №{stop.id}</button>
        <p className="sub">{result.estimated?'Оценка':'По дорогам'} {from} · {result.minutes} мин в пути · доставка с {minuteText(result.eta)}</p>
        {result.reason&&<p className="sub">{result.reason}</p>}
        <div className="actions">
          {trip.status==='active'&&stop.id===stops[0]?.id&&<StopNavigation address={stop.address} lat={stop.latitude} lon={stop.longitude} label="Поехать сюда"/>}
          <button disabled={busy} onClick={()=>apply(stop)}>Перестроить маршрут с этой точки</button>
        </div>
      </>:<p className="sub">{result.reason||'Обновите рейс, чтобы проверить оставшиеся точки.'}</p>}
    </div>
    {result?.missing_points?.length>0&&<p className="sub">
      Уточните координаты для точек: {result.missing_points.slice(0,3).map(p=>p.address).join(', ')}
      {result.missing_points.length>3&&' и ещё '+(result.missing_points.length-3)}.
    </p>}
    <details><summary>Выбрать первую точку</summary>
      <form className="actions" onSubmit={e=>{e.preventDefault();apply(first);}}>
        <Field label="Первая точка"><select value={first?.id??''} disabled={busy} onChange={e=>setChosen(e.target.value)}>
          {stops.map(o=><option key={o.id} value={o.id}>№{o.id} · {o.address} · {minuteText(o.window_start)}–{minuteText(o.window_end)}</option>)}
        </select></Field>
        <button className="primary" disabled={busy||!first||stops.some(o=>o.arrived_at)}>Перестроить маршрут</button>
      </form>
    </details>
    {notice&&<p className="success" role="status">{notice}</p>}
    {error&&<p className="error" role="alert">{error}</p>}
    <div className="actions"><button disabled={!result} onClick={()=>setRevision(v=>v+1)}>Обновить подсказку</button></div>
  </section>;
}

export function DriverShift({day,date,config,get,send,reload,onOpen,onMap,open}) {
  const [selected,setSelected] = useState(null);
  const shift = day.shifts.find(s=>s.id===selected)??day.shifts[0];
  const today = date===config.today;
  const startUnassigned=()=>open('start-unassigned',{shift_id:shift?.id,stock_items:[]});
  if (!shift) return <section className="panel"><Empty title="Смена на эту дату не назначена"
    detail={today?'Самостоятельный выезд доступен на машине, ранее назначенной вам оператором.':
      'Сверьте дату и уточните у куратора, на какую смену вы назначены.'}/>
    {today&&<button className="primary" onClick={startUnassigned}>Начать рейс без заказов</button>}</section>;

  const trips = day.trips.filter(t=>t.shift_id===shift.id).sort((a,b)=>a.number-b.number);
  const active = trips.find(t=>t.status==='active');
  const planned = trips.find(t=>t.status==='planned');
  const report = day.reports.find(r=>r.shift_id===shift.id);
  const activeStops = day.orders.filter(o=>o.trip_id===active?.id&&o.status==='assigned'&&o.origin!=='on_site').sort((a,b)=>a.position-b.position);
  const next=activeStops.find(order=>order.arrived_at)??activeStops[0];
  const route=trips.find(t=>t.status!=='returned');
  const showRoute=(today||date===config.tomorrow)&&shift.published&&route&&
    day.orders.some(o=>o.trip_id===route.id&&o.status==='assigned'&&o.origin!=='on_site');

  return <div className="driver-work">
    <section className="panel driver-panel"><header className="trip-head"><div><h2>{shift.vehicle_name}</h2>
      <small>{minuteText(shift.start_min)}–{minuteText(shift.end_min)} · {shift.has_loader?'С грузчиком':'Без грузчика'}</small></div>
      <span className="pill assigned">{shiftStates[shift.status]}</span></header>
      {day.shifts.length>1&&<Field label="Выберите смену"><select value={shift.id} onChange={e=>setSelected(Number(e.target.value))}>
        {day.shifts.map(s=><option key={s.id} value={s.id}>{s.vehicle_name} · {minuteText(s.start_min)}–{minuteText(s.end_min)}</option>)}
      </select></Field>}
      <div className="actions">
        {today&&shift.status!=='closed'&&!active&&!planned&&trips.length<2&&
          <button onClick={startUnassigned}>Начать рейс без заказов</button>}
        {date>=config.today&&shift.status==='pending'&&<button className="primary" onClick={()=>open('confirm',shift)}>Подтвердить выход</button>}
        {today&&!active&&planned&&['confirmed','active'].includes(shift.status)&&
          <button className="primary" onClick={()=>open('start',planned)}>Проверить загрузку и выехать</button>}
        {today&&active&&!activeStops.length&&<button className="primary" onClick={()=>open('return',active)}>Отметить возврат</button>}
        {today&&active&&<button onClick={()=>open('sale',active)}>Продажа на месте</button>}
        {today&&active&&<button onClick={()=>open('pump-sale',active)}>Продажа помпы</button>}
        {today&&shift.status==='active'&&trips.length>0&&trips.every(t=>t.status==='returned')&&
          <button className="primary" onClick={()=>open('settle',shift)}>Сдать тару и деньги</button>}
        {trips.length>0&&<button onClick={onMap}>Карта рейсов</button>}
      </div>
      {today&&planned?.load_review?.status==='pending'&&<p className="notice" role="status">Изменение загрузки ждёт согласования оператора.</p>}
      {today&&planned?.load_review?.status==='approved'&&<p className="notice" role="status">Оператор согласовал загрузку {planned.load_review.water} бут.</p>}
      {today&&planned?.load_review?.status==='declined'&&<p className="notice" role="status">Оператор отклонил изменение загрузки. Сверьте план рейса.</p>}
      {!trips.length&&shift.status==='confirmed'&&<p className="sub">После назначения куратором рейс появится здесь.</p>}
    </section>

    {showRoute&&<DriverNextDelivery key={route.id} trip={route}
      orders={day.orders.filter(o=>o.shift_id===shift.id)} get={get} send={send} reload={reload} onOpen={onOpen}/>}
    <MallWaterSales shift={shift}/>
    {trips.map(trip=>{
      const visits=day.orders.filter(o=>o.trip_id===trip.id&&o.status!=='cancelled');
      const stops=visits.filter(o=>o.origin!=='on_site').sort((a,b)=>a.position-b.position);
      return <section className="panel driver-panel" key={trip.id}><header className="trip-head"><div><h2>Рейс {trip.number}</h2>
        <small>{stops.length} точек · {trip.planned_water} бут. по плану{trip.status!=='planned'&&' · '+trip.water_left+' полных · '+trip.empty_collected+' пустых'}</small></div>
        <span className="pill assigned">{tripStates[trip.status]}</span></header>
        <ol className="driver-stops">{stops.map(order=><li key={order.id}><div className="driver-stop-head">
          <div><button className="link-button" onClick={()=>onOpen(order.id)}>Заказ №{order.id} · {order.address}</button>
          <p className="sub">{order.original_delivery?'Окно досрочной доставки':'Окно доставки'} {minuteText(order.window_start)}–{minuteText(order.window_end)} · {order.water} бут. · {money(order.total)} · {order.payment_method==='cash'?'наличные':'безнал'}</p>
          {order.original_delivery&&<p className="sub">Плановая доставка {originalDeliveryText(order.original_delivery)}</p>}
          <CustomerSaleTotal trip={trip} orderId={order.id}/></div>
          <Status status={order.status}/></div>
          {next?.id===order.id&&<p className="sub">Следующая по плану · расчётное прибытие {minuteText(order.eta)}</p>}
          {order.arrived_at&&<p className="sub">Прибытие отмечено</p>}
          <DriverStopActions order={order} trip={trip} products={day.products} today={today} open={open}/>
        </li>)}</ol>
        <TripSales trip={trip} orders={visits} onOpen={onOpen}/>
        {today&&shift.status==='active'&&trip.status==='returned'&&<div className="actions">
          <button onClick={()=>open('pump-sale',trip)}>Продажа помпы</button>
        </div>}
      </section>;
    })}
    {report&&<Settlement report={report}/>}
  </div>;
}
