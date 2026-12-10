const accessPart = /(?:^|[\s,;])(?:подъезд|под\.|квартира|кв\.|офис|этаж|эт\.|домофон(?:а)?|код(?:\s+(?:подъезда|входа|домофона|ворот))?|телефон|тел\.|моб\.)(?=[\s:№#*\d-]|$)\s*[:№]?\s*/giu;
const phonePart = /(?:^|[\s,;])(?:\+(?:[ ()-]*\d){7,15}|[78](?:[ ()-]*\d){10})(?!\d)/u;
const trimAddress = value => value.trim().replace(/[,;\s]+$/u, '');

export function splitDeliveryAddress(value = '') {
  const markers = [...value.matchAll(accessPart)];
  const phone = phonePart.exec(value);
  const first = Math.min(markers[0]?.index ?? value.length, phone?.index ?? value.length);
  const address = trimAddress(value.slice(0, first));
  const details = {};
  const instructions = [];
  if (phone?.index === first && first < (markers[0]?.index ?? value.length)) {
    instructions.push(trimAddress(value.slice(first, markers[0]?.index)));
  }
  for (const [index, marker] of markers.entries()) {
    const from = marker.index + marker[0].length;
    const end = markers[index + 1]?.index ?? value.length;
    const chunk = value.slice(from,end);
    const embeddedPhone = phonePart.exec(chunk);
    if(embeddedPhone)instructions.push(trimAddress(chunk.slice(embeddedPhone.index)));
    const [part,...tail] = chunk.slice(0,embeddedPhone?.index ?? chunk.length)
      .split(/[,;\n]/u).map(trimAddress).filter(Boolean);
    if (!part) continue;
    const name = marker[0].trim().toLowerCase();
    if (/^(?:подъезд|под\.)/u.test(name)) details.entrance = part.slice(0, 40);
    if (/^(?:квартира|кв\.|офис)/u.test(name)) details.unit = part.slice(0, 40);
    if (/^(?:домофон|код)/u.test(name)) details.intercom = part.slice(0, 80);
    if (/^(?:этаж|эт\.)/u.test(name)) {
      const floor = /^-?\d{1,3}/u.exec(part);
      if (floor && Number(floor[0]) >= -5 && Number(floor[0]) <= 150) details.floor = Number(floor[0]);
      else instructions.push(marker[0].trim()+' '+part);
    }
    if (/^(?:тел|моб)/u.test(name)) instructions.push('Телефон '+part);
    instructions.push(...tail);
  }
  if(instructions.length)details.access_instructions=instructions.join(' · ');
  return {address, details, mixed: first < value.length};
}

export function deliveryAddress(order, {legacy = false} = {}) {
  const {address, details, mixed} = splitDeliveryAddress(order.address);
  if (!address || !mixed) return order;
  const floor = order.floor ?? 1;
  const instructions=[...new Set([order.access_instructions,details.access_instructions].filter(Boolean))].join(' · ');
  return {...order, address, entrance: order.entrance || details.entrance || '',
    unit: order.unit || details.unit || '', intercom: order.intercom || details.intercom || '',
    access_instructions:instructions.slice(0,1000),
    floor: details.floor != null && (legacy ? floor === 1 : order.floor == null) ? details.floor : floor};
}
