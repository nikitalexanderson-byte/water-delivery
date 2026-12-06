import {calendar} from './config.js';
import {one,writeLock} from './db.js';
import {saveLines} from './products.js';
import {recordItems} from './stock-items.js';

const marker='play-review-2026-12';
const base={address:'Учебная база WaySlate',lat:55.709,lon:37.546};
const points=[
  {name:'Учебная точка «Маяк»',address:'Учебная набережная, 7',lat:55.704,lon:37.553,water:4},
  {name:'Учебная точка «Берег»',address:'Демонстрационный проезд, 8',lat:55.712,lon:37.563,water:6},
];

export async function provisionPlayReview(db,config,credentials){
  const {today}=calendar(config);
  return db.transaction(async tx=>{
    await writeLock(tx);
    if(await one(tx,'SELECT 1 FROM seed_history WHERE name=$1',[marker]))return;
    const team=await one(tx,`INSERT INTO teams(name,base_address,base_lat,base_lon,pump_price)
      VALUES('WaySlate · Google Play Review',$1,$2,$3,50000) RETURNING id`,[base.address,base.lat,base.lon]);
    await tx.query(`INSERT INTO accounts(email,name,role,password_hash,team_id)
      VALUES($1,'Учебный оператор','operator',$2,$3)`,[credentials.office.email,credentials.office.hash,team.id]);
    const driver=await one(tx,`INSERT INTO accounts(email,name,role,password_hash,team_id)
      VALUES($1,'Учебный экспедитор','driver',$2,$3) RETURNING id`,[credentials.driver.email,credentials.driver.hash,team.id]);
    const vehicle=await one(tx,`INSERT INTO vehicles(name,capacity_kg,length_mm,body_height_mm,team_id,load_limit_bottles)
      VALUES('Учебный автомобиль',3200,4200,2200,$1,130) RETURNING id`,[team.id]);
    const product=await one(tx,`INSERT INTO products(name,water_price,team_id)
      VALUES('Учебная вода 19 л',35000,$1) RETURNING id,name,water_price`,[team.id]);
    const customers=[];
    for(const [index,point] of points.entries()){
      const phone='+7000000000'+(index+1);
      const customer=await one(tx,`INSERT INTO customers(name,phone,address,team_id)
        VALUES($1,$2,$3,$4) RETURNING id`,[point.name,phone,point.address,team.id]);
      customers.push({...point,phone,id:customer.id});
    }

    const {rows:shifts}=await tx.query(`INSERT INTO shifts(driver_id,vehicle_id,date,start_min,end_min,status)
      SELECT $1,$2,$3::date + offset_days,480,1260,'active' FROM generate_series(0,29) AS offset_days
      RETURNING id,date`,[driver.id,vehicle.id,today]);
    for(const shift of shifts){
      const trip=await one(tx,`INSERT INTO trips(shift_id,number,status,actual_start,base_address,base_lat,base_lon)
        VALUES($1,1,'active',480,$2,$3,$4) RETURNING id`,[shift.id,base.address,base.lat,base.lon]);
      const load=await one(tx,`INSERT INTO inventory(trip_id,kind,full_delta,empty_delta)
        VALUES($1,'load',20,0) RETURNING id`,[trip.id]);
      await recordItems(tx,load.id,new Map([[product.id,20]]),1);
      for(const [index,customer] of customers.entries()){
        const order=await one(tx,`INSERT INTO orders(customer_id,name,phone,address,address_verified,date,
          window_start,window_end,water,new_shells,water_price,shell_price,category,payment_method,
          status,trip_id,position,eta,latitude,longitude)
          VALUES($1,$2,$3,$4,true,$5,480,1260,$6,0,$7,$8,'retail','cash',
            'assigned',$9,$10,$11,$12,$13) RETURNING id`,[customer.id,customer.name,customer.phone,customer.address,
          shift.date,customer.water,product.water_price,config.shellPrice,trip.id,index+1,525+20*index,customer.lat,customer.lon]);
        await saveLines(tx,order.id,[{product_id:product.id,name:product.name,water:customer.water,water_price:product.water_price}]);
      }
    }
    await tx.query('INSERT INTO seed_history(name) VALUES($1)',[marker]);
  });
}
