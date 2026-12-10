import React from 'react';
import {splitDeliveryAddress} from '../../../packages/delivery-address.js';

export function StopNavigation({address,lat,lon,label}) {
  const hasPoint=Number.isFinite(lat)&&Math.abs(lat)<=90&&Number.isFinite(lon)&&Math.abs(lon)<=180;
  const query=splitDeliveryAddress(address??'').address;
  if(!hasPoint&&!query)return null;
  const params=hasPoint?{rtt:'auto',rtext:`~${lat},${lon}`}:{text:query};
  return <a href={'https://yandex.ru/maps/?'+new URLSearchParams(params)} target="_blank" rel="noopener noreferrer">
    {label??(hasPoint?'Маршрут до точки в Яндекс Картах':'Найти адрес в Яндекс Картах')}
  </a>;
}
