import {test,expect} from '@playwright/test';

const password='e2e-farvater-local';
async function signIn(page,role='dispatcher',url='/'){
  await page.goto(url);
  await page.getByLabel('Электронная почта').fill(role+'@farvater.test');
  await page.getByLabel('Пароль',{exact:true}).fill(password);
  await page.getByRole('button',{name:'Войти',exact:true}).click();
  await expect(page.getByRole('heading',{name:url==='/'?'Заказы на день':'Карта рейсов',exact:true})).toBeVisible();
}
async function auth(request,role){
  const response=await request.post('/api/login',{data:{email:role+'@farvater.test',password}});
  expect(response.ok()).toBeTruthy();
  return {Authorization:'Bearer '+(await response.json()).token};
}
const iframe=page=>page.frameLocator('iframe[title="Карта с остановками рейсов"]');
async function totals(page,values){
  const stats=page.locator('.atlas-stats strong');
  await expect(stats).toHaveCount(4);
  for(const [index,value] of values.entries())await expect(stats.nth(index)).toHaveText(value);
}

test('учебные рейсы: итоги, выбор карты и списка, схема и полностью локальная загрузка',async({page,baseURL})=>{
  const requestedTiles=[];
  await page.context().route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(/^https?:$/.test(url.protocol)&&url.origin!==new URL(baseURL).origin){
      if(url.hostname==='tile.openstreetmap.org')requestedTiles.push(url.pathname);
      await route.abort();
    }
    else await route.continue();
  });
  await signIn(page,'dispatcher','/?view=atlas&example=1');
  await totals(page,['2','9','219 бут.',/4\s?380 кг/]);
  const map=iframe(page);
  await expect(map.locator('.stop-icon')).toHaveCount(9);
  await expect(map.getByRole('button',{name:'География'})).toHaveAttribute('aria-pressed','true');
  await map.getByTitle(/точка 1, Таганский район/).click();
  await expect(page.getByRole('combobox',{name:'Выбранный рейс'})).toHaveValue('demo-1');
  const list=page.getByRole('complementary',{name:'Остановки выбранного рейса'});
  await expect(list.getByRole('button',{name:/Таганский район/})).toHaveAttribute('aria-pressed','true');
  await expect(map.locator('.leaflet-popup')).toHaveCount(1);
  await expect(map.locator('.leaflet-popup')).toContainText('Таганский район');
  await page.getByRole('button',{name:'Только этот рейс'}).click();
  await totals(page,['1','4','89 бут.',/1\s?780 кг/]);
  await expect(map.locator('.stop-icon')).toHaveCount(4);
  const basmanny=list.getByRole('button',{name:/Басманный район/});
  await basmanny.click();
  await expect(map.locator('.leaflet-popup')).toHaveCount(1);
  await expect(map.locator('.leaflet-popup')).toContainText('Басманный район');
  await map.locator('.leaflet-popup-close-button').click();
  await expect(map.locator('.leaflet-popup')).toHaveCount(0);
  await basmanny.click();
  await expect(map.locator('.leaflet-popup')).toContainText('Басманный район');
  const yandex=new URL(await list.getByRole('link',{name:/Яндекс Картах/}).getAttribute('href'));
  expect(yandex.host).toBe('yandex.ru');
  expect(yandex.searchParams.get('rtt')).toBe('auto');
  const path=yandex.searchParams.get('rtext').split('~');
  expect(path).toHaveLength(6);
  expect(path[0]).toBe('55.439039,37.524452');
  expect(path.at(-1)).toBe(path[0]);
  await map.getByRole('button',{name:'Схема',exact:true}).click();
  await expect(map.locator('#caption')).toContainText(/без масштаба/i);
  await page.getByRole('button',{name:'Показать все рейсы'}).click();
  await totals(page,['2','9','219 бут.',/4\s?380 кг/]);
  await expect(map.locator('.stop-icon')).toHaveCount(9);
  await page.getByRole('button',{name:'Скрыть список'}).click();
  await expect(list).toHaveCount(0);
  await page.getByRole('button',{name:'Показать список'}).click();
  await expect(list).toBeVisible();
  // All external requests were blocked throughout, including browser-injected scripts.
  expect(requestedTiles).toEqual([]);
});

test('учебная карта открывается на весь экран и сворачивается с клавиатуры',async({page})=>{
  await page.goto('/?public-map=1');
  const expand=page.getByRole('button',{name:'На весь экран',exact:true});
  for(const size of [{width:390,height:844},{width:1280,height:800}]){
    await page.setViewportSize(size);
    await expand.click();
    const dialog=page.getByRole('dialog',{name:'Карта рейсов'});
    await expect(dialog).toBeVisible();
    await expect(iframe(page).locator('.stop-icon')).toHaveCount(9);
    const box=await dialog.locator('iframe').boundingBox();
    expect(box.width).toBe(size.width);
    expect(box.height).toBeGreaterThan(size.height-85);
    await iframe(page).getByRole('button',{name:'Весь маршрут',exact:true}).focus();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(expand).toBeFocused();
  }
});

test('настроенная база видна на карте и замыкает оба учебных маршрута',async({page})=>{
  const base={base_lat:55.75,base_lon:37.6,base_address:'Учебная производственная база'};
  await page.route('**/api/config',async route=>{
    const response=await route.fetch();
    await route.fulfill({response,json:{...await response.json(),...base}});
  });
  await signIn(page,'dispatcher','/?view=atlas&example=1');
  const map=iframe(page);
  await expect(map.locator('.base-icon')).toHaveCount(1);
  await map.getByTitle(base.base_address,{exact:true}).click();
  await expect(map.locator('.leaflet-popup')).toContainText(base.base_address);
  for(const [index,count] of [[0,5],[1,4]]){
    await page.getByLabel('Выбранный рейс').selectOption('demo-'+index);
    const link=page.getByRole('link',{name:/Открыть в Яндекс Картах/});
    const path=new URL(await link.getAttribute('href')).searchParams.get('rtext').split('~');
    expect(path).toHaveLength(count+2);
    expect(path[0]).toBe('55.75,37.6');
    expect(path.at(-1)).toBe(path[0]);
  }
});

test('расчёт по дорогам показывает время, перегоны и повтор после сбоя',async({page})=>{
  let calls=0;
  const road={status:'ready',has_base:true,duration_s:7622,distance_m:46320,
    geometry:{type:'LineString',coordinates:[[37.58,55.70],[37.599,55.589],[37.61,55.592],[37.669,55.622],[37.58,55.70]]},
    legs:[{from_id:'base',to_id:'demo-0-0',duration_s:900,distance_m:4500},
      {from_id:'demo-0-4',to_id:'base',duration_s:600,distance_m:2100}]};
  await page.route('**/api/road-routes/example/*',route=>{
    if(route.request().url().endsWith('demo-1'))return route.fulfill({json:{status:'missing_points',message:'Недостаточно точек с координатами.'}});
    return route.fulfill({json:++calls===1?{status:'unavailable',message:'Сервис временно недоступен.'}:road});
  });
  await signIn(page,'dispatcher','/?view=atlas&example=1');
  const section=page.getByRole('region',{name:'Дорожный маршрут выбранного рейса'});
  await expect(section).toContainText('Сервис временно недоступен');
  await section.getByRole('button',{name:'Повторить расчёт'}).click();
  await expect(section).toContainText('46,3 км');
  await expect(section).toContainText('2 ч 7 мин');
  await expect(section).toContainText('без учёта пробок');
  const map=iframe(page);
  await expect(map.locator('path.road-line[data-trip-id="demo-0"]')).toHaveCount(1);
  const stops=page.getByRole('complementary',{name:'Остановки выбранного рейса'});
  await expect(stops).toContainText('От базы · 4,5 км · 15 мин');
  await expect(stops).toContainText('Возврат на базу · 2,1 км · 10 мин');
  await page.setViewportSize({width:390,height:844});
  await page.getByLabel('Выбранный рейс').selectOption('demo-1');
  await expect(section).toContainText('Недостаточно точек');
  await expect(map.locator('path.road-line[data-trip-id="demo-1"]')).toHaveCount(0);
  await page.getByLabel('Выбранный рейс').selectOption('demo-0');
  await expect(section).toContainText('46,3 км');
  expect(calls).toBe(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('большой парк рассчитывает только выбранный рейс и учитывает изменение координат',async({page})=>{
  let revised=false;
  const calls=[];
  await page.route('**/api/day?*',async route=>{
    const response=await route.fetch(),day=await response.json();
    const trips=Array.from({length:12},(_,i)=>({id:700+i,number:i+1,shift_id:2}));
    const orders=trips.flatMap(trip=>[1,2].map(position=>({id:trip.id*10+position,trip_id:trip.id,position,origin:'office',
      status:'assigned',name:'Учебный клиент',address:'Учебная улица '+position,water:1,
      latitude:revised&&trip.id===711?55.72:55.71,longitude:37.6+position*.01})));
    await route.fulfill({json:{...day,trips,orders}});
  });
  await page.route('**/api/road-routes/trip/*',route=>{
    const id=new URL(route.request().url()).pathname.split('/').at(-1);
    calls.push(id);
    return route.fulfill({json:{status:'unavailable',message:'Проверен рейс '+id+(revised?' · обновлён':'')}});
  });
  await signIn(page,'dispatcher','/?view=atlas');
  const result=page.getByRole('region',{name:'Дорожный маршрут выбранного рейса'});
  await expect(result).toContainText('Проверен рейс 700');
  await page.getByLabel('Выбранный рейс').selectOption('711');
  await expect(result).toContainText('Проверен рейс 711');
  const refresh=page.getByRole('button',{name:'Обновить данные'});
  const refreshed=page.waitForResponse(r=>r.url().includes('/api/day?'));
  await refresh.click();await refreshed;
  revised=true;
  await refresh.click();
  await expect(result).toContainText('Проверен рейс 711 · обновлён');
  expect(calls).toEqual(['700','711','711']);
});

test('рабочие точки с координатами и без них открывают нужную схему и карточку заказа',async({page,request})=>{
  const office=await auth(request,'dispatcher'),driver=await auth(request,'driver1');
  const {today}=await (await request.get('/api/config')).json();
  const date=new Date(Date.parse(today+'T00:00:00Z')+14*86400000).toISOString().slice(0,10);
  const resource=await (await request.get('/api/resources',{headers:office})).json();
  const owner=resource.drivers.find(d=>d.name==='Алексей Морозов');
  async function post(path,data,headers=office){
    const response=await request.post('/api'+path,{headers,data});
    expect(response.ok(),await response.text()).toBeTruthy();
    return response.json();
  }
  const shift=await post('/shifts',{date,driver_id:owner.id,vehicle_id:resource.vehicles[0].id,start_min:480,end_min:1080,has_loader:false});
  await post('/shifts/'+shift.id+'/confirm',{},driver);
  const items=[];
  for(const [address,point] of [['Учебная геоточка',{latitude:55.7,longitude:37.6}],['Остановка без GPS',{}]]){
    items.push(await post('/orders',{name:'Проверка рабочей карты',phone:'+70000000711',address,address_verified:true,
      date,window_start:600,window_end:960,water:2,water_price:13500,category:'retail',payment_method:'cash',...point}));
  }
  expect((await post('/plan',{date})).assigned).toBe(2);
  await signIn(page);
  await page.getByLabel('Дата рабочего дня').fill(date);
  await page.getByRole('button',{name:'Карта рейсов'}).click();
  await totals(page,['1','2','4 бут.','80 кг']);
  const map=iframe(page);
  await expect(map.getByRole('button',{name:'География'})).toHaveAttribute('aria-pressed','true');
  await expect(map.locator('.stop-icon')).toHaveCount(1);
  await expect(map.locator('#caption')).toContainText(/без координат/i);
  const list=page.getByRole('complementary',{name:'Остановки выбранного рейса'});
  await expect(list.getByRole('link',{name:/Яндекс/})).toHaveCount(0);
  await list.getByRole('button',{name:/Остановка без GPS/}).click();
  await expect(map.getByRole('button',{name:'Схема',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(map.locator('.stop-icon')).toHaveCount(2);
  await expect(map.locator('.leaflet-popup')).toContainText('Остановка без GPS');
  await list.getByRole('button',{name:'Заказ № '+items[1].id,exact:true}).click();
  await expect(page.getByRole('dialog')).toContainText('Остановка без GPS');
  await page.keyboard.press('Escape');
  await list.getByRole('button',{name:/Учебная геоточка/}).click();
  await expect(map.locator('.leaflet-popup')).toHaveCount(1);
  await expect(map.locator('.leaflet-popup')).toContainText('Учебная геоточка');
});

test('экспедитор видит пять точек без координат, правку назначенного заказа и продажу на месте',async({page,browser,request})=>{
  const manager=await auth(request,'manager');
  const email='driver-browser-fix@farvater.test';
  async function post(path,data,headers=manager){
    const response=await request.post('/api'+path,{headers,data});
    if(!response.ok())throw Error(await response.text());
    return response.json();
  }
  const {today}=await (await request.get('/api/config')).json();
  const vehicle=await post('/vehicles',{name:'Учебный автомобиль',capacity_kg:1000,extra_kg:0,length_mm:4200,
    body_height_mm:2200,total_height_mm:2500});
  const driver=await post('/accounts',{name:'Учебный экспедитор веб',role:'driver',email,password});
  const {token}=await post('/login',{email,password},{});
  const driverHeaders={Authorization:'Bearer '+token};
  const shift=await post('/shifts',{date:today,driver_id:driver.id,vehicle_id:vehicle.id,start_min:480,end_min:1080});
  await post('/shifts/'+shift.id+'/confirm',{},driverHeaders);
  const orders=[];
  for(let i=1;i<=5;i++){
    const order=await post('/orders',{name:'Проверка экспедитора '+i,phone:'+70000000711',address:'Учебная остановка '+i,
      alt_phone:'+70000000712',address_verified:true,date:today,window_start:480,window_end:1080,water:1,water_price:13500,
      category:'retail',payment_method:'cash'});
    await post('/plan',{date:today,order_id:order.id,shift_id:shift.id});
    orders.push(order);
  }
  async function driverDay(){
    return (await request.get('/api/day?date='+today,{headers:driverHeaders})).json();
  }
  const trip=(await driverDay()).trips[0];

  const mobile=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
    permissions:['geolocation'],geolocation:{latitude:55.74,longitude:37.62,accuracy:11}});
  try{
    const worker=await mobile.newPage();
    await worker.goto('/?view=atlas');
    await worker.getByLabel('Электронная почта').fill(email);
    await worker.getByLabel('Пароль',{exact:true}).fill(password);
    await worker.getByRole('button',{name:'Войти',exact:true}).click();
    const map=iframe(worker);
    await expect(map.getByRole('button',{name:'Схема'})).toHaveAttribute('aria-pressed','true');
    await expect(map.locator('.stop-icon')).toHaveCount(5);
    await worker.getByRole('button',{name:'На весь экран'}).click();
    await expect(map.locator('.stop-icon')).toHaveCount(5);
    await worker.getByRole('dialog',{name:'Карта рейсов'}).getByRole('button',{name:'Закрыть'}).click();
    await worker.getByRole('button',{name:'Проверить загрузку и выехать'}).click();
    const load=worker.getByRole('dialog',{name:'Начать рейс'});
    await load.getByLabel('Фактическое время выезда').fill('08:00');
    await load.getByLabel(/полные бутыли/).fill('9');
    await load.getByRole('button',{name:'Начать рейс'}).click();
    const current=worker.getByRole('region',{name:'Действия по рейсу'});
    await expect(current).toContainText('Следующая точка');
    await worker.getByRole('button',{name:'Список точек',exact:true}).click();
    await expect(worker.locator('iframe[title="Карта с остановками рейсов"]')).toHaveCount(0);
    await expect(worker.getByRole('complementary',{name:'Остановки выбранного рейса'}).locator('li')).toHaveCount(5);
    await worker.getByRole('group',{name:'Вид маршрута'}).getByRole('button',{name:'Карта',exact:true}).click();
    await expect(map.locator('.stop-icon')).toHaveCount(5);

    const positions=[];
    await worker.route('**/api/trips/'+trip.id+'/location',async route=>{
      positions.push(route.request().postDataJSON());
      await route.fulfill({json:{ok:true}});
    });
    const sharing=worker.getByRole('region',{name:'Геопозиция на рейсе'});
    await worker.bringToFront();
    await sharing.getByRole('button',{name:'Передавать геопозицию'}).click();
    await expect(sharing).toContainText('Геопозиция передаётся оператору',{timeout:15000});
    expect(positions[0]).toMatchObject({lat:55.74,lon:37.62,accuracy:11});
    await sharing.getByRole('button',{name:'Остановить передачу'}).click();
    await expect(sharing).toContainText('Передача остановлена');
    expect(positions.at(-1)).toEqual({stop:true});

    await signIn(page);
    await page.getByRole('button',{name:'Маршруты',exact:true}).click();
    await page.getByRole('button',{name:/Учебный экспедитор веб/}).click();
    await page.getByRole('button',{name:'Редактировать заказ №'+orders[0].id}).click();
    const editor=page.getByRole('dialog');
    await editor.getByText('Координаты для карты',{exact:true}).click();
    await editor.getByLabel('Широта').fill('55.72');
    await editor.getByLabel('Долгота').fill('37.59');
    await editor.getByLabel('Комментарий экспедитору').fill('Вход со двора');
    await editor.getByRole('button',{name:'Сохранить изменения'}).click();
    await expect(page.getByRole('status')).toContainText('Экспедитору отправлено уведомление');
    let duplicateSnapshot;
    let replay=false;
    await worker.route('**/api/day?*',async route=>{
      const response=await route.fetch();
      const data=await response.json();
      const update=data.order_updates?.find(item=>item.order_id===orders[0].id);
      if(update)duplicateSnapshot=update;
      if(update||replay){
        const duplicate=update??duplicateSnapshot;
        if(duplicate)data.order_updates=[duplicate,duplicate,duplicate];
      }
      await route.fulfill({response,json:data});
    });
    await worker.getByRole('button',{name:'Обновить данные'}).click();
    const notice=worker.getByRole('region',{name:'Изменения заказов'});
    await expect(notice).toContainText('Оператор изменил заказ №'+orders[0].id);
    await expect(notice.getByRole('button',{name:'Отметить прочитанным'})).toHaveCount(1);
    await expect(worker.locator('.driver-order-popup')).toContainText('Оператор изменил заказ №'+orders[0].id);
    await worker.getByRole('button',{name:'Закрыть уведомление'}).click();
    await worker.getByRole('button',{name:'Обновить данные'}).click();
    await expect(worker.locator('.driver-order-popup')).toHaveCount(0);
    await expect(worker.getByText('Точек без координат: 4. Все остановки доступны в режиме «Схема».')).toBeVisible();
    await expect(map.getByRole('button',{name:'География'})).toHaveAttribute('aria-pressed','true');
    await expect(map.locator('.stop-icon')).toHaveCount(1);
    const list=worker.getByRole('complementary',{name:'Остановки выбранного рейса'});
    await list.getByRole('button',{name:/Учебная остановка 2/}).click();
    await expect(map.getByRole('button',{name:'Схема'})).toHaveAttribute('aria-pressed','true');
    await expect(map.locator('.stop-icon')).toHaveCount(5);
    const search=await list.getByRole('link',{name:'Найти адрес в Яндекс Картах'}).getAttribute('href');
    expect(new URL(search).searchParams.get('text')).toBe('Учебная остановка 2');
    await notice.getByRole('button',{name:'Открыть заказ'}).click();
    const detail=worker.getByRole('dialog',{name:'Заказ №'+orders[0].id,exact:true});
    await expect(detail).toContainText('Вход со двора');
    const directions=await detail.getByRole('link',{name:'Маршрут до точки в Яндекс Картах'}).getAttribute('href');
    expect(new URL(directions).searchParams.get('rtext')).toBe('~55.72,37.59');
    await expect(detail.getByRole('link',{name:'Позвонить клиенту',exact:true})).toHaveAttribute('href','tel:+70000000711');
    await expect(detail.getByRole('link',{name:'Позвонить по дополнительному номеру'})).toHaveAttribute('href','tel:+70000000712');
    await detail.getByRole('button',{name:'Прибыл',exact:true}).click();
    await worker.getByRole('dialog',{name:/Прибыл · заказ/}).getByRole('button',{name:'Прибыл',exact:true}).click();
    await expect(detail).toContainText('Экспедитор отметил прибытие');
    await detail.getByRole('button',{name:'Закрыть'}).click();
    replay=true;
    await notice.getByRole('button',{name:'Отметить прочитанным'}).click();
    await expect(notice).toHaveCount(0);
    replay=false;
    const refreshed=page.waitForResponse(response=>response.url().includes('/api/day?')&&response.ok());
    await page.getByRole('button',{name:'Обновить данные'}).click();
    await refreshed;
    await page.getByRole('button',{name:'Редактировать заказ №'+orders[0].id,exact:true}).click();
    await editor.getByLabel('Комментарий экспедитору').fill('Новый вход с улицы');
    await editor.getByLabel('За бутыль воды, ₽').fill('250');
    await editor.getByRole('button',{name:'Сохранить изменения'}).click();
    await expect(editor).toBeHidden();
    await worker.getByRole('button',{name:'Обновить данные'}).click();
    await expect(worker.locator('.driver-order-popup')).toContainText('Оператор изменил заказ №'+orders[0].id);
    await worker.getByText('Уведомления',{exact:true}).click();
    await worker.getByRole('checkbox',{name:'Показывать всплывающие уведомления'}).uncheck();
    await expect(worker.locator('.driver-order-popup')).toHaveCount(0);
    await expect(notice).toContainText('Оператор изменил заказ №'+orders[0].id);

    await current.getByRole('button',{name:'Продажа на месте',exact:true}).click();
    const sale=worker.getByRole('dialog',{name:'Продажа на месте'});
    await sale.getByLabel('Имя клиента').fill('Покупатель по пути');
    await sale.getByLabel('Телефон').fill('+70000000722');
    await sale.getByLabel('Адрес выдачи').fill('Учебная выдача');
    await expect(sale.getByLabel('Свободная вода')).toContainText('4 бут.');
    await sale.getByLabel('Выдано воды, бут.').fill('2');
    await sale.getByLabel('Принято пустой тары, шт.').fill('1');
    await sale.getByLabel('Получена ли оплата').selectOption('yes');
    await sale.getByRole('button',{name:'Записать продажу'}).click();
    await expect(worker.getByText('Продажа записана. Остатки и оплата учтены в смене.')).toBeVisible();
    await current.getByRole('button',{name:'Открыть следующую точку'}).click();
    await detail.getByRole('button',{name:'Подтвердить доставку',exact:true}).click();
    const delivery=worker.getByRole('dialog',{name:/Подтвердить доставку · заказ/});
    await delivery.getByLabel('Принято пустой тары, шт.').fill('1');
    await expect(delivery.getByLabel(/Оплата/)).toHaveAccessibleName(/250\s*₽/);
    await delivery.getByLabel(/Оплата/).selectOption('yes');
    await delivery.getByRole('button',{name:'Подтвердить доставку',exact:true}).click();
    await expect(detail).toContainText('Доставлен');
    await detail.getByRole('button',{name:'Закрыть'}).click();
    await expect(current).toContainText('Учебная остановка 2');
    await worker.getByRole('button',{name:'Смена',exact:true}).click();
    await expect(worker.getByRole('region',{name:'Продажи на месте'})).toContainText('Покупатель по пути');
    const after=await driverDay();
    expect(after.orders.filter(order=>order.status==='assigned'&&order.trip_id===trip.id)).toHaveLength(4);
    expect(after.trips[0]).toMatchObject({water_left:6,empty_collected:2,planned_water:5});
    expect(after.orders.find(order=>order.origin==='on_site')).toMatchObject({paid:true,status:'delivered',water:2});

    await worker.getByRole('navigation',{name:'Основные разделы'}).getByRole('button',{name:'Карта рейсов'}).click();
    await current.getByRole('button',{name:'Открыть следующую точку'}).click();
    const second=worker.getByRole('dialog',{name:'Заказ №'+orders[1].id,exact:true});
    await second.getByRole('button',{name:'Проблема с доставкой'}).click();
    const failed=worker.getByRole('dialog',{name:/Проблема с доставкой · заказ/});
    await failed.getByLabel('Причина срыва доставки').fill('Клиент попросил приехать позже');
    await failed.getByRole('button',{name:'Проблема с доставкой'}).click();
    await expect(second).toContainText('Клиент попросил приехать позже');
    await second.getByRole('button',{name:'Закрыть'}).click();
    await page.getByRole('navigation',{name:'Разделы'}).getByRole('button',{name:'Заказы',exact:true}).click();
    await page.getByRole('button',{name:'Обновить данные'}).click();
    const failedOrder=page.locator('tbody[aria-label="Обработанные"]').getByRole('button',{name:'Открыть заказ №'+orders[1].id,exact:true});
    await failedOrder.click();
    await expect(page.getByRole('dialog',{name:'Заказ №'+orders[1].id})).toContainText('Клиент попросил приехать позже');
    for(const order of (await driverDay()).orders.filter(o=>o.status==='assigned')){
      await post('/orders/'+order.id+'/deliver',{version:order.version,empty:0,paid:true},
        {...driverHeaders,'Idempotency-Key':crypto.randomUUID()});
    }
    await worker.getByRole('button',{name:'Обновить данные'}).click();
    await current.getByRole('button',{name:'Отметить возврат'}).click();
    const returned=worker.getByRole('dialog',{name:'Отметить возврат'});
    await returned.getByLabel('Фактическое время возврата').fill('12:00');
    await returned.getByRole('button',{name:'Зафиксировать возврат'}).click();
    await expect(returned).toHaveCount(0);
    expect((await driverDay()).trips[0].status).toBe('returned');
  }finally{
    await mobile.close();
  }
});

test('карта пустого дня показывает географию и местоположение после обновления',async({page,context,baseURL,request})=>{
  await context.grantPermissions(['geolocation'],{origin:baseURL});
  await context.setGeolocation({latitude:55.73,longitude:37.61,accuracy:35});
  await signIn(page,'dispatcher','/?view=atlas');
  const {today}=await(await request.get('/api/config')).json();
  const date=new Date(Date.parse(today+'T00:00:00Z')+28*86400000).toISOString().slice(0,10);
  await page.getByLabel('Дата рабочего дня').fill(date);
  await expect(page.getByText('На этот день рейсов пока нет')).toBeVisible();
  const map=iframe(page);
  await expect(map.locator('#canvas')).toBeVisible();
  await expect(map.getByRole('button',{name:'География'})).toHaveAttribute('aria-pressed','true');
  await expect(map.locator('.leaflet-overview-pane path').first()).toBeAttached();
  const locate=page.getByRole('button',{name:'Моё местоположение'});
  await locate.click();
  const status=page.locator('.atlas-location');
  await expect(status).toHaveText(/Местоположение определено в \d{2}:\d{2}:\d{2} · точность 35 м/);
  const pin=map.getByTitle('Моё местоположение · точность 35 м');
  await expect(pin).toBeVisible();
  const reload=page.waitForResponse(response=>response.url().includes('/api/day?date='+date));
  await page.getByRole('button',{name:'Обновить данные'}).click();
  await reload;
  await expect(pin).toBeVisible();
  await context.setGeolocation({latitude:55.71,longitude:37.64,accuracy:8});
  await locate.click();
  await expect(status).toContainText('точность 8 м');
  const newPin=map.getByTitle('Моё местоположение · точность 8 м');
  await expect(newPin).toBeVisible();
  const marker=await newPin.boundingBox(),canvas=await map.locator('#canvas').boundingBox();
  expect(Math.abs(marker.x+marker.width/2-(canvas.x+canvas.width/2))).toBeLessThan(3);
  expect(Math.abs(marker.y+marker.height/2-(canvas.y+canvas.height/2))).toBeLessThan(3);
});

test('отказ в геолокации оставляет карту и возможность повторить запрос',async({page,context,baseURL})=>{
  await context.grantPermissions([],{origin:baseURL});
  await signIn(page,'dispatcher','/?view=atlas&example=1');
  const locate=page.getByRole('button',{name:'Моё местоположение'});
  await locate.click();
  await expect(page.locator('.atlas-location')).toContainText('Доступ к геолокации закрыт');
  await expect(locate).toBeEnabled();
  await expect(iframe(page).locator('.stop-icon')).toHaveCount(9);
});

test('оператор следует за экспедитором по карте даже без координат заказа',async({page})=>{
  await page.route('**/api/day?*',route=>route.fulfill({json:{shifts:[{id:34,driver_name:'Учебный экспедитор'}],
    trips:[{id:57,shift_id:34,number:1,status:'active'}],
    orders:[{id:101,trip_id:57,position:1,origin:'office',status:'assigned',name:'Тест',address:'Учебный адрес',water:2,latitude:null,longitude:null}],
    reports:[],products:[]}}));
  const location={trip_id:57,lat:55.741,lon:37.641,accuracy:8,bearing:79,stale:false,
    driver_name:'Учебный экспедитор',observed_at:new Date().toISOString()};
  await page.route('**/api/trips/locations?*',route=>route.fulfill({json:{locations:[location]}}));
  await signIn(page,'operator','/?view=atlas');
  await expect(page.locator('.atlas-live strong').filter({hasText:'Учебный экспедитор'})).toBeVisible();
  await expect(page.locator('.atlas-live small')).toContainText('В эфире');
  const map=iframe(page);
  await expect(map.locator('.tracking-pin .tracking-arrow')).toHaveAttribute('style','transform: rotate(79deg);');
  await page.getByRole('button',{name:'Следить на карте'}).click();
  await expect(page.getByRole('button',{name:'Остановить слежение'})).toHaveAttribute('aria-pressed','true');
  location.bearing=90;
  location.lat=55.75;
  await expect(map.locator('.tracking-pin .tracking-arrow')).toHaveAttribute('style','transform: rotate(90deg);',{timeout:10000});
  await page.getByRole('button',{name:'Учебный пример'}).click();
  await expect(map.locator('.stop-icon')).toHaveCount(9);
  await expect(map.locator('.tracking-pin')).toHaveCount(0);
});

test('карта офиса обновляет текущий путь отдельно от плана и подсвечивает следующую точку',async({page})=>{
  const orders=[
    {id:101,trip_id:57,position:1,origin:'office',status:'assigned',name:'Клиент',address:'Первая улица, 10',water:2,
      latitude:55.75,longitude:37.64,window_start:840,window_end:1200,eta:920},
    {id:102,trip_id:57,position:2,origin:'office',status:'assigned',name:'Клиент',address:'Вторая улица, 20',water:1,
      latitude:55.76,longitude:37.66,window_start:960,window_end:1320,eta:1030},
  ];
  const location={trip_id:57,lat:55.741,lon:37.631,accuracy:8,bearing:79,stale:false,
    driver_name:'Учебный экспедитор',observed_at:new Date().toISOString()};
  let target=orders[0];
  await page.route('**/api/day?*',route=>route.fulfill({json:{shifts:[{id:34,driver_name:'Учебный экспедитор'}],
    trips:[{id:57,shift_id:34,number:1,status:'active'}],orders,reports:[],products:[]}}));
  await page.route('**/api/trips/locations?*',route=>route.fulfill({json:{locations:[location]}}));
  await page.route('**/api/trips/57/navigation',route=>route.fulfill({json:{status:'ready',
    target:{id:String(target.id),address:target.address},geometry:{type:'LineString',
      coordinates:[[location.lon,location.lat],[target.longitude,location.lat],[target.longitude,target.latitude]]}}}));
  await page.route('**/api/road-routes/trip/57',route=>route.fulfill({json:{status:'ready',has_base:false,
    distance_m:2500,duration_s:480,geometry:{type:'LineString',coordinates:[[37.64,55.75],[37.66,55.76]]},legs:[]}}));
  await signIn(page,'operator','/?view=atlas');
  const map=iframe(page),line=map.locator('.navigation-line');
  await expect(map.locator('.road-line')).toBeVisible();
  await expect(line).toBeVisible();
  await expect(map.locator('.next-stop')).toHaveAttribute('title',/Первая улица/);
  const initial=await line.getAttribute('d');
  target=orders[1];location.lat=55.748;
  await expect(map.locator('.next-stop')).toHaveAttribute('title',/Вторая улица/,{timeout:10000});
  await expect(line).not.toHaveAttribute('d',initial);
  await expect(map.locator('.road-line')).toBeVisible();
  await expect(page.getByText('Окно доставки 14:00–20:00')).toBeVisible();
});

test('на телефоне история клиента повторяется на выбранную дату с исходными позициями',async({page,request})=>{
  await page.setViewportSize({width:390,height:844});
  const {tomorrow}=await(await request.get('/api/config')).json();
  await signIn(page,'operator');
  await page.getByRole('button',{name:'Завтра',exact:true}).click();
  await page.getByRole('button',{name:'Ещё',exact:true}).click();
  await page.getByRole('dialog',{name:'Другие разделы'}).getByRole('button',{name:'Клиенты',exact:true}).click();
  await page.getByLabel('Найти клиента').fill('70000000001');
  const customer=page.getByRole('button',{name:/Офис «Маяк»/});
  await customer.click();
  const history=page.getByRole('region',{name:'Карточка клиента'});
  await expect(history).toContainText('История заказов');
  await expect(history).toContainText(/12 × 350\s?₽/);
  await history.getByRole('button',{name:/Повторить заказ №/}).first().click();
  const modal=page.getByRole('dialog');
  await expect(modal.getByLabel('Дата доставки')).toHaveValue(tomorrow);
  await expect(modal.getByLabel('Адрес доставки')).toHaveValue('Учебная улица, 12');
  await expect(modal.getByLabel('Бутыли 19 л, шт.')).toHaveValue('12');
  await expect(modal.getByLabel('За бутыль воды, ₽')).toHaveValue('350');
  await expect(modal.getByLabel('Адрес проверен для тестового маршрута')).not.toBeChecked();
  await page.keyboard.press('Escape');
  await history.getByRole('button',{name:'К списку клиентов'}).click();
  await expect(customer).toBeFocused();
  await page.getByRole('button',{name:'Карта рейсов'}).click();
  await page.getByRole('button',{name:'Учебный пример'}).click();
  const map=iframe(page);
  await expect(map.locator('.stop-icon')).toHaveCount(9);
  await expect.poll(()=>map.locator('#canvas').evaluate(canvas=>{
    const bounds=canvas.getBoundingClientRect();
    return [...canvas.querySelectorAll('.stop-icon')].every(marker=>{
      const pin=marker.getBoundingClientRect();
      return pin.top>=bounds.top&&pin.bottom<=bounds.bottom&&pin.left>=bounds.left&&pin.right<=bounds.right;
    });
  }),{message:'Все маркеры должны помещаться после первой отрисовки карты'}).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
  await page.getByRole('button',{name:'Скрыть список'}).click();
  await expect(iframe(page).locator('#canvas')).toBeVisible();
});
