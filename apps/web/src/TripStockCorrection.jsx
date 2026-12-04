import React, {useRef,useState} from 'react';
import {Dialog,Field} from './ui';

export function TripStockCorrection({trip,shift,products,send,close,saved}) {
  const [added,setAdded]=useState([]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const attempt=useRef(null);
  const known=trip.stock_items;
  const available=products.filter(p=>p.active&&!known.some(item=>item.product_id===p.id));
  const brands=[...known,...available.filter(p=>added.includes(p.id)).map(p=>({
    product_id:p.id,name:p.name,water_left:0,reserved_water:0,
  }))];

  async function save(event) {
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    const enteredWater=brands.map(brand=>form.get('water-'+brand.product_id));
    const enteredEmpty=form.get('empty');
    const reason=String(form.get('reason')).trim();
    if(enteredWater.every(value=>value==='')&&enteredEmpty===''){
      setError('Введите хотя бы один остаток, который подтвердил экспедитор.');
      return;
    }
    if(!reason){
      setError('Коротко напишите, почему уточняете остаток.');
      return;
    }
    const input={
      revision:trip.stock_revision,
      items:brands.map((brand,index)=>({product_id:brand.product_id,
        water:enteredWater[index]===''?brand.water_left:Number(enteredWater[index])})),
      empty:enteredEmpty===''?trip.empty_collected:Number(enteredEmpty),
      reason,
    };
    const signature=JSON.stringify(input);
    if(attempt.current?.signature!==signature)attempt.current={signature,key:crypto.randomUUID()};
    setError('');
    setBusy(true);
    try {
      const {changed}=await send('/trips/'+trip.id+'/stock-correction',input,'POST',attempt.current.key);
      saved(changed?'Остаток сохранён. Свободный запас для новых заказов пересчитан.':'Введённый остаток совпадает с учётом WaySlate.');
    }catch(err){
      setError(err.message);
    }finally{
      setBusy(false);
    }
  }

  return <Dialog title="Уточнить остаток на борту" close={()=>{if(!busy)close();}}>
    <form onSubmit={save}>
      <div className="form-body">
        <p><b>Рейс {trip.number}</b> · {shift.driver_name} · {shift.vehicle_name}</p>
        <p>Попросите экспедитора пересчитать бутыли в машине после того, как он запишет выполненные доставки и продажи.</p>
        <p className="sub">Введите количества, которые он подтвердил. Пустое поле сохраняет остаток по учёту WaySlate.</p>
        <fieldset disabled={busy}><legend>Фактический остаток в машине</legend>
          <div className="form-grid">
            {brands.map(p=><div key={p.product_id} className="wide">
              <Field label={p.name+' · пересчитано полных бутылей, шт.'}>
                <input name={'water-'+p.product_id} type="number" inputMode="numeric" min="0" max="10000" step="1"
                  aria-describedby={'stock-book-'+p.product_id}/>
              </Field>
              <small className="sub" id={'stock-book-'+p.product_id}>По учёту WaySlate {p.water_left} бут. · из них в резерве {p.reserved_water} бут.</small>
            </div>)}
            {available.length>0&&<details className="wide"><summary>Добавить другой бренд</summary>
              {available.map(p=><label key={p.id} className="check"><input type="checkbox" checked={added.includes(p.id)}
                onChange={event=>setAdded(ids=>event.target.checked?[...ids,p.id]:ids.filter(id=>id!==p.id))}/>{p.name}</label>)}
            </details>}
            <div className="wide">
              <Field label="Пересчитано пустых бутылей, шт.">
                <input name="empty" type="number" inputMode="numeric" min="0" max="10000" step="1" aria-describedby="stock-empty-book"/>
              </Field>
              <small className="sub" id="stock-empty-book">По учёту WaySlate {trip.empty_collected} шт. пустой тары.</small>
            </div>
            <Field label="Причина уточнения" wide><textarea name="reason" maxLength="500" rows="2"
              placeholder="Например, экспедитор пересчитал остаток" required/></Field>
          </div>
        </fieldset>
        {error&&<p className="error" role="alert">{error}</p>}
      </div>
      <footer className="dialog-footer">
        <button type="button" disabled={busy} onClick={close}>Закрыть</button>
        <button className="primary" disabled={busy||!brands.length}>{busy?'Сохраняем…':'Сохранить остаток'}</button>
      </footer>
    </form>
  </Dialog>;
}
