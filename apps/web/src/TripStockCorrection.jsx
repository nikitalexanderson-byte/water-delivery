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
    const input={
      revision:trip.stock_revision,
      items:brands.map(p=>({product_id:p.product_id,water:Number(form.get('water-'+p.product_id))})),
      empty:Number(form.get('empty')),
      reason:String(form.get('reason')).trim(),
    };
    const signature=JSON.stringify(input);
    if(attempt.current?.signature!==signature)attempt.current={signature,key:crypto.randomUUID()};
    setError('');
    setBusy(true);
    try {
      const {changed}=await send('/trips/'+trip.id+'/stock-correction',input,'POST',attempt.current.key);
      saved(changed?'Остаток на борту уточнён. Можно повторить перенос заказа.':'Остаток на борту совпадает с учётом.');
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
        <p className="sub">Сначала оформите уже выполненные доставки и продажи, включая принятую по ним тару.
          Затем внесите текущий остаток, который подтвердил экспедитор.</p>
        <fieldset disabled={busy}><legend>Фактический остаток в машине</legend>
          <div className="form-grid">
            {brands.map(p=><div key={p.product_id} className="wide">
              <Field label={p.name+' · полные бутыли'}>
                <input name={'water-'+p.product_id} type="number" inputMode="numeric" min="0" max="10000" step="1"
                  placeholder={String(p.water_left)} required/>
              </Field>
              <small className="sub">По учёту {p.water_left} бут. · в резерве {p.reserved_water} бут.</small>
            </div>)}
            {available.length>0&&<details className="wide"><summary>Добавить другой бренд</summary>
              {available.map(p=><label key={p.id} className="check"><input type="checkbox" checked={added.includes(p.id)}
                onChange={event=>setAdded(ids=>event.target.checked?[...ids,p.id]:ids.filter(id=>id!==p.id))}/>{p.name}</label>)}
            </details>}
            <div className="wide">
              <Field label="Пустая тара на борту, шт.">
                <input name="empty" type="number" inputMode="numeric" min="0" max="10000" step="1"
                  defaultValue={trip.empty_collected} required/>
              </Field>
              <small className="sub">Укажите всю пустую тару в машине. Оставьте число без изменения, если уточняете только воду.</small>
            </div>
            <Field label="Причина уточнения" wide><textarea name="reason" maxLength="500" rows="2" required/></Field>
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
