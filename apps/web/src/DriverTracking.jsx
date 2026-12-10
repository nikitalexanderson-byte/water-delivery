import React,{useEffect,useRef,useState} from 'react';

export function useDriverTracking(tripId,send) {
  const [enabled,setEnabled]=useState(null);
  const [stopping,setStopping]=useState(false);
  const [status,setStatus]=useState('');
  const [error,setError]=useState('');
  const [fix,setFix]=useState(null);
  const requested=useRef(null);
  const pending=useRef(null);
  const active=tripId!=null&&enabled===tripId;

  useEffect(()=>{
    if(!active)return;
    let closed=false;
    let locating=false;
    const current=()=>!closed&&requested.current===tripId;
    function sample(){
      if(!current()||document.hidden||locating||pending.current)return;
      locating=true;
      navigator.geolocation.getCurrentPosition(async ({coords,timestamp})=>{
        locating=false;
        if(!current()||document.hidden)return;
        const age=Math.max(0,Math.round(Date.now()-timestamp));
        if(!Number.isFinite(age)||age>45000){setStatus('Ждём свежие координаты устройства…');return;}
        const {latitude:lat,longitude:lon,accuracy,heading}=coords;
        setFix({coords,timestamp});
        const call=send('/trips/'+tripId+'/location',{lat,lon,accuracy,
          bearing:Number.isFinite(heading)&&heading>=0&&heading<360?heading:null,
          age_ms:age});
        pending.current=call;
        try{
          await call;
          if(current()){setError('');setStatus('Геопозиция передаётся оператору.');}
        }catch(error){
          if(current())setError(error.message);
        }finally{
          if(pending.current===call)pending.current=null;
        }
      },failure=>{
        locating=false;
        if(!current())return;
        if(failure.code===1){
          requested.current=null;setEnabled(null);setStatus('');
          setError('Разрешите доступ к местоположению в настройках браузера.');
        }else setError('Не удалось определить местоположение. WaySlate попробует снова.');
      },{enableHighAccuracy:true,maximumAge:5000,timeout:10000});
    }
    sample();
    const timer=setInterval(sample,8000);
    document.addEventListener('visibilitychange',sample);
    return ()=>{closed=true;clearInterval(timer);document.removeEventListener('visibilitychange',sample);};
  },[active,tripId,send]);

  useEffect(()=>{
    if(enabled!=null&&enabled!==tripId){
      requested.current=null;setEnabled(null);setStatus('');setError('');
    }
  },[enabled,tripId]);

  function start(){
    if(!window.isSecureContext||!navigator.geolocation){
      setError('Откройте WaySlate по HTTPS в браузере с поддержкой геолокации.');return;
    }
    requested.current=tripId;
    setEnabled(tripId);setError('');setStatus('Определяем местоположение…');
  }
  async function stop(){
    if(stopping||tripId==null)return;
    requested.current=null;
    setEnabled(null);setStopping(true);setStatus('');setError('');
    try{
      await pending.current?.catch(()=>{});
      await send('/trips/'+tripId+'/location',{stop:true});
      setStatus('Передача остановлена.');
    }catch(error){setError(error.message);}
    finally{setStopping(false);}
  }
  return {active,stopping,status,error,start,stop,fix:active?fix:null};
}

export function DriverTrackingPanel({tracking}) {
  return <section className="atlas-live atlas-next" aria-label="Геопозиция на рейсе">
    <strong>Геопозиция на рейсе</strong>
    <p>Оператор видит ваше местоположение, пока открыта вкладка WaySlate.</p>
    {tracking.error?<p role="alert" className="error">{tracking.error}</p>:<p role="status">{tracking.status}</p>}
    <div className="actions">
      {tracking.active||tracking.stopping?<button disabled={tracking.stopping} onClick={tracking.stop}>Остановить передачу</button>:
        <button onClick={tracking.start}>Передавать геопозицию</button>}
    </div>
  </section>;
}
