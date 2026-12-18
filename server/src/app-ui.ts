export const APP_ICONS = ['check', 'back', 'next', 'up', 'down', 'play', 'pause', 'plus', 'close', 'clock', 'drop'] as const;
export const APP_COMPONENTS = ['header', 'list', 'tabs', 'stat_card', 'dialog', 'key_hints'] as const;

export const APP_UI_SOURCE = `function n4Icon(id,x,y,g){
  function l(a,b,c,d){ui.line(x+a,y+b,x+c,y+d,g,2);}
  function r(a,b,w,h){ui.rect(x+a,y+b,w,h,g);}
  if(id==='check'){l(3,8,7,12);l(7,12,13,4);}
  else if(id==='back'||id==='next'){var d=id==='back'?1:-1;l(8-4*d,8,8+3*d,3);l(8-4*d,8,8+3*d,13);}
  else if(id==='up'||id==='down'){var v=id==='up'?1:-1;l(8,8-4*v,3,8+3*v);l(8,8-4*v,13,8+3*v);}
  else if(id==='play'){l(4,3,12,8);l(12,8,4,13);l(4,13,4,3);}
  else if(id==='pause'){r(4,3,3,10);r(10,3,3,10);}
  else if(id==='plus'){l(3,8,13,8);l(8,3,8,13);}
  else if(id==='close'){l(4,4,12,12);l(12,4,4,12);}
  else if(id==='clock'){ui.rbox(x+1,y+1,14,14,7,g,2);l(8,5,8,8);l(8,8,11,9);}
  else if(id==='drop'){l(8,2,3,9);l(3,9,5,13);l(5,13,11,13);l(11,13,13,9);l(13,9,8,2);}
}
function n4Label(x,y,w,text,g,center){
  text=String(text).replace(/\\s+/g,' ');
  if(ui.measure(text,1)>w){
    var suffix='..';
    if(ui.measure(suffix,1)>w)return;
    var a=0,b=text.length;
    while(a<b){var m=Math.ceil((a+b)/2);if(ui.measure(text.slice(0,m)+suffix,1)<=w)a=m;else b=m-1;}
    if(a&&text.charCodeAt(a-1)>=55296&&text.charCodeAt(a-1)<=56319)a--;
    text=text.slice(0,a)+suffix;
  }
  ui.text(x+(center?Math.floor((w-ui.measure(text,1))/2):0),y,text,1,g,w);
}
function n4Header(x,y,w,title,icon){ui.font('serif');if(icon)n4Icon(icon,x,y+4,0);n4Label(x+(icon?24:0),y,w-(icon?24:0),title,0,false);}
function n4List(x,y,w,h,items,top,selected){
  ui.font('sans');
  for(var i=0;i<Math.floor(h/40)&&top+i<items.length;i++){
    var row=y+i*40,active=top+i===selected;
    if(active)ui.rect(x,row,w,36,0);
    n4Label(x+12,row+8,w-24,items[top+i],active?15:0,false);
  }
}
function n4Tabs(x,y,w,items,selected){
  if(!items.length)return;
  ui.font('sans');var cell=Math.floor(w/items.length);
  for(var i=0;i<items.length;i++){var left=x+i*cell;
    n4Label(left+4,y,cell-8,items[i],0,true);
    if(i===selected)ui.rect(left+4,y+24,cell-8,2,0);
  }
}
function n4StatCard(x,y,w,h,value,caption){
  ui.rbox(x,y,w,h,12,0,2);
  ui.font('display_lg');n4Label(x+14,y+8,w-28,value,0,true);
  if(caption){ui.font('sans');n4Label(x+14,y+62,w-28,caption,0,true);}
}
function n4Dialog(x,y,w,h,title,action,icon){
  ui.rrect(x,y,w,h,12,15);ui.rbox(x,y,w,h,12,0,2);
  ui.font('serif');n4Label(x+14,y+14,w-28,title,0,false);
  n4KeyHints(x+14,y+h-34,w-28,icon,action);
}
function n4KeyHints(x,y,w,icon,action){ui.font('sans');if(icon)n4Icon(icon,x,y+2,0);n4Label(x+(icon?24:0),y,w-(icon?24:0),action,0,false);}
`;

export const APP_UI_GUIDE = 'NOTE4 UI SDK（通过 get_ui_kit 取 ES5 源码并粘到源码或虚拟项目 UI 文件一次；不是固件全局函数）：' +
  'n4Icon(id,x,y,g) 为 16×16 图标；n4Header(x,y,w,title,icon) 高≥24；n4List(x,y,w,h,items,top,selected) 每行40；' +
  'n4Tabs(x,y,w,items,selected) 高≥26；n4StatCard(x,y,w,h,value,caption) 高≥60，带说明高≥88；' +
  'n4Dialog(x,y,w,h,title,action,icon) 高≥78；n4KeyHints(x,y,w,icon,action) 高≥20。' +
  '主操作的 pictogram 必须实际绘制：用 n4Icon(icon,x,y,0)，浅底深图标；允许深底浅图标。' +
  '计数器例：key_hints 位于 (16,260,368,24)，pictogram={icon:"plus",x:16,y:262}；画 n4KeyHints(16,260,368,"plus","")，不再写「按确认键加一」。' +
  '返回例：n4Icon("back",16,262,0)，不再写「按确认键返回」。含义不明显才搭一个短动词，不要用图标代替必要信息。';
