import {database} from './db.js';
import {configuration} from './config.js';
import {seed} from './seed.js';
import {createApp} from './app.js';
import {startSheetWorker} from './sheets.js';
import {expireLocations} from './tracking.js';

const config=configuration();
const db=await database();
if(process.env.SEED_DEMO==='true') await seed(db,config,process.env.DEMO_PASSWORD);
if(/^(?:https:\/\/)?81-177-32-162\.sslip\.io\/?$/.test(process.env.WAYSLATE_REVIEW_SITE??'')){
  await db.transaction(tx=>tx.query(`UPDATE accounts office SET role='manager'
    FROM accounts driver JOIN teams t ON t.id=driver.team_id
    WHERE office.team_id=t.id AND t.name='WaySlate · Google Play Review'
      AND office.email='play-review-office-202612@wayslate.test' AND office.role='operator'
      AND driver.email='play-review-driver-202612@wayslate.test' AND driver.role='driver'`));
}
const server=createApp({db,config}).listen(config.port,config.host,()=>console.log('WaySlate · '+config.host+':'+config.port));
const stopExports=startSheetWorker(db,config.sheets);
let locationCleanup;
function cleanLocations(){
  if(locationCleanup)return;
  locationCleanup=db.transaction(expireLocations)
    .catch(()=>console.error('Не удалось очистить устаревшие точки рейсов'))
    .finally(()=>{locationCleanup=undefined;});
}
const locationTimer=setInterval(cleanLocations,60_000).unref();
cleanLocations();
const shutdown=()=>{
  clearInterval(locationTimer);
  server.close(async()=>{
    await Promise.all([stopExports(),locationCleanup]);
    await db.close();
    process.exit(0);
  });
};
process.once('SIGTERM',shutdown);
process.once('SIGINT',shutdown);
