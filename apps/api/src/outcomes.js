import {one} from './db.js';
import {ensure} from './auth.js';
import {audit,stock} from './day.js';
import {correctTripStock,deliver,sellPump} from './execution.js';
import {tripStock} from './stock-items.js';
import {orderLines,saveLines} from './products.js';

export async function failDelivery(tx,user,id,input){
  const order=await one(tx,`SELECT o.version,o.status,t.status AS trip_status FROM orders o JOIN trips t ON o.trip_id=t.id
    JOIN shifts s ON t.shift_id=s.id JOIN customers c ON c.id=o.customer_id
    WHERE o.id=$1 AND s.driver_id=$2 AND c.team_id=$3`,[id,user.id,user.team_id]);
  ensure(order,'Заказ не найден',404);
  ensure(order.status==='assigned' && order.trip_status==='active' && input.version===order.version,
    'Точка изменилась или рейс уже завершён');
  await tx.query("UPDATE orders SET status='failed',failure_reason=$1,version=version+1 WHERE id=$2",[input.reason,id]);
  await audit(tx,user,'order.failed',id,input);
  return {ok:true};
}

export async function onSiteSale(tx,user,id,input,config){
  const trip=await one(tx,`SELECT t.status,s.date::text AS date,s.start_min,s.end_min FROM trips t
    JOIN shifts s ON s.id=t.shift_id JOIN accounts a ON a.id=s.driver_id
    WHERE t.id=$1 AND s.driver_id=$2 AND a.team_id=$3`,[id,user.id,user.team_id]);
  ensure(trip,'Рейс не найден',404);
  ensure(trip.status==='active','Продажа доступна в активном рейсе');
  const point=input.customer_order_id&&await one(tx,`SELECT o.*,t.status AS trip_status FROM orders o JOIN trips t ON t.id=o.trip_id
    JOIN shifts s ON s.id=t.shift_id JOIN customers c ON c.id=o.customer_id
    WHERE t.id=$1 AND s.driver_id=$2 AND o.id=$3 AND o.origin='office' AND c.team_id=$4`,
    [id,user.id,input.customer_order_id,user.team_id]);
  if(input.customer_order_id){
    ensure(point,'Точка этого рейса не найдена',404);
    ensure(['assigned','delivered'].includes(point.status),'Продажа доступна при посещении клиента');
  }
  const balance=await stock(tx,id);
  const basket=await orderLines(tx,input,user.team_id);
  const product=basket.lines[0];
  const brands=await tripStock(tx,[id]);
  if(input.past_sale){
    // Both the reconstructed balance and the sale are recorded in the same transaction.
    const counts=new Map(brands.map(p=>[p.product_id,p.water_left]));
    counts.set(product.product_id,input.past_sale.water_left+input.water);
    await correctTripStock(tx,user,id,{
      revision:input.past_sale.revision,empty:balance.empty,
      items:[...counts].map(([product_id,water])=>({product_id,water})),
      reason:'Сверка при записи ранее выполненной продажи',
    });
  }else{
    const reserved=await one(tx,"SELECT COALESCE(sum(water),0)::int AS water FROM orders WHERE trip_id=$1 AND status='assigned'",[id]);
    ensure(input.water<=balance.water-reserved.water,'Запас воды зарезервирован для других доставок');
    const available=brands.find(p=>p.product_id===product.product_id);
    ensure(available && available.water_left-available.reserved_water>=input.water,'Нет свободного остатка: '+product.name);
  }
  let sale;
  const mall=input.mall_floor!==undefined;
  const venue='ТЦ Тёплый Стан';
  let walkUp=mall?{name:venue,phone:'',address:venue,category:'retail'}:input.new_customer;
  if(input.existing_customer){
    const record=await one(tx,'SELECT id,name,phone,address FROM customers WHERE id=$1 AND team_id=$2 AND mall_floor IS NULL',
      [input.existing_customer.id,user.team_id]);
    ensure(record,'Клиент не найден',404);
    walkUp={...record,category:input.existing_customer.category};
  }
  if(walkUp){
    const {name,phone,address,category}=walkUp;
    let customerId=walkUp.id;
    if(!customerId){
      const created=mall?await one(tx,`INSERT INTO customers(name,phone,address,team_id,mall_floor) VALUES($1,$2,$3,$4,$5)
          ON CONFLICT(team_id,mall_floor) WHERE mall_floor IS NOT NULL DO UPDATE SET address=EXCLUDED.address RETURNING id`,
        [name,phone,address,user.team_id,input.mall_floor]):
        await one(tx,'INSERT INTO customers(name,phone,address,team_id) VALUES($1,$2,$3,$4) RETURNING id',
          [name,phone,address,user.team_id]);
      customerId=created.id;
    }
    sale=await one(tx,`INSERT INTO orders(customer_id,name,phone,address,address_verified,date,window_start,window_end,
      water,new_shells,water_price,shell_price,category,payment_method,company,note,trip_id,status,origin,water_subtotal,floor,mall_floor)
      VALUES($1,$2,$3,$4,true,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'Продажа на месте',$15,'assigned','on_site',$16,$17,$18)
      RETURNING id,version`,[customerId,name,phone,address,trip.date,trip.start_min,trip.end_min,input.water,input.new_shells,
        input.water_price,config.shellPrice,category,input.payment_method,input.company,id,basket.water_subtotal,input.mall_floor??1,input.mall_floor??null]);
  }else sale=await one(tx,`INSERT INTO orders(customer_id,name,phone,address,address_verified,date,window_start,window_end,
    water,new_shells,water_price,shell_price,category,payment_method,company,floor,lift,checkpoint,height_limit_mm,
    note,trip_id,position,eta,status,origin,source_order_id,alt_phone,entrance,unit,intercom,access_instructions,paid_entry,latitude,longitude,
    parking_minutes,has_cart,can_deliver_today,early_delivery_date)
    SELECT customer_id,name,phone,address,address_verified,date,window_start,window_end,
    $2,$3,$4,$5,category,$6,$7,floor,lift,checkpoint,height_limit_mm,'Продажа на месте',trip_id,position,eta,'assigned','on_site',id,
    alt_phone,entrance,unit,intercom,access_instructions,paid_entry,latitude,longitude,parking_minutes,has_cart,can_deliver_today,early_delivery_date
    FROM orders WHERE id=$1 RETURNING id,version`,[point.id,input.water,input.new_shells,input.water_price,config.shellPrice,
      input.payment_method,input.company]);
  await saveLines(tx,sale.id,basket.lines);
  await deliver(tx,user,sale.id,{version:sale.version,empty:input.empty,paid:input.paid});
  if(input.pump)await sellPump(tx,user,id,{...input.pump,address:mall?`${venue}, этаж ${input.mall_floor}`:walkUp?.address??point.address,
    payment_method:input.payment_method,company:input.company,paid:input.paid},sale.id);
  await audit(tx,user,'order.on_site',sale.id,{source_order_id:point?.id??null,
    ...(input.past_sale?{recorded_after_handover:true}:{}),
  });
  return {ok:true,id:sale.id};
}

export async function rescheduleFailed(tx,user,order,input){
  ensure(!order.rescheduled_to,'Повторный заказ уже создан');
  const copy=await one(tx,`INSERT INTO orders(customer_id,name,phone,address,address_verified,date,window_start,window_end,
    water,new_shells,water_price,shell_price,category,payment_method,company,floor,lift,checkpoint,height_limit_mm,note,source_order_id,water_subtotal,
    alt_phone,entrance,unit,intercom,access_instructions,paid_entry,latitude,longitude,parking_minutes,has_cart,can_deliver_today,early_delivery_date)
    SELECT customer_id,name,phone,address,address_verified,$2,$3,$4,water,new_shells,water_price,shell_price,category,payment_method,
    company,floor,lift,checkpoint,height_limit_mm,note,id,water_subtotal,alt_phone,entrance,unit,intercom,access_instructions,paid_entry,latitude,longitude,
    parking_minutes,has_cart,can_deliver_today,early_delivery_date
    FROM orders WHERE id=$1 AND EXISTS(SELECT 1 FROM customers c WHERE c.id=orders.customer_id AND c.team_id=$5) RETURNING id`,
    [order.id,input.date,input.window_start,input.window_end,user.team_id]);
  ensure(copy,'Заказ не найден',404);
  await tx.query(`INSERT INTO order_items(order_id,product_id,name,water,water_price)
    SELECT $1,product_id,name,water,water_price FROM order_items WHERE order_id=$2`,[copy.id,order.id]);
  await tx.query('UPDATE orders SET rescheduled_to=$1,version=version+1 WHERE id=$2',[copy.id,order.id]);
  await audit(tx,user,'order.rescheduled_after_failure',order.id,{new_order_id:copy.id,date:input.date});
  return {ok:true,id:copy.id};
}
