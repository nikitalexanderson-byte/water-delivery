// Photon returns GeoJSON Point coordinates in longitude, latitude order.
const resultLimit = 5;
const cacheLimit = 256;
const cacheTtl = 30 * 60_000;

export class PlaceSearchError extends Error {
  constructor(status, message, retryAfter = 0) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function results(data) {
  if (!Array.isArray(data?.features)) {
    throw new PlaceSearchError(503, 'Сервис поиска адресов вернул неполный ответ. Укажите точку вручную.');
  }
  const places = [];
  const seen = new Set();
  for (const feature of data.features) {
    if (feature?.geometry?.type !== 'Point' || !Array.isArray(feature.geometry.coordinates)) continue;
    const [lon, lat] = feature.geometry.coordinates;
    if (!Number.isFinite(lon) || Math.abs(lon) > 180 || !Number.isFinite(lat) || Math.abs(lat) > 90) continue;
    const p = feature.properties ?? {};
    const street = [p.street, p.housenumber].filter(Boolean).join(' ');
    const parts = [p.city || p.district, street, p.name, p.state, p.country]
      .filter(value => typeof value === 'string' && value.trim()).map(value => value.trim());
    const label = [...new Set(parts)].join(', ');
    const key = JSON.stringify([label, lat, lon]);
    if (!label || seen.has(key)) continue;
    seen.add(key);
    places.push({ label, lat, lon });
    if (places.length === resultLimit) break;
  }
  return places;
}

export function createPlaceSearch(settings, { fetchImpl = fetch, now = Date.now } = {}) {
  const cache = new Map();
  const pending = new Map();
  let nextRequest = 0;

  async function lookup(query,bias) {
    const url = new URL(settings.url);
    url.searchParams.set('q', query);
    url.searchParams.set('limit', String(resultLimit));
    if(bias){
      url.searchParams.set('lat',String(bias.lat));
      url.searchParams.set('lon',String(bias.lon));
    }
    const signal = AbortSignal.timeout(settings.timeoutMs);
    try {
      const response = await fetchImpl(url, {
        signal, headers: { Accept: 'application/json', 'User-Agent': 'Farvater/0.1 (operator address search)' },
      });
      if (response.status === 429) {
        const seconds = Number(response.headers.get('retry-after')) || 30;
        const pause = Math.min(3600, Math.max(1, Math.ceil(seconds)));
        nextRequest = Math.max(nextRequest, now() + pause * 1000);
        throw new PlaceSearchError(429, 'Сервис адресов временно ограничил частоту поиска. Повторите позже.', pause);
      }
      if (!response.ok) throw new Error('upstream');
      const data=await response.json();
      return {places:results(data),features:data.features};
    } catch (error) {
      if (error instanceof PlaceSearchError) throw error;
      if (signal.aborted) throw new PlaceSearchError(504, 'Поиск адреса занял слишком много времени. Повторите запрос или поставьте точку вручную.');
      throw new PlaceSearchError(503, 'Сервис поиска адресов временно недоступен. Можно поставить точку вручную.');
    }
  }

  async function search(text,bias) {
    if (!settings.enabled) throw new PlaceSearchError(503, 'Поиск адресов отключён. Укажите точку на карте вручную.');
    const query = text.trim().replace(/\s+/g,' ');
    const key = JSON.stringify([query.toLowerCase(),bias?.lat,bias?.lon]);
    const timestamp = now();
    const hit = cache.get(key);
    if (hit && hit.until > timestamp) return hit.result;
    if (pending.has(key)) return pending.get(key);
    if (timestamp < nextRequest) {
      throw new PlaceSearchError(429, 'Слишком частые запросы адреса. Повторите чуть позже.', Math.ceil((nextRequest - timestamp) / 1000));
    }
    nextRequest = timestamp + settings.minIntervalMs;
    const request = lookup(query,bias).then(result => {
      cache.delete(key);
      if (cache.size >= cacheLimit) cache.delete(cache.keys().next().value);
      cache.set(key, { result, until: now() + cacheTtl });
      return result;
    }).finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
  };
  const suggestions=async text=>(await search(text)).places;
  suggestions.building=async (address,bias)=>{
    const input=addressTokens(address);
    if(!input.some(token=>/^\d/u.test(token)))return null;
    const {features}=await search(address,bias);
    const matches=new Map();
    for(const feature of features){
      const place=feature?.properties;
      const city=place?.city||place?.town||place?.village||place?.locality||place?.district;
      if(!city||!place.street||!place.housenumber)continue;
      const [point]=results({features:[feature]});
      if(!point)continue;
      const words=new Set(input);
      const house=addressTokens(place.housenumber);
      const street=addressTokens(place.street);
      const lastStreetWord=input.lastIndexOf(street.at(-1));
      const buildingInput=input.slice(lastStreetWord+1);
      const streetOnly=input.slice(0,lastStreetWord+1).every(token=>street.includes(token));
      const explicitCity=addressTokens(city).every(token=>words.has(token));
      if(!house.length||house.join(' ')!==buildingInput.join(' ')||!street.every(token=>words.has(token))||
          (!streetOnly&&!explicitCity))continue;
      const key=JSON.stringify([Number(point.lat.toFixed(5)),Number(point.lon.toFixed(5))]);
      matches.set(key,{lat:point.lat,lon:point.lon,...(!explicitCity?{address:`${city}, ${address}`}:{})});
    }
    const candidates=[...matches.values()];
    if(candidates.length<=1)return candidates[0]??null;
    if(!bias||!candidates.every(point=>point.address))return null;
    const nearby=candidates.map(point=>({point,km:distanceKm(point,bias)})).sort((a,b)=>a.km-b.km);
    const [first,second]=nearby;
    return first.km<=50&&second.km-first.km>=30&&second.km>=2*first.km?first.point:null;
  };
  return suggestions;
}

function distanceKm(point,base){
  const radians=Math.PI/180;
  const north=(point.lat-base.lat)*111.2;
  const east=(point.lon-base.lon)*111.2*Math.cos((point.lat+base.lat)/2*radians);
  return Math.hypot(north,east);
}

function addressTokens(value){
  const qualifiers=new Set(['г','город','ул','улица','д','дом','обл','область','корп','корпус','к','стр','строение','с']);
  return (value.toLowerCase().replaceAll('ё','е').replace(/(?<=\d)\s*(?:корп(?:ус)?\.?|стр(?:оение)?\.?|[кс])\s*(?=\d)/gu,' ')
    .match(/[\p{L}\p{N}]+/gu)??[]).filter(token=>!qualifiers.has(token));
}
