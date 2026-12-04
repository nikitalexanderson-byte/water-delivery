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

test('загрузка по согласованию, продажа, сверка остатка и итоги за день',async({page,browser,request})=>{
  const manager=await auth(request,'manager');
  const operator=await auth(request,'operator');
  async function post(path,data,headers=manager){
    const response=await request.post('/api'+path,{headers,data});
    expect(response.ok(),await response.text()).toBeTruthy();
    return response.json();
  }
  const {today}=await (await request.get('/api/config')).json();
  const email='driver-stock-correction@farvater.test';
  const driver=await post('/accounts',{name:'Экспедитор сверки',role:'driver',email,password});
  const {token}=await post('/login',{email,password},{});
  const driverHeaders={Authorization:'Bearer '+token};
  const vehicle=await post('/vehicles',{name:'ГАЗель для сверки',capacity_kg:3200,extra_kg:0,length_mm:4200,
    body_height_mm:2200,total_height_mm:2500,load_limit_bottles:130});
  const shift=await post('/shifts',{date:today,driver_id:driver.id,vehicle_id:vehicle.id,start_min:480,end_min:1080});
  await post('/shifts/'+shift.id+'/confirm',{},driverHeaders);
  const order=await post('/orders',{name:'Учебный клиент',phone:'+70000000716',address:'Учебный проезд, 18',
    address_verified:true,date:today,window_start:480,window_end:950,water:10,water_price:13500,
    category:'retail',payment_method:'bank',company:'Учебная компания'},operator);
  const extra=await post('/orders',{name:'Точка из очереди',phone:'+70000000726',address:'Учебный проезд, 20',
    address_verified:true,date:today,window_start:480,window_end:1080,water:5,water_price:13500,
    category:'retail',payment_method:'cash'},operator);
  await post('/plan',{date:today,order_id:order.id,shift_id:shift.id});
  await post('/plan',{date:today,order_id:extra.id,shift_id:shift.id});
  const setup=await request.patch('/api/pump-price',{headers:manager,data:{unit_price:60000}});
  expect(setup.ok()).toBeTruthy();
  const desk=await browser.newContext({viewport:{width:393,height:873},hasTouch:true,isMobile:true});
  try{
    const worker=await desk.newPage();
    await worker.goto('/?view=shift');
    await worker.getByLabel('Электронная почта').fill(email);
    await worker.getByLabel('Пароль',{exact:true}).fill(password);
    await worker.getByRole('button',{name:'Войти',exact:true}).click();
    await worker.getByRole('button',{name:'Проверить загрузку и выехать'}).click();
    const load=worker.getByRole('dialog',{name:'Начать рейс'});
    await expect(load.getByText(/Лимит машины 130 бут/)).toBeVisible();
    await expect(load.getByLabel(/фактически загружено/)).toHaveValue('130');
    await load.getByLabel(/фактически загружено/).fill('10');
    await load.getByRole('button',{name:'Запросить согласование'}).click();
    await expect(load).toBeHidden();
    await expect(worker.getByText('Изменение загрузки ждёт согласования оператора.')).toBeVisible();
    await signIn(page,'operator');
    await page.getByRole('navigation').getByText('Маршруты',{exact:true}).click();
    const review=page.getByRole('region',{name:'Согласование загрузки'});
    await expect(review).toContainText('Вернётся в очередь №'+extra.id);
    await review.getByRole('button',{name:'Согласовать загрузку'}).click();
    await expect(review).toBeHidden();
    await worker.getByRole('button',{name:'Обновить данные'}).click();
    await expect(worker.getByText('Оператор согласовал загрузку 10 бут.')).toBeVisible();
    await expect(worker.getByRole('region',{name:'Изменения заказов'})).toContainText('Оператор снял с рейса заказ №'+extra.id);
    await worker.getByRole('button',{name:'Проверить загрузку и выехать'}).click();
    await expect(load.getByLabel(/фактически загружено/)).toHaveValue('10');
    await load.getByLabel('Фактическое время выезда').fill('08:00');
    await load.getByRole('button',{name:'Начать рейс'}).click();
    await expect(load).toBeHidden();
    const sale=worker.getByRole('dialog',{name:'Продажа на месте'});
    await worker.getByRole('button',{name:'Продажа этому клиенту',exact:true}).click();
    await expect(sale).toContainText('Учебный клиент');
    await expect(sale.getByRole('button',{name:'Записать продажу'})).toBeDisabled();
    await expect(sale.getByRole('checkbox',{name:'Уже продано, но продажи ещё нет в WaySlate'})).toBeEnabled();
    await sale.getByRole('button',{name:'Закрыть',exact:true}).click();
    await worker.getByRole('button',{name:'Продажа на месте',exact:true}).click();
    await expect(sale.getByRole('button',{name:'Записать продажу'})).toBeDisabled();
    await sale.getByRole('checkbox',{name:'Уже продано, но продажи ещё нет в WaySlate'}).check();
    await sale.getByLabel('Имя клиента').fill('Учебная продажа');
    await sale.getByLabel('Телефон').fill('+70000042716');
    await sale.getByLabel('Адрес выдачи').fill('Учебный проезд, 19');
    await sale.getByLabel('Выдано воды, бут.').fill('40');
    await sale.getByLabel('Цена за бутыль, ₽').fill('280');
    await sale.getByLabel('Осталось полных бутылей этого бренда в машине, шт.').fill('30');
    await sale.getByLabel('Принято пустой тары, шт.').fill('3');
    await sale.getByRole('checkbox',{name:'Добавить помпу для воды'}).check();
    await expect(sale.getByLabel('Цена за помпу, ₽')).toHaveValue('600');
    await sale.getByLabel('Получена ли оплата').selectOption('yes');
    await sale.getByRole('button',{name:'Записать продажу'}).click();
    await expect(sale).toBeHidden();
    await expect(worker.getByRole('region',{name:'Продажи на месте'})).toContainText('Учебная продажа');
    const driverDay=await (await request.get('/api/day?date='+today,{headers:driverHeaders})).json();
    expect(driverDay.trips[0]).toMatchObject({water_left:30,empty_collected:3});
    expect(driverDay.trips[0].pump_sales[0]).toMatchObject({quantity:1,amount:60000,paid:true});

    const navigation=worker.getByRole('navigation',{name:'Основные разделы'});
    await navigation.getByRole('button',{name:'Карта рейсов',exact:true}).click();
    await worker.getByRole('region',{name:'Действия по рейсу'}).getByRole('button',{name:'Продажа помпы',exact:true}).click();
    const pump=worker.getByRole('dialog',{name:'Продажа помпы'});
    await pump.getByLabel('Адрес продажи').fill('Учебный проезд, 22');
    await expect(pump.getByLabel('Цена за помпу, ₽')).toHaveValue('600');
    await pump.getByLabel('Способ оплаты').selectOption('bank');
    await pump.getByLabel('Название компании').fill('Учебная компания');
    await pump.getByLabel('Получена ли оплата').selectOption('yes');
    await pump.getByRole('button',{name:'Записать продажу'}).click();
    await expect(pump).toBeHidden();
    await navigation.getByRole('button',{name:'Смена',exact:true}).click();
    await expect(worker.getByRole('region',{name:'Продажи помп'})).toContainText('Учебный проезд, 22');
    await page.getByRole('button',{name:'Обновить данные'}).click();
    await page.getByRole('button',{name:/Экспедитор сверки.*ГАЗель для сверки/}).click();
    await page.getByRole('button',{name:'Уточнить остаток на борту'}).click();
    const correction=page.getByRole('dialog',{name:'Уточнить остаток на борту'});
    const fullBottles=correction.getByLabel(/пересчитано полных бутылей/);
    const emptyBottles=correction.getByLabel('Пересчитано пустых бутылей, шт.');
    await expect(fullBottles).toHaveValue('');
    await expect(emptyBottles).toHaveValue('');
    await expect(fullBottles).toHaveAccessibleDescription(/По учёту WaySlate 30 бут/);
    await expect(emptyBottles).toHaveAccessibleDescription(/По учёту WaySlate 3 шт/);
    await correction.getByLabel('Причина уточнения').fill('Экспедитор пересчитал остаток');
    await correction.getByRole('button',{name:'Сохранить остаток'}).click();
    await expect(correction.getByRole('alert')).toContainText('Введите хотя бы один остаток');
    await emptyBottles.fill('70');
    await correction.getByRole('button',{name:'Сохранить остаток'}).click();
    await expect(correction).toBeHidden();
    await page.getByText('Загрузка по брендам',{exact:true}).click();
    await expect(page.getByText(/свободно 20 бут/)).toBeVisible();
    await page.getByRole('button',{name:'Уточнить остаток на борту'}).click();
    await expect(emptyBottles).toHaveAccessibleDescription(/По учёту WaySlate 70 шт/);
    await correction.getByRole('button',{name:'Закрыть',exact:true}).click();

    await worker.getByRole('button',{name:'Подтвердить доставку',exact:true}).click();
    const delivery=worker.getByRole('dialog',{name:/Подтвердить доставку · заказ/});
    const actual=delivery.getByLabel(/Фактически выдано/);
    await expect(actual).toHaveValue('10');
    await actual.fill('7');
    await expect(delivery.getByLabel(/Оплата/)).toHaveAccessibleName(/945/);
    await delivery.getByLabel('Принято пустой тары, шт.').fill('2');
    await delivery.getByLabel(/Оплата/).selectOption('no');
    await delivery.getByRole('button',{name:'Подтвердить доставку',exact:true}).click();
    await expect(delivery).toBeHidden();
    const completed=await (await request.get('/api/day?date='+today,{headers:driverHeaders})).json();
    expect(completed.orders.find(item=>item.id===order.id)).toMatchObject({status:'delivered',water:7,delivery_plan:{water:10}});
    expect(completed.trips[0]).toMatchObject({water_left:23,empty_collected:72,planned_water:10});
    expect(completed.sales_summary).toEqual({deliveries:{count:1,water:7},on_site:{count:1,water:40},
      pumps:{quantity:2,amount:120000},payments:{cash:1180000,bank:60000,unpaid:94500},bank_water:7});
    await navigation.getByRole('button',{name:'Заказы',exact:true}).click();
    const overview=worker.getByRole('region',{name:'Итоги за день'});
    await expect(overview.getByRole('img',{name:'Доставлено 1 из 1'})).toBeVisible();
    await expect(overview.locator('.volume-stat strong')).toHaveText(/47 бут\./);
    await expect(overview).toContainText(/Продано по пути\s*Операций 1\s*40 бут/);
    await expect(overview).toContainText(/Помпы\s*2 шт\./);
    await expect(overview).toContainText(/Наличные получены\s*11\s800/);
    await expect(overview).toContainText(/Выдано по безналу\s*7 бут/);
    await expect(overview).not.toContainText('600');
    const bankRow=worker.getByRole('row').filter({has:worker.getByRole('button',{name:'Открыть заказ №'+order.id,exact:true})});
    await expect(bankRow).toContainText('Безнал');
    await expect(bankRow).not.toContainText('945');

    await page.getByRole('navigation',{name:'Разделы'}).getByRole('button',{name:'Заказы',exact:true}).click();
    const officeOverview=page.getByRole('region',{name:'Итоги за день'});
    const refreshed=page.waitForResponse(response=>response.url().includes('/api/day?')&&response.ok());
    await page.getByRole('button',{name:'Обновить данные'}).click();
    const officeDay=await (await refreshed).json();
    expect(officeDay.orders.find(item=>item.id===order.id)).toMatchObject({status:'delivered',paid:false});
    await expect(officeOverview).toContainText('Сумма продаж');
    await expect(officeOverview).toContainText(/Помпы\s*2 шт\. · 1\s200/);
    const currency=new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB',minimumFractionDigits:0});
    for(const [label,key] of [['Наличные','cash'],['Безнал','bank'],['Ожидается оплата','unpaid']]){
      const line=officeOverview.locator('.overview-breakdown > div').filter({has:page.getByText(label,{exact:true})});
      await expect(line.locator('dd')).toHaveText(currency.format(officeDay.sales_summary.payments[key]/100));
    }
  }finally{await desk.close();}
});

test('запоздавшая отметка о прочтении не закрывает новое уведомление о том же заказе',async({page})=>{
  let version=1;
  const seenOrder={order_id:33,version,kind:'assigned'};
  let releaseRead;
  const holdRead=new Promise(resolve=>{releaseRead=resolve;});
  await page.route('**/api/day?*',async route=>{
    const response=await route.fetch();
    const data=await response.json();
    data.order_updates=[{...seenOrder,version,kind:version===1?'assigned':'edited'}];
    await route.fulfill({response,json:data});
  });
  await page.route('**/api/orders/33/read-update',async route=>{
    await holdRead;
    await route.fulfill({json:{ok:true}});
  });
  try{
    await page.goto('/?view=shift');
    await page.getByLabel('Электронная почта').fill('driver1@farvater.test');
    await page.getByLabel('Пароль',{exact:true}).fill(password);
    await page.getByRole('button',{name:'Войти',exact:true}).click();
    const popup=page.locator('.driver-order-popup');
    const notice=page.getByRole('region',{name:'Изменения заказов'});
    await expect(popup).toContainText('Оператор добавил в рейс заказ №33');
    const acknowledgement=page.waitForRequest(request=>request.url().endsWith('/orders/33/read-update'));
    await notice.getByRole('button',{name:'Отметить прочитанным'}).click();
    expect((await acknowledgement).postDataJSON()).toEqual({version:1});

    version=2;
    await page.getByRole('button',{name:'Обновить данные'}).click();
    await expect(popup).toContainText('Оператор изменил заказ №33');
    releaseRead();
    await expect(notice.getByRole('button',{name:'Отметить прочитанным'})).toBeEnabled();
    await expect(popup).toContainText('Оператор изменил заказ №33');
    await page.getByText('Уведомления',{exact:true}).click();
    await page.getByRole('checkbox',{name:'Показывать всплывающие уведомления'}).uncheck();
    version=3;
    await page.reload();
    await expect(notice).toContainText('Оператор изменил заказ №33');
    await page.getByText('Уведомления',{exact:true}).click();
    await expect(page.getByRole('checkbox',{name:'Показывать всплывающие уведомления'})).not.toBeChecked();
    await expect(popup).toHaveCount(0);
  }finally{releaseRead();}
});
