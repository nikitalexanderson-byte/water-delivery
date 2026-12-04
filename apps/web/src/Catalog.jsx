import React,{useRef,useState} from 'react';
import {Dialog,Empty,Field,money,SearchField} from './ui';

export function Catalog({products,canEdit,edit,pumpPrice,editPump}) {
  const [query,setQuery]=useState('');
  const visible=products.filter(p=>p.name.toLocaleLowerCase('ru').includes(query.trim().toLocaleLowerCase('ru')));
  return <><section className="panel"><header className="panel-head"><h2>Бренды воды <span>{visible.length}</span></h2>
    <SearchField label="Поиск по брендам" placeholder="Название бренда" value={query} onChange={e=>setQuery(e.target.value)}/></header>
    {visible.length?<div className="table-scroll"><table><caption className="sr-only">Каталог воды в бутылях по 19 литров</caption>
      <thead><tr><th scope="col">Название</th><th scope="col">Цена за 19 л</th><th scope="col">Для заказа</th></tr></thead><tbody>
      {visible.map(p=><tr key={p.id}><td>{canEdit?<button className="link-button" onClick={()=>edit(p)} aria-label={'Изменить бренд '+p.name}>{p.name}</button>:<strong>{p.name}</strong>}</td>
        <td className="nowrap measure">{money(p.water_price)}</td><td><span className={'pill '+(p.active?'good':'')}>{p.active?'Доступен':'В архиве'}</span></td></tr>)}
      </tbody></table></div>:<Empty title={query?'Совпадений нет':'В каталоге пока нет брендов'}/>}
  </section>
  <section className="panel"><header className="panel-head"><h2>Аксессуары</h2></header>
    <div className="table-scroll"><table><thead><tr><th scope="col">Название</th><th scope="col">Цена за штуку</th></tr></thead>
      <tbody><tr><td>{canEdit?<button className="link-button" aria-label="Изменить цену помпы" onClick={editPump}>Помпа для воды</button>:
        <strong>Помпа для воды</strong>}</td>
        <td>{pumpPrice==null?'Указывается при продаже':money(pumpPrice)}</td></tr></tbody>
    </table></div>
  </section></>;
}

export function PumpPriceDialog({pumpPrice,send,close,saved}) {
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  return <Dialog title="Помпа для воды" close={()=>{if(!busy)close();}}><form onSubmit={async event=>{
    event.preventDefault();
    const price=new FormData(event.currentTarget).get('price');
    setBusy(true);setError('');
    try {
      await send('/pump-price',{unit_price:price===''?null:Math.round(Number(price)*100)},'PATCH');
      saved('Цена помпы сохранена.');
    }catch(err){setError(err.message);}finally{setBusy(false);}
  }}>
    <div className="form-body"><Field label="Цена за помпу, ₽">
      <input name="price" type="number" step="0.01" min="0.01" max="100000" defaultValue={pumpPrice==null?'':pumpPrice/100}/>
    </Field><p className="sub">Оставьте поле пустым, чтобы экспедитор вводил цену при продаже.</p>
    {error&&<p className="error" role="alert">{error}</p>}</div>
    <footer className="dialog-footer"><button type="button" disabled={busy} onClick={close}>Закрыть</button>
      <button className="primary" disabled={busy}>Сохранить цену</button></footer>
  </form></Dialog>;
}

export function ProductDialog({product,send,close,saved}) {
  const [name,setName]=useState(product?.name||'');
  const [price,setPrice]=useState(product?String(product.water_price/100):'');
  const [active,setActive]=useState(product?.active??true);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const attempt=useRef(null);
  async function save(e) {
    e.preventDefault();setError('');
    if(!name.trim()){setError('Введите название бренда.');return;}
    const data={name:name.trim(),water_price:Math.round(Number(price)*100),...(product?{active}:{})};
    const signature=JSON.stringify(data);
    if(attempt.current?.signature!==signature)attempt.current={signature,key:crypto.randomUUID()};
    setBusy(true);
    try{
      await send(product?'/products/'+product.id:'/products',data,product?'PATCH':'POST',attempt.current.key);
      saved(product?'Изменения бренда сохранены.':'Бренд добавлен в каталог.');
    }catch(err){setError(err.message);}finally{setBusy(false);}
  }
  return <Dialog title={product?'Карточка бренда':'Новый бренд воды'} close={()=>{if(!busy)close();}}>
    <form onSubmit={save}><div className="form-body"><fieldset><legend>Вода в бутылях 19 л</legend><div className="form-grid">
      <Field label="Название бренда" wide><input required autoFocus maxLength={120} value={name} onChange={e=>setName(e.target.value)}/></Field>
      <Field label="Цена за бутыль, ₽"><input type="number" required min="0.01" max="100000" step="0.01" value={price} onChange={e=>setPrice(e.target.value)}/></Field>
      {product&&<label className="check wide"><input type="checkbox" checked={active} onChange={e=>setActive(e.target.checked)}/>Доступен для новых заказов</label>}
    </div></fieldset></div>{error&&<p className="error" role="alert">{error}</p>}
    <footer className="dialog-footer"><button type="button" onClick={close} disabled={busy}>Закрыть</button><button className="primary" disabled={busy}>{product?'Сохранить бренд':'Добавить бренд'}</button></footer></form>
  </Dialog>;
}
