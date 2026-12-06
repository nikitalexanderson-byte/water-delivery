import assert from 'node:assert/strict';
import {once} from 'node:events';
import {test} from 'node:test';
import {createApp} from '../src/app.js';
import {configuration} from '../src/config.js';

test('Политика и запрос на удаление открываются без входа с настроенным адресом поддержки',async()=>{
  const defaults=configuration();
  const config={...defaults,mapTilesEnabled:false,geocoder:{...defaults.geocoder,enabled:true,url:'https://geo.example.test/api/'},
    roadRouter:{...defaults.roadRouter,enabled:false},sheets:{enabled:false},yandexMatrix:{},
    privacy:{controller:'Учебный оператор <WaySlate>',email:'support+way@example.test',
    retention:'Порядок хранения согласован для учебных данных.'}};
  const server=createApp({db:{},config}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  try{
    const policy=await fetch(origin+'/privacy');
    assert.equal(policy.status,200);
    const html=await policy.text();
    assert.match(html,/Учебный оператор &lt;WaySlate&gt;/);
    assert.match(html,/href="\/account-deletion"/);
    assert.match(html,/Photon \(geo\.example\.test\)/);
    assert.doesNotMatch(html,/OpenStreetMap|OSRM|Google Таблицы/);
    const deletion=await fetch(origin+'/account-deletion');
    assert.equal(deletion.status,200);
    assert.match(await deletion.text(),/href="mailto:support%2Bway@example.test\?subject=/);
    assert.equal((await (await fetch(origin+'/api/config')).json()).privacy_available,true);
  }finally{
    await new Promise(resolve=>server.close(resolve));
  }
});
