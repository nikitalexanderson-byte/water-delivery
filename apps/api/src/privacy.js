const escapeHtml=value=>String(value).replace(/[&<>"']/g,char=>({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;',
})[char]);

export function privacyPages(app,privacy,services) {
  function page(res,title,content,status=200) {
    res.set('Cache-Control','no-store');
    res.set('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    res.status(status).type('html').send(`<!doctype html><html lang="ru"><head>
      <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
      <title>${title} | WaySlate</title>
      <style>
        :root{color-scheme:light dark;font-family:system-ui,sans-serif}
        body{margin:0;line-height:1.55} main{max-width:680px;margin:auto;padding:28px 20px 56px}
        header{display:flex;align-items:center;gap:12px;margin-bottom:32px;font-size:1.2rem;font-weight:650}
        h1{line-height:1.15;font-size:clamp(1.7rem,5vw,2.4rem)}
        h2{font-size:1.2rem;margin-top:1.6em;margin-bottom:.3em}
        a{color:LinkText;text-underline-offset:.2em;overflow-wrap:anywhere}
        nav{display:flex;flex-wrap:wrap;gap:10px 24px;margin-top:32px}
        .action{display:inline-block;background:#2458a6;color:#fff;padding:11px 16px;border-radius:8px;font-weight:650}
      </style></head><body><main>
      <header><img src="/wayslate.svg" width="36" height="36" alt="">WaySlate</header>
      <h1>${title}</h1>${content}
      </main></body></html>`);
  }

  function ready(res,title) {
    if(privacy?.controller&&privacy.email&&privacy.retention)return true;
    page(res,title,'<p>Публичные реквизиты WaySlate пока уточняются.</p><p><a href="/">Вернуться в WaySlate</a></p>',503);
    return false;
  }

  const mailto='mailto:'+encodeURIComponent(privacy?.email??'').replace('%40','@');
  app.get('/privacy',(req,res)=>{
    const title='Политика конфиденциальности';
    if(!ready(res,title))return;
    const integrations=[
      services.tiles&&'Картографическая подложка запрашивается у OpenStreetMap.',
      services.geocoder&&'Адрес для поиска передаётся сервису геокодирования.',
      services.routes&&'Для расчёта дорог используются координаты базы и точек маршрута.',
      services.sheets&&'При включённой выгрузке отчёты смен передаются в таблицу Google, настроенную для команды.',
    ].filter(Boolean).join(' ');
    page(res,title,`
      <p>За обработку данных в WaySlate отвечает ${escapeHtml(privacy.controller)}. Обращения принимаются по адресу
      <a href="${mailto}">${escapeHtml(privacy.email)}</a>.</p>
      <h2>Какие данные обрабатываются</h2>
      <p>Имя, рабочий email и роль нужны для входа в аккаунт и доступа к команде. Данные заказов включают контакты и адрес получателя, инструкции доставки, состав заказа, сведения о выполнении и отметки об оплате.</p>
      <p>Если экспедитор разрешает геолокацию и включает её передачу на рейсе, сервер получает координаты, точность, время и доступное направление движения. Последнюю отметку видят уполномоченные сотрудники команды. Передача останавливается по команде пользователя или после отметки о возврате.</p>
      <h2>Зачем нужны данные и кто получает доступ</h2>
      <p>Данные используются для работы команды, планирования рейсов, выполнения доставки и учёта смены. Доступ к рабочим данным определяется ролью. ${integrations} При открытии внешней навигации выбранный адрес или координаты передаются приложению карт.</p>
      <h2>Хранение и удаление</h2>
      <p>${escapeHtml(privacy.retention)}</p>
      <p>Запросить удаление аккаунта и связанных с ним данных можно на <a href="/account-deletion">странице удаления аккаунта</a>.</p>
      <nav aria-label="Действия"><a href="/">Вернуться в WaySlate</a></nav>`);
  });

  app.get('/account-deletion',(req,res)=>{
    const title='Удаление аккаунта WaySlate';
    if(!ready(res,title))return;
    const subject=encodeURIComponent('Удаление аккаунта WaySlate');
    page(res,title,`
      <p>Запрос можно отправить по почте без входа в WaySlate. Напишите с адреса, который привязан к аккаунту. В письме укажите имя команды и попросите удалить аккаунт и связанные с ним данные.</p>
      <p>Если к прежней почте доступа больше нет, укажите её в письме. Служба поддержки объяснит, как подтвердить принадлежность аккаунта. Пароль для запроса не нужен.</p>
      <p><a class="action" href="${mailto}?subject=${subject}">Написать запрос на удаление</a></p>
      <p>Адрес поддержки <a href="${mailto}">${escapeHtml(privacy.email)}</a>.</p>
      <h2>Какие данные могут храниться дальше</h2>
      <p>${escapeHtml(privacy.retention)}</p>
      <nav aria-label="Действия"><a href="/privacy">Политика конфиденциальности</a><a href="/">Вернуться в WaySlate</a></nav>`);
  });
}
