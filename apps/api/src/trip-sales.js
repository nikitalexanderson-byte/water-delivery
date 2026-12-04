function text(value='') {
  return value.trim().toLocaleLowerCase('ru').replaceAll('ё','е').replace(/["«»,]/gu,' ').replace(/\s+/gu,' ').trim();
}

function customerAtAddress(order) {
  if(order.mall_floor!=null)return 'mall:'+order.mall_floor;
  const phone=order.phone.replace(/\D/g,'').replace(/^[78](?=\d{10}$)/,'');
  const address=text(order.address).replace(/^(?:ул\.?|улица)\s+/u,'');
  const customer=phone?JSON.stringify([text(order.name),phone]):'customer:'+order.customer_id;
  return JSON.stringify([customer,address]);
}

export function groupTripSales(orders,pumps) {
  const delivered=orders.filter(order=>order.status==='delivered');
  const planned=orders.filter(order=>order.origin==='office'&&['assigned','delivered'].includes(order.status));
  const points=new Map(planned.map(order=>[order.id,order]));
  const groups=new Map();
  const groupBySale=new Map();
  for(const order of delivered.filter(order=>order.origin==='on_site')){
    const point=points.get(order.source_order_id);
    const primary=point??order;
    const id=customerAtAddress(primary);
    if(!groups.has(id))groups.set(id,{id,name:primary.name,address:primary.address,mall_floor:order.mall_floor,
      related_ids:[],delivery_ids:[],sale_ids:[],pump_ids:[],water:0,amount:0,unpaid:0});
    const group=groups.get(id);
    group.sale_ids.push(order.id);
    group.water+=order.water;
    group.amount+=Number(order.total);
    if(!order.paid)group.unpaid+=Number(order.total);
    groupBySale.set(order.id,group);
  }
  for(const order of planned){
    const group=groups.get(customerAtAddress(order));
    if(!group)continue;
    group.related_ids.push(order.id);
    if(order.status!=='delivered')continue;
    group.delivery_ids.push(order.id);
    group.water+=order.water;
    group.amount+=Number(order.total);
    if(!order.paid)group.unpaid+=Number(order.total);
  }
  for(const pump of pumps){
    const group=groupBySale.get(pump.order_id);
    if(!group)continue;
    group.pump_ids.push(pump.id);
    group.amount+=Number(pump.amount);
    if(!pump.paid)group.unpaid+=Number(pump.amount);
  }
  return [...groups.values()];
}
