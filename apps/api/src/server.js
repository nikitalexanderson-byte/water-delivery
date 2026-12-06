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
  const {provisionPlayReview}=await import('./play-review.js');
  const {credentials}=await import('./play-review-config.js');
  await provisionPlayReview(db,config,credentials);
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
