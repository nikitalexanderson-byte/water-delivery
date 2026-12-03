import React, {useRef,useState} from 'react';
import {money,Dialog,Empty,Field} from './ui';
import {minuteText,shiftStates,toMinutes,tripStates} from './api';
import {Status} from './Orders';

const operations = {
  confirm:'Подтвердить выход', start:'Начать рейс', arrive:'Прибыл',
  deliver:'Подтвердить доставку', fail:'Проблема с доставкой',
  return:'Отметить возврат', settle:'Сдать тару и деньги',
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
    case 'arrive': return {version:target.version};
    case 'deliver': return {version:target.version,empty:count('empty'),paid:form.get('paid')==='yes'};
    case 'fail': return {version:target.version,reason:String(form.get('reason')).trim()};
    case 'return': return {actual_return:toMinutes(form.get('time'))};
    case 'settle': return {items,water,empty:count('empty'),cash:Math.round(count('cash')*100),
      bank:Math.round(count('bank')*100),loader_minutes:shift.has_loader?count('loader'):0};
  }
}

function operationPath(kind,id) {
  if (['confirm','settle'].includes(kind)) return '/shifts/'+id+'/'+kind;
  if (['start','return'].includes(kind)) return '/trips/'+id+'/'+kind;
  return '/orders/'+id+'/'+kind;
}

function Quantity({label,name,initial,max=10000,step=1}) {
  return <Field label={label}><input name={name} type="number" inputMode={step===1?'numeric':'decimal'}
    defaultValue={initial} min="0" max={max} step={step} required/></Field>;
}

function OperationForm({kind,target,shift,trips,config,busy,error,close,submit}) {
  const stock = kind==='start'?target.stock_items:kind==='settle'?shiftStock(trips):[];
  const now = new Intl.DateTimeFormat('ru-RU',{timeZone:config.timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date());
  const label = kind==='return'?'Зафиксировать возврат':operations[kind];
  const stop = ['arrive','deliver','fail'].includes(kind);
  return <Dialog title={operations[kind]+(stop?' · заказ №'+target.id:'')} close={close}>
    <form onSubmit={e=>{
      e.preventDefault();
      submit(kind,target,operationInput(kind,target,new FormData(e.currentTarget),stock,shift));
    }}>
      <div className="form-body"><div className="form-grid">
        {stop&&<p className="wide sub">{target.address}</p>}
        {kind==='confirm'&&<label className="check wide"><input type="checkbox" name="loader" defaultChecked={shift.has_loader}/>С грузчиком</label>}
        {(kind==='start'||kind==='return')&&<Field label={kind==='start'?'Фактическое время выезда':'Фактическое время возврата'} wide>
          <input type="time" name="time" defaultValue={now}
            min={minuteText(kind==='start'?shift.start_min:target.actual_start)}
            max={kind==='start'?minuteText(shift.end_min-1):undefined} required/>
        </Field>}
        {stock.map(p=><Quantity key={p.product_id} label={p.name+' · полные бутыли'} name={'product-'+p.product_id}
          initial={kind==='start'?p.reserved_water:undefined}/>)}
        {kind==='start'&&<p className="sub wide">Укажите фактическую погрузку по каждому наименованию.</p>}
        {kind==='deliver'&&<><Quantity label="Принято пустой тары, шт." name="empty"/>
          <Field label={'Оплата · '+money(target.total)}><select name="paid" defaultValue="" required>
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
        <button className="primary" disabled={busy}>{busy?'Сохраняем…':label}</button></footer>
    </form>
  </Dialog>;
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

export function DriverShift({day,date,config,send,reload,onOpen,onMap}) {
  const [selected,setSelected] = useState(null);
  const [dialog,setDialog] = useState(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [notice,setNotice] = useState('');
  const pending = useRef(null);
  const writing = useRef(false);
  const shift = day.shifts.find(s=>s.id===selected)??day.shifts[0];
  if (!shift) return <section className="panel"><Empty title="Смена на эту дату не назначена"
    detail="Сверьте дату и уточните у куратора, на какую смену вы назначены."/></section>;

  const trips = day.trips.filter(t=>t.shift_id===shift.id).sort((a,b)=>a.number-b.number);
  const active = trips.find(t=>t.status==='active');
  const planned = trips.find(t=>t.status==='planned');
  const report = day.reports.find(r=>r.shift_id===shift.id);
  const activeStops = day.orders.filter(o=>o.trip_id===active?.id&&o.status==='assigned');
  const today = date===config.today;
  const open = (kind,target) => {setError('');setNotice('');setDialog({kind,target});};
  const close = () => {if (!writing.current) setDialog(null);};
  async function run(kind,target,body) {
    if (writing.current) return;
    const path = operationPath(kind,target.id);
    const signature = JSON.stringify([path,body]);
    if (pending.current?.signature!==signature) pending.current = {signature,key:crypto.randomUUID()};
    writing.current = true;
    setBusy(true);setError('');setNotice('');
    try {
      await send(path,body,'POST',pending.current.key);
      await reload();
      pending.current = null;
      setDialog(null);
      setNotice(kind==='arrive'?'Прибытие отмечено.':'Сохранено.');
    } catch (err) {
      setError(err.message);
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  return <div className="driver-work">
    {notice&&<p className="success" role="status">{notice}</p>}
    <section className="panel driver-panel"><header className="trip-head"><div><h2>{shift.vehicle_name}</h2>
      <small>{minuteText(shift.start_min)}–{minuteText(shift.end_min)} · {shift.has_loader?'С грузчиком':'Без грузчика'}</small></div>
      <span className="pill assigned">{shiftStates[shift.status]}</span></header>
      {day.shifts.length>1&&<Field label="Выберите смену"><select value={shift.id} disabled={busy} onChange={e=>setSelected(Number(e.target.value))}>
        {day.shifts.map(s=><option key={s.id} value={s.id}>{s.vehicle_name} · {minuteText(s.start_min)}–{minuteText(s.end_min)}</option>)}
      </select></Field>}
      <div className="actions">
        {date>=config.today&&shift.status==='pending'&&<button className="primary" onClick={()=>open('confirm',shift)}>Подтвердить выход</button>}
        {today&&!active&&planned&&['confirmed','active'].includes(shift.status)&&
          <button className="primary" onClick={()=>open('start',planned)}>Проверить загрузку и выехать</button>}
        {today&&active&&!activeStops.length&&<button className="primary" onClick={()=>open('return',active)}>Отметить возврат</button>}
        {today&&shift.status==='active'&&trips.length>0&&trips.every(t=>t.status==='returned')&&
          <button className="primary" onClick={()=>open('settle',shift)}>Сдать тару и деньги</button>}
        {trips.length>0&&<button onClick={onMap}>Карта рейсов</button>}
      </div>
      {!trips.length&&shift.status==='confirmed'&&<p className="sub">После назначения куратором рейс появится здесь.</p>}
    </section>

    {trips.map(trip=>{
      const stops = day.orders.filter(o=>o.trip_id===trip.id&&o.status!=='cancelled').sort((a,b)=>a.position-b.position);
      const canWork = today&&trip.status==='active';
      return <section className="panel driver-panel" key={trip.id}><header className="trip-head"><div><h2>Рейс {trip.number}</h2>
        <small>{stops.length} точек · {trip.planned_water} бут. по плану{trip.status!=='planned'&&' · '+trip.water_left+' полных · '+trip.empty_collected+' пустых'}</small></div>
        <span className="pill assigned">{tripStates[trip.status]}</span></header>
        <ol className="driver-stops">{stops.map(order=><li key={order.id}><div className="driver-stop-head">
          <div><button className="link-button" onClick={()=>onOpen(order.id)}>Заказ №{order.id} · {order.address}</button>
          <p className="sub">{minuteText(order.window_start)}–{minuteText(order.window_end)} · {order.water} бут. · {money(order.total)} · {order.payment_method==='cash'?'наличные':'безнал'}</p></div>
          <Status status={order.status}/></div>
          {order.arrived_at&&<p className="sub">Прибытие отмечено</p>}
          {canWork&&order.status==='assigned'&&<div className="actions">
            {!order.arrived_at&&<button onClick={()=>open('arrive',order)}>Прибыл</button>}
            <button className="primary" onClick={()=>open('deliver',order)}>Подтвердить доставку</button>
            <button onClick={()=>open('fail',order)}>Проблема с доставкой</button>
          </div>}
        </li>)}</ol>
      </section>;
    })}
    {report&&<Settlement report={report}/>}
    {dialog&&<OperationForm {...dialog} shift={shift} trips={trips} config={config} busy={busy}
      error={error} close={close} submit={run}/>}
  </div>;
}
