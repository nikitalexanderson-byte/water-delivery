import React from 'react';
import {money} from './ui';

export function customerSaleTotal(trip,orderId) {
  return trip?.sale_groups?.find(group=>group.related_ids.includes(orderId));
}

export function CustomerSaleTotal({trip,orderId}) {
  const total=customerSaleTotal(trip,orderId);
  if(!total)return null;
  return <p className="sub">{total.delivery_ids.includes(orderId)?'С учётом допродажи':'Уже выдано этому клиенту'}
    {' '}<b>{total.water} бут. · {money(total.amount)}</b></p>;
}

export function MallWaterSales({shift}) {
  if(!shift?.mall_sales?.length)return null;
  return <section className="panel driver-panel" aria-label="ТЦ Тёплый Стан, вода по этажам">
    <h3>ТЦ Тёплый Стан · вода по этажам за смену</h3>
    <ul className="driver-stops">{shift.mall_sales.map(sale=><li key={sale.id}>
      Этаж {sale.mall_floor} · <b>{sale.water} бут. · {money(sale.amount)}</b>
    </li>)}</ul>
  </section>;
}

export function TripSales({trip,orders,onOpen}) {
  const groups=trip.sale_groups??[];
  const byId=new Map(orders.map(order=>[order.id,order]));
  const pumps=trip.pump_sales??[];
  const byPump=new Map(pumps.map(pump=>[pump.id,pump]));
  const standalone=pumps.filter(pump=>pump.order_id==null);
  return <>
    {groups.length>0&&<section aria-label="Продажи на месте" className="trip-sales"><h3>Продажи на месте</h3>
      <ul className="driver-stops">{groups.map(group=><li key={group.id}>
        <strong>{group.name}{group.mall_floor!=null?' · этаж '+group.mall_floor:' · '+group.address}</strong>
        <p>Всего <b>{group.water} бут. · {money(group.amount)}</b>{group.unpaid>0&&' · не оплачено '+money(group.unpaid)}</p>
        <ul className="sale-entries">{[...group.delivery_ids,...group.sale_ids].map(id=>{
          const order=byId.get(id);
          if(!order)return null;
          return <li key={id}><button className="link-button" onClick={()=>onOpen(id)}>
            {order.origin==='office'?'Заказ':'Продажа на месте'} №{id} · {order.name}
          </button><span> · {order.water} бут. · {money(order.total)}</span></li>;
        })}
        {group.pump_ids.map(id=><li key={'pump-'+id}>Помпа · {byPump.get(id).quantity} шт. · {money(byPump.get(id).amount)}</li>)}</ul>
      </li>)}</ul>
    </section>}
    {standalone.length>0&&<section aria-label="Продажи помп" className="trip-sales"><h3>Продажи помп</h3>
      <ul className="driver-stops">{standalone.map(sale=><li key={sale.id}>
        <strong>{sale.address}</strong><p>{sale.quantity} шт. · {money(sale.amount)} · {sale.paid?'Оплата подтверждена':'Пока не оплачено'}</p>
      </li>)}</ul>
    </section>}
  </>;
}
