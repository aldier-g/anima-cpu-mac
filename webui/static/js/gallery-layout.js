// One shared row planner for individual and grouped display. The target
// depends only on wall width and the size slider, never on group counts.
export function galleryLayout(list, wide, aim, dated, dayKey, isGrouped, options={}) {
  const gap=6, head=42, dayGap=10;
  wide=Math.max(1,wide);
  const columns=Math.max(1, Math.round((wide+gap)/(aim+gap)));
  const target=Math.min(aim*1.15,(wide-(columns-1)*gap)/columns);
  const ratio=p=>Math.max(.4,Math.min(3,p.w/p.h||1));
  let y=0, i=0;
  const rows=[];
  const placeRow=(a,b,ah,cuts=new Set())=>{
    const grouped=[];
    for(let k=a;k<b;k++)grouped.push(!!isGrouped(list[k]));
    const top=grouped.some(Boolean)?6:0;
    const cards=[];let x=0,rowHeight=0;
    for(let k=a;k<b;k++){
      if(cuts.has(k))x+=26-gap;
      const stack=grouped[k-a],aw=Math.min(wide,ratio(list[k])*ah);
      const right=stack?Math.max(0,Math.min(4,wide-x-aw)):0;
      const rail=stack?(aw<44||ah<44?12:Math.min(26,Math.max(18,aw*.1))):0;
      const inset=stack?6:0,dy=top-inset;
      const label=!stack&&!!options.label?.(list[k]);
      const caption=label?(aw<44?15:20):0;
      const h=ah+inset+rail+caption+(stack||label?1:0),w=aw+right;
      cards.push({x,w,h,aw,ah,right,top:inset,rail,dy,caption});
      rowHeight=Math.max(rowHeight,dy+h);x+=aw+gap;
    }
    rows.push({y,h:rowHeight,a,b,cards});
    y+=rowHeight+gap;
  };
  const part=p=>options.section?.(p)||{key:dated?'day:'+dayKey(p.created):'all',day:dayKey(p.created),kind:dated?'day':'plain'};
  const dayFrom=a=>{
    const section=part(list[a]);let b=a,sum=0;
    while(b<list.length&&part(list[b]).key===section.key){sum+=ratio(list[b]);b++;}
    return {...section,a,b,w:sum*target+(b-a-1)*gap};
  };
  while(i<list.length){
    let end=list.length;
    if(dated||options.section){
      const first=dayFrom(i);end=first.b;
      const days=[{...first,x:0}];let used=first.w;
      // Small adjacent date sections can share a row as before, but only
      // when they fit at the same target height (no special scaling).
      while(first.kind==='day'&&used+26<wide&&end<list.length){
        const next=dayFrom(end);
        if(next.kind!=='day'||used+26+next.w>wide)break;
        days.push({...next,x:used+26});used+=26+next.w;end=next.b;
      }
      if(days.length>1){
        rows.push({y,h:head,head:days,a:i,b:end});y+=head;
        placeRow(i,end,target,new Set(days.slice(1).map(d=>d.a)));
        i=end;y+=dayGap;continue;
      }
      if(first.kind!=='plain'){rows.push({y,h:head,head:[{...first,w:wide,x:0}],a:i,b:end});y+=head;}
    }
    while(i<end){
      const a=i;let sum=ratio(list[i++]);
      // Compare the first just-too-full candidate with the preceding one.
      // Do not stretch rows; pack the near-fit next candidate only within
      // the same bounded height. Group count never affects this decision.
      const full=(n,s)=>(wide-(n-1)*gap)/s;
      while(i<end){
        const next=ratio(list[i]), old=full(i-a,sum), candidate=full(i-a+1,sum+next);
        if(candidate<target){
          if(candidate>=target*.88 && Math.abs(candidate-target)<=Math.abs(old-target)) {sum+=next;i++;}
          break;
        }
        sum+=next;i++;
      }
      const ah=Math.max(1,Math.min(full(i-a,sum),target));
      placeRow(a,i,ah);
    }
    if(dated||options.section)y+=dayGap;
  }
  return {rows,height:y+90,target};
}
