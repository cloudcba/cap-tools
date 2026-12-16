export const railSizes=Object.freeze({compact:72,icons:52,full:128,max:216,minContent:700});
export function maxRailWidth(viewport){
  return Math.min(railSizes.max,Math.max(railSizes.icons,Math.floor(viewport)-railSizes.minContent));
}
export function railWidth(value,viewport=Number.MAX_SAFE_INTEGER){
  const width=Number.isFinite(value)?Math.round(value):railSizes.compact;
  return Math.min(maxRailWidth(viewport),Math.max(railSizes.icons,width));
}
export function railLayout(preferred,collapsed,viewport){
  const width=collapsed?railSizes.icons:railWidth(preferred,viewport);
  return {width,mode:width===railSizes.icons?'icons':width>=railSizes.full?'full':'compact'};
}
