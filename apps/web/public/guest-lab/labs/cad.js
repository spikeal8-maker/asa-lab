window.asaModules["cad"]=function(){
document.getElementById("demo-cad").innerHTML="\n<div class=\"cadx\">\n<div class=\"cadx-bar\">\n<strong class=\"cadx-brand\">ASA CAD</strong>\n<button class=\"cadx-dim\" title=\"Показать размеры\" aria-label=\"Показать размеры\" aria-pressed=\"true\"><svg viewBox=\"0 0 24 24\"><path d=\"m3 16 13-13 5 5-13 13zM7 12l2 2m1-5 3 3m0-6 2 2\"/></svg></button>\n<button class=\"cadx-reset\" title=\"Вернуть исходную деталь\" aria-label=\"Вернуть исходную деталь\"><svg viewBox=\"0 0 24 24\"><path d=\"M4 10a8 8 0 1 1 1 7M4 4v6h6\"/></svg></button>\n<button class=\"cadx-download\" title=\"Скачать 3D-модель в формате STL\" aria-label=\"Скачать модель STL\"><svg viewBox=\"0 0 24 24\"><path d=\"M4 13v6a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-6M8 4h8v10H8zM11 7h2m-2 3h2\"/></svg><span><span class=\"cadx-dl-word\">Скачать </span>STL</span></button>\n</div>\n<div class=\"cadx-menu\" aria-label=\"Выбор детали\" role=\"group\">\n<button aria-pressed=\"true\">Колесо TT</button><button aria-pressed=\"false\">Корпус</button><button aria-pressed=\"false\">Кронштейн</button><button aria-pressed=\"false\">Шестерня</button>\n</div>\n<div class=\"cadx-work\">\n<div class=\"cadx-plane\">\n<canvas tabindex=\"0\" aria-label=\"Колесо TT. Вращай мышью, пальцем или клавишами со стрелками.\"></canvas>\n<div class=\"cadx-tools\">\n<button class=\"cadx-run\" aria-pressed=\"false\" aria-label=\"Вращать деталь\" title=\"Вращать деталь\"><svg viewBox=\"0 0 24 24\"><path d=\"M8 4h8l4 7-4 7H8l-4-7z\"/><circle cx=\"12\" cy=\"11\" r=\"3\"/><path d=\"M3 18q9 6 18 0\"/></svg></button>\n<button class=\"cadx-plus\" title=\"Приблизить\" aria-label=\"Приблизить\"><svg viewBox=\"0 0 24 24\"><path d=\"M5 12h14M12 5v14\"/></svg></button>\n<button class=\"cadx-minus\" title=\"Отдалить\" aria-label=\"Отдалить\"><svg viewBox=\"0 0 24 24\"><path d=\"M5 12h14\"/></svg></button>\n</div>\n<button class=\"cadx-cube\" title=\"Переключить вид сверху, спереди или в изометрии\" aria-label=\"Переключить проекцию\"><svg viewBox=\"0 0 40 40\"><path fill=\"#afd8f7\" d=\"m20 3 16 8v18l-16 8-16-8V11z\"/><path fill=\"#edf8ff\" d=\"m20 3 16 8-16 9-16-9z\"/><path fill=\"#6aabe9\" d=\"m20 20 16-9v18l-16 8z\"/></svg></button>\n<span class=\"cadx-msg\">Потяни для поворота</span>\n</div>\n<div class=\"cadx-params\" data-wheel=\"true\">\n<strong>Параметры</strong>\n<label>Диаметр<output>65 мм</output><input type=\"range\" min=\"45\" max=\"90\" value=\"65\" aria-label=\"Диаметр колеса\"></label>\n<div class=\"cadx-extra\" id=\"cad-extra\"><label>Ширина<output>26 мм</output><input type=\"range\" min=\"14\" max=\"32\" value=\"26\" aria-label=\"Ширина колеса\"></label>\n<label>Ось<output>5,5 мм</output><input type=\"range\" min=\"5\" max=\"7\" step=\"0.1\" value=\"5.5\" aria-label=\"Диаметр оси\"></label>\n<div><span class=\"cadx-paintlabel\">Цвет</span><div class=\"cadx-paints\">\n<button aria-label=\"Синий\" aria-pressed=\"true\" style=\"--paint:#147ddf\"></button>\n<button aria-label=\"Оранжевый\" aria-pressed=\"false\" style=\"--paint:#ff7921\"></button>\n<button aria-label=\"Фиолетовый\" aria-pressed=\"false\" style=\"--paint:#8249ec\"></button>\n<button aria-label=\"Стальной\" aria-pressed=\"false\" style=\"--paint:#8595ad\"></button>\n</div></div></div>\n<div class=\"cadx-measure\"><span>За оборот</span><b>20,4 см</b></div>\n<button class=\"cadx-more\" aria-expanded=\"false\" aria-controls=\"cad-extra\">Настроить</button>\n<button class=\"cadx-route\" title=\"Применить диаметр колеса к роботу TT и открыть полигон\"><span>Испытать Ø 65 мм</span></button>\n</div>\n</div>\n</div>\n";
 const style=document.createElement('style');style.textContent="\n.cadx{container:cadx/inline-size;width:100%;height:100%;background:#fff;color:#0B3558;overflow:hidden;font:400 14px/1.36 Inter,Arial,sans-serif;display:flex;flex-direction:column;--cxblue:#0877B3;--cxline:#D8E0EA;text-align:left;letter-spacing:normal}\n.cadx *{box-sizing:border-box}\n.cadx button{display:inline-flex;justify-content:center;align-items:center;gap:7px;min-height:36px;min-width:36px;border:1px solid var(--cxline);border-radius:7px;color:#0B3558;background:#fff;padding:6px;font:inherit;cursor:pointer}\n.cadx button:hover,.cadx button[aria-pressed=true]{background:#e7f5ff;border-color:#0AA4C8;color:#065fa7}\n.cadx :focus-visible{outline:3px solid #3687e1;outline-offset:2px}\n.cadx svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linejoin:round;stroke-linecap:round}\n.cadx-bar{display:flex;gap:8px;align-items:center;padding:9px 13px;border-bottom:1px solid var(--cxline)}\n.cadx-brand{color:#0877B3;letter-spacing:-.04em;font-size:18px;font-weight:700;white-space:nowrap;margin-right:6px}\n.cadx-name{padding-left:14px;border-left:1px solid var(--cxline);font-size:16px;line-height:28px;letter-spacing:-.025em}\n.cadx-bar button:first-of-type{margin-left:auto}\n.cadx .cadx-download{background:#0877B3;color:white;border-color:#0877B3;font-weight:700;padding-inline:13px;white-space:nowrap}\n.cadx .cadx-download:hover{background:#065fa7;color:#fff}\n.cadx-work{display:grid;grid-template:100% / minmax(0,1fr) 210px;flex:1;min-height:0}\n.cadx-plane{position:relative;overflow:hidden;min-height:0;min-width:0;background:linear-gradient(#EDF7FC,#fff 52%)}\n.cadx-plane canvas{position:absolute;inset:0;width:100%;height:100%;cursor:grab;touch-action:pan-y pinch-zoom}\n.cadx-plane canvas:active{cursor:grabbing}\n.cadx-plane canvas:focus-visible{outline-offset:-3px}\n.cadx-tools{position:absolute;display:flex;gap:7px;flex-direction:column;left:12px;top:14px}\n.cadx-tools button,.cadx button.cadx-cube{border-radius:50%;box-shadow:0 2px 4px #1c48661a}\n.cadx button.cadx-cube{position:absolute;right:12px;top:10px;width:52px;height:52px}\n.cadx-cube svg{width:35px;height:35px;stroke-width:1.25;stroke:#2165a7}\n.cadx-msg{position:absolute;bottom:14px;left:50%;transform:translateX(-50%);white-space:nowrap;background:#ffffffed;color:#345574;border:1px solid var(--cxline);padding:6px 11px;border-radius:7px;pointer-events:none}\n.cadx-params{border-left:1px solid var(--cxline);background:#f9fbfd;padding:12px 14px;display:flex;flex-direction:column;justify-content:space-evenly;gap:6px;min-width:0}\n.cadx-params strong{font-size:16px}\n.cadx-params label{display:grid;grid-template-columns:1fr auto;gap:2px 4px;align-items:center;font-size:14px}\n.cadx-params output{font-weight:700;color:#075ca9;white-space:nowrap;font-variant-numeric:tabular-nums}\n.cadx-params input[type=range]{min-width:0;width:100%;accent-color:#0877B3;grid-column:1/-1;cursor:pointer;margin:0;height:24px}\n.cadx-paints{display:flex;align-items:center;justify-content:space-between;margin:9px -4px 0}\n.cadx-paints button{padding:4px;background:none;border-radius:50%;border-color:transparent}\n.cadx-paints button:before{content:'';width:26px;height:26px;border-radius:50%;box-shadow:inset 0 0 0 1px #132c491c;background:var(--paint)}\n.cadx-paints button[aria-pressed=true]{border-color:#0877B3}\n\n#demo-cad{min-height:446px}\n.cadx{min-height:446px}\n.dock.maxed .cadx-plane canvas{touch-action:none}\n.cadx button[hidden],.cadx .cadx-measure[hidden],.cadx button.cadx-more{display:none}\n.cadx .cadx-download svg{stroke-width:1.9}\n.cadx-tools button,.cadx button.cadx-cube{background:#fffffff7;box-shadow:0 2px 6px #0b355811}\n.cadx-menu{display:flex;align-items:center;gap:4px;padding:5px 12px;border-bottom:1px solid var(--cxline)}\n.cadx-menu button{font-weight:600;min-height:36px;border-color:transparent;padding-inline:13px;color:#44617b}\n.cadx-menu button[aria-pressed=true]{border-color:#badbee;color:#066ba2;background:#edf7fc}\n.cadx-extra{display:contents}\n.cadx-params strong{letter-spacing:-.02em}\n.cadx-params .cadx-route{color:#fff;background:#0877B3;border-color:#0877B3;font-weight:700;border-radius:10px;min-height:44px;line-height:1.1;white-space:nowrap}\n.cadx-params .cadx-route:hover{background:#065fa7;color:white}\n.cadx-params input[type=range]{max-width:100%;height:28px}\n.cadx-paints{margin-top:3px}\n.cadx-paints button{padding:3px}\n.cadx-measure{display:flex;align-items:center;justify-content:space-between;gap:3px;color:#335475;font-size:14px;border-top:1px solid var(--cxline);padding-top:9px}\n.cadx-measure b{color:#06699d;font-variant-numeric:tabular-nums;white-space:nowrap}\n.cadx-params output{color:#06699d}\n.cadx [type=range]:focus-visible{outline-offset:1px}\n@container cadx (max-width:664px){\n .cadx-msg{display:none}\n}\n@container cadx (max-width:564px){\n .cadx-work{grid-template:minmax(0,1fr) auto / minmax(0,1fr)}\n .cadx{min-height:355px}\n .cadx button,.cadx-tools button{min-height:44px;min-width:44px}\n .cadx-tools{top:6px;left:6px;gap:3px}\n .cadx button.cadx-cube{right:7px;top:6px;width:44px;height:44px}\n .cadx-bar{gap:5px;padding:4px 8px}\n .cadx-brand{font-size:16px;margin-right:0}\n .cadx .cadx-download{padding-inline:10px}\n .cadx-menu{padding:2px 4px;gap:1px;justify-content:space-evenly}\n .cadx-menu button{font-size:clamp(11px,3.57cqw,14px);letter-spacing:-.03em;padding:4px clamp(3px,1.25cqw,12px);white-space:nowrap;line-height:1.1}\n .cadx-params{border:0;border-top:1px solid var(--cxline);display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:4px 12px;padding:6px 10px 8px}\n .cadx-params strong,.cadx-paintlabel{display:none}\n .cadx-params label{font-size:clamp(12px,3.68cqw,14px);letter-spacing:-.025em;gap:0 2px}\n .cadx-params input[type=range]{height:30px}\n .cadx button.cadx-more{display:flex;color:#086897;border-radius:10px;font-weight:600;min-height:44px;align-self:end}\n .cadx .cadx-more[hidden]{display:none}\n .cadx-params[data-wheel=true]{grid-template-columns:minmax(0,1fr) minmax(135px,1.38fr);position:relative;gap:4px 8px}\n .cadx-params[data-wheel=true]>label{grid-column:1/-1;grid-template-columns:auto auto minmax(0,1fr);gap:0 8px;font-size:14px}\n .cadx-params[data-wheel=true]>label output{grid-column:2;min-width:47px}\n .cadx-params[data-wheel=true]>label input{grid-column:1/-1;height:32px}\n .cadx-params[data-wheel=true] .cadx-extra{display:none}\n .cadx-params[data-wheel=true][data-more=true] .cadx-extra{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 12px;grid-column:1/-1;border-top:1px solid var(--cxline);padding-top:6px}\n .cadx-measure{position:absolute;top:6px;right:10px;gap:5px;padding:0;border:none;font-size:14px}\n .cadx-paints{margin:0 auto;max-width:200px;justify-content:space-evenly;gap:2px}\n .cadx-paints button{width:44px;height:44px;padding:0}\n .cadx-paints button:before{width:23px;height:23px}\n .cadx-extra>div{grid-column:1/-1}\n .cadx-params[data-wheel=false]>label{grid-column:1/-1}\n}\n@container cadx (max-width:455px){\n .cadx .cadx-dl-word{display:none}\n}\n@container cadx (max-width:345px){\n .cadx-params{padding-inline:7px;gap:3px 8px}\n .cadx-bar{gap:4px}\n .cadx .cadx-download{padding-inline:8px}\n .cadx-brand{font-size:15px}\n .cadx-menu button{font-size:clamp(11px,3.55cqw,12px);padding-inline:3px}\n .cadx-measure,.cadx-params[data-wheel=true]>label,.cadx button.cadx-more,.cadx .cadx-route{font-size:13px}\n}\n@media(max-width:580px){\n #top.editing .dock:not(.maxed) #demo-cad{height:clamp(383px,calc(100svh - 176px),504px);min-height:383px}\n #top.editing .dock:not(.maxed) #demo-cad:has(.cadx-params[data-more=\"true\"]),#top.editing .dock:not(.maxed) #demo-cad:has(.cadx-params[data-wheel=\"false\"]){min-height:498px}\n}\n";document.head.append(style);

(()=>{
const root=document.getElementById('demo-cad'),q=s=>root.querySelector(s),all=s=>[...root.querySelectorAll(s)],cv=q('.cadx-plane canvas'),ctx=cv.getContext('2d'),buf=document.createElement('canvas'),bc=buf.getContext('2d'),sliders=all('.cadx-params input'),labels=all('.cadx-params output'),paint=all('.cadx-paints button'),turn=q('.cadx-run'),dim=q('.cadx-dim');
const {sin,cos,min,max,hypot,PI}=Math,clamp=(v,a,b)=>min(b,max(a,v)),palette=[[17,117,233],[244,107,18],[126,73,235],[128,147,172]];
let yaw=.48,pitch=.79,zoom=1,show=true,running=false,frame=0,last=0,drag=null,chosen=0,basis=0,n,h,bore,radius,faces=[],points=[],projected=[],W,H,S,X,Y,px,layer,depth,cx,sx,cp,sp;
function normal(a,b,c){
 const i=b[0]-a[0],j=b[1]-a[1],k=b[2]-a[2],u=c[0]-a[0],v=c[1]-a[1],w=c[2]-a[2],x=j*w-k*v,y=k*u-i*w,z=i*v-j*u,r=hypot(x,y,z);
 return [x/r,y/r,z/r]
}
// Each control is [name, min, max, default, step, unit]. Distances in millimetres.
const menu=all('.cadx-menu button'),route=q('.cadx-route'),parts=[
 {id:'TT',params:[['Диаметр',45,90,65],['Ширина',14,32,26],['Ось',5,7,5.5,.1]]},
 {id:'case',params:[['Длина',55,110,84],['Ширина',35,74,58],['Отверстие',4,18,12]]},
 {id:'bracket',params:[['Длина',32,70,42],['Толщина',2,7,4],['Отверстие',3,14,8]]},
 {id:'gear',params:[['Зубья',10,32,18,1,''],['Толщина',6,20,10],['Отверстие',4,18,12]]}
];
let part=0,memo=parts.map(p=>p.params.map(r=>r[3])),inks=[0,0,3,0],value;
const extra=q('.cadx-more'),params=q('.cadx-params'),measure=q('.cadx-measure');
let mounted=true,inView=true,dirty=false,moving=false,settle=0;
const inkRGB=[0,0,0],blackRGB=[30,38,47];
function setExtra(value){
  extra.setAttribute('aria-expanded',String(value));extra.textContent=value?'Свернуть':'Настроить';
  params.dataset.more=String(value)
}
extra.onclick=()=>setExtra(params.dataset.more!=='true');
const makeFace=(a,b,c,j=30)=>faces.push([a,b,c,normal(points[a],points[b],points[c]),j]);
function quad(a,b,c,d,j=30){
 const k=points.push(a,b,c,d)-4;
 makeFace(k,k+1,k+2,j);
 makeFace(k,k+2,k+3,j)
}
function wheel(){
 const [diameter,width,axle]=value;
 radius=diameter/2;h=width;bore=axle;
 const R=radius,T=width/2,B=axle/2,E=R*.73,N=192;
 let stride;
 for(let i=0;i<N;i++){
   const a=2*PI*i/N,s=sin(a),c=cos(a),b=min(B,B*.69/(Math.abs(s)||1));
   const spoke=T*(.34+.27*clamp((cos(8*a)-.38)*2.9,0,1));
   const tread=(offset)=>R-(.4+.6*R/33)*[0,0,.14,1,1,1,.14,0][(i+offset+8)%8];
   const side=[[b,T-.6],[b+.6,T],[B+2.8,T],[B+3.35,T-.55],[B+3.35,T*.69],[B+4.15,spoke],
     [E-2,spoke],[E-1.35,T*.73],[E-1.35,T-.65],[E-.7,T],[E+.1,T],[E+.6,T-.5],[E+1,T-.5],
     [E+1.75,T-.12],[R-2.65,T-.12],[tread(1)-.42,T-.95],[tread(1),T-1.6],[tread(0),T*.44],
     [R-1.6,T*.405],[R-1.6,T*.315],[tread(1),T*.28],[tread(0),T*.05]];
   const strip=side.concat(side.slice().reverse().map(([d,z])=>[d,-z]));stride=strip.length;
   for(const [d,z] of strip)points.push([d*c,d*s,z]);
 }
 for(let i=0;i<points.length;i+=stride){
   const k=(i+stride)%points.length;
   for(let j=0;j<stride;j++){
     const v=(j+1)%stride,pos=min(j,stride-2-j),mat=pos<0?32:pos>=12?40:pos===5?31:[0,2,8,10].includes(pos)?33:30;
     makeFace(i+j,i+v,k+v,mat);makeFace(i+j,k+v,k+j,mat)
   }
 }
}
// A pierced rectangular panel. The paired openings have matching vertices.
// The outer surface boundary runs counterclockwise in the local U,V frame.
const M=14;
function plate(front,back,r,closed=[]){
 const ring=[[],[]],cut=[[],[]];
 for(let i=0;i<4*M;i++){
   const f=i/M,t=(1-Math.tan(PI/4-PI/2*(f%1)))/2;
   const [u,v]=[[t,0],[1,t],[1-t,1],[0,1-t]][Math.floor(f)];
   const a=(f-1.5)*PI/2;
   [front,back].forEach(([x,y,point],j)=>{
     ring[j].push(point(u*x,v*y));
     cut[j].push(point(x/2+cos(a)*r,y/2+sin(a)*r))
   })
 }
 const [A,B]=ring,[C,D]=cut;
 for(let i=0;i<4*M;i++){
   const j=(i+1)%(4*M);
   quad(A[i],A[j],C[j],C[i]);quad(B[j],B[i],D[i],D[j]);
   quad(C[i],C[j],D[j],D[i],32);
   if(closed.includes(Math.floor(i/M)))quad(A[j],A[i],B[i],B[j]);
 }
 return ring
}
function bracket(){
 const [L,t,diameter]=value;
 const A=L/2,B=A-t-3,W=34,r=diameter/2;
 radius=Math.sqrt(W*W+L*L)/2;h=L;bore=diameter;
 const foot=z=>[W,B+A,(x,y)=>[x-W/2,y-A,z]],up=y=>[W,B+A,(x,z)=>[x-W/2,y,z-B]];
 const f=plate(foot(-A+t),foot(-A),r,[0,1,3]);
 const g=plate(up(A-t),up(A),r,[1,2,3]);
 let prev=[0,1].map(j=>Array.from({length:M+1},(_,i)=>f[j][3*M-i]));
 for(let b=1;b<=12;b++){
   const a=PI*b/24;
   const next=[0,1].map(j=>Array.from({length:M+1},(_,i)=>b===12?g[j][i]:[prev[j][i][0],B+(3+t*j)*sin(a),-B-(3+t*j)*cos(a)]));
   for(let i=0;i<M;i++){
     quad(prev[0][i],prev[0][i+1],next[0][i+1],next[0][i]);
     quad(prev[1][i+1],prev[1][i],next[1][i],next[1][i+1]);
   }
   quad(prev[0][0],next[0][0],next[1][0],prev[1][0]);
   quad(next[0][M],prev[0][M],prev[1][M],next[1][M]);
   prev=next
 }
}
function enclosure(){
 const [L,W,d]=value;h=28;radius=hypot(L,W)/2;bore=d;
 const T=2.5,R=6,A=L/2-R,B=W/2-R;
 const wall=j=>[2*A,h-j*T,(x,z)=>[x-A,-W/2+j*T,z-h/2+j*T]];
 const sides=plate(wall(0),wall(1),d/2);
 const arc=(x,y,start,i,j,z)=>[x+(R-j*T)*cos(start+i*PI/24),y+(R-j*T)*sin(start+i*PI/24),z];
 const loops=[[],[]];
 for(let j=0;j<2;j++){
   const side=sides[j],loop=loops[j];
   for(let i=0;i<=M;i++)loop.push(Array.from({length:M+1},(_,k)=>k===0?side[i]:k===M?side[3*M-i]:i===M?side[M+k]:i===0?side[4*M-k]:[side[i][0],side[i][1],side[4*M-k][2]]));
   for(const [x,y,a] of [[A,-B,-PI/2],[A,B,0],[-A,B,PI/2],[-A,-B,PI]]){
     for(let i=0;i<=12;i++){
       if(i===0&&a===-PI/2||i===12&&a===PI)continue;
       loop.push(Array.from({length:M+1},(_,k)=>arc(x,y,a,i,j,side[k===0?0:4*M-k][2])))
     }
   }
 }
 const N=loops[0].length;
 for(let i=0;i<N;i++){
   const j=(i+1)%N;
   const a=loops[0][i],b=loops[0][j],c=loops[1][i],e=loops[1][j];
   if(i>=M)for(let k=0;k<M;k++){
     quad(a[k],b[k],b[k+1],a[k+1]);quad(c[k+1],e[k+1],e[k],c[k],31)
   }
   quad(a[M],b[M],e[M],c[M],33);
   let off=points.push([0,0,-h/2],b[0],a[0],[0,0,T-h/2],c[0],e[0])-6;
   makeFace(off,off+1,off+2);makeFace(off+3,off+4,off+5,31)
 }
}
function build(){
 value=memo[part]=sliders.map(i=>Number(i.value));labels.forEach((l,i)=>l.value=value[i].toLocaleString('ru-RU')+(parts[part].params[i][5]??' мм'));
 if(part===0){
   const d=value[0],distance=(d*PI/10).toFixed(1).replace('.',',');
   q('.cadx-measure b').textContent=distance+' см';
   q('.cadx-route span').textContent='Испытать Ø '+d+' мм';
   sliders[0].setAttribute('aria-valuetext',d+' мм. За оборот '+distance+' см');
   root.dataset.title='Колесо TT · Ø '+d+' мм'
 }
 dirty=true;draw()
}
function updateMesh(){
 if(!dirty)return;
 points=[];faces=[];
 [wheel,enclosure,bracket,gear][part]();
 dirty=false
}
function gear(){
 [n,h,bore]=value;
 const R=radius=26+n*.55,B=bore/2,T=h/2,D=1.1,E=R-5.7;
 const flange=[[B,T-.55],[B+.55,T],[B+3.4,T],[B+4,T-.6],[B+4,T-D],[B+4.65,T-D-.65],[E-4,T-D-.65],[E-3.4,T-D],[E-3.4,T-.6],[E-2.8,T]];
 const outline=[[0,0],[.105,0],[.14,.045],[.18,.28],[.28,.91],[.325,1],[.5,1],[.675,1],[.72,.91],[.82,.28],[.86,.045],[.895,0]];
 points=[];faces=[];
 for(let t=0;t<n;t++) for(const [delta,ext] of outline){
   const a=2*PI*(t+delta)/n,r=E+(R-E)*ext,top=[...flange,[r-.45,T],[r,T-.45]];
   const levels=top.concat(top.slice().reverse().map(([d,z])=>[d,-z]));
   for(const [d,z] of levels)points.push([d*cos(a),d*sin(a),z])
 }
 const stride=2*(flange.length+2);
 const triangle=(a,b,c,j)=>faces.push([a,b,c,normal(points[a],points[b],points[c]),j]);
 for(let i=0;i<points.length;i+=stride){
   const k=(i+stride)%points.length;
   for(let j=0;j<stride;j++){
      const b=(j+1)%stride;
      triangle(i+j,i+b,k+b,j);triangle(i+j,k+b,k+j,j)
   }
 }
}
function project([x,y,z]){
 const a=cx*x+sx*y,b=cx*y-sx*x;
 return [X+a*S,Y-(sp*b+cp*z)*S,cp*(-b)+sp*z]
}
function shade(normal,part){
 const [x,y,z]=normal,a=cx*x+sx*y,b=cx*y-sx*x,v=sp*b+cp*z,d=sp*z-cp*b;
 if(d<=.0001)return null;
 const spec=max(0,-.255*a+.36*v+.897*d),s2=spec*spec,s6=s2*s2*s2,s12=s6*s6;
 const key=max(0,-.45*a+.78*v+.43*d),fill=max(0,.9*a+.35*v-.16*d),highlight=s12*s12,rim=(1-d)*(1-d)*(1-d),top=Math.abs(z)>.99;
 let l=.46+.56*key+.34*fill,shine=highlight*.48+.21*rim+(top?.08:0);
 if(part===23){l*=.68;shine*=.3}
 if(part===5||part===17){l*=.78;shine*=.65}
 if(part===10||part===12||part===0||part===22)shine+=.38;
 if(part===40){l*=.94;shine*=.29}
 if(part===31){l*=.78;shine*=.65}
 if(part===32){l*=.55;shine*=.44}
 if(part===33)shine+=.28;
 const source=part===40?blackRGB:palette[chosen],diffuse=l*(1-shine),white=255*shine;
 for(let i=0;i<3;i++)inkRGB[i]=source[i]*diffuse+white;
 return inkRGB
}
function raster(a,b,c,ink,j){
 const w=buf.width,height=buf.height,lo=max(0,Math.ceil(min(a[0],b[0],c[0]))),hi=min(w-1,Math.floor(max(a[0],b[0],c[0]))),start=max(0,Math.ceil(min(a[1],b[1],c[1]))),end=min(height-1,Math.floor(max(a[1],b[1],c[1])));
 const ux=b[0]-a[0],uy=b[1]-a[1],vx=c[0]-a[0],vy=c[1]-a[1],det=ux*vy-uy*vx;
 if(Math.abs(det)<1e-8)return;
 const du=vy/det,dv=-uy/det;
 for(let y=start;y<=end;y++){
    let u=((lo-a[0])*vy-(y-a[1])*vx)/det,v=((y-a[1])*ux-(lo-a[0])*uy)/det;
    for(let x=lo;x<=hi;x++,u+=du,v+=dv){
      if(u<-.00001||v<-.00001||u+v>1.00001)continue;
      let z=a[2]+u*(b[2]-a[2])+v*(c[2]-a[2]),idx=y*w+x;
      if(depth[idx]>=z)continue;
      depth[idx]=z;
      let env=1+.18*(.5-x/w)+.28*(.5-y/height),p=idx*4;
      if((j===5||j===9||j===1)&&sp>.03){
        const scale=w/W,z0=j===5?h/2-1.75:h/2,da=(x/scale-X)/S,db=((Y-y/scale)/S-cp*z0)/sp,len=Math.sqrt(da*da+db*db),ang=(da+.65*db)/(len||1);
        const sheen=1/(1+ang*ang*8),edge=j===5?min(len-(bore/2+4.65),radius-9.7-len):20;
        env*=1+.32*sheen-.035-(edge<8?.32*(1-max(0,edge)/8)/(1+max(0,edge)):0);
      }
      layer[p]=ink[0]*env;layer[p+1]=ink[1]*env;layer[p+2]=ink[2]*env;layer[p+3]=255
    }
 }
}
function visible(){return mounted&&inView&&!root.hidden&&!document.hidden}
function draw(){
 if(!frame&&visible())frame=requestAnimationFrame(paintFrame)
}
function paintFrame(t){
 frame=0;if(!visible())return;
 if(!running||!last||t-last>=30){
   if(running){yaw+=min(66,t-(last||t))*.00052;last=t}
   paintScene()
 }
 if(running)draw()
}
function paintScene(){
 if(!cv.clientWidth||!cv.clientHeight)return;
 updateMesh();
 W=cv.clientWidth;H=cv.clientHeight;const dpi=min(2,window.devicePixelRatio||1);
 if(cv.width!==Math.floor(W*dpi)||cv.height!==Math.floor(H*dpi)){cv.width=Math.floor(W*dpi);cv.height=Math.floor(H*dpi)}
 ctx.setTransform(dpi,0,0,dpi,0,0);ctx.clearRect(0,0,W,H);
 // Maintain sharp silhouettes at rest. Limit shading cost during motion and restore on release.
 const fast=running||drag||moving;
 const scale=fast?min(1.6,max(1.05,dpi),820/max(W,H)):min(2.4,max(dpi,920/max(W,H)),1800/max(W,H));
 const ww=Math.round(W*scale),hh=Math.round(H*scale);
 if(buf.width!==ww||buf.height!==hh||!px){buf.width=ww;buf.height=hh;px=bc.createImageData(ww,hh);layer=px.data;depth=new Float32Array(ww*hh)}
 layer.fill(0);depth.fill(-Infinity);
 cx=cos(yaw);sx=sin(yaw);cp=cos(pitch);sp=sin(pitch);
 X=W/2;Y=H*(H<315?.455:.45);
 const extent=part===2?radius*1.31:part===1?radius:Math.hypot(radius,h*.5);
 S=min(W*.375,H*(H<315?.385:.38))/extent*zoom;
 const line=(a,b,color,width=1)=>{ctx.strokeStyle=color;ctx.lineWidth=width;ctx.beginPath();ctx.moveTo(a[0],a[1]);ctx.lineTo(b[0],b[1]);ctx.stroke()};
 const p=-h/2-.3;
 if(sp>.07)for(let i=-36;i<=36;i++){
  const color=i%5?'#4778a21c':'#4778a234';
  line(project([i*5,-190,p]),project([i*5,190,p]),i?color:'#1da66b88');
  line(project([-190,i*5,p]),project([190,i*5,p]),i?color:'#e961597d')
 }
 const ell=radius*S,ground=project([0,0,p]);
 ctx.save();ctx.translate(X+ell*.044,ground[1]+4);ctx.scale(1,max(sp,.15));const shadow=ctx.createRadialGradient(0,0,0,0,0,ell*1.16);
 shadow.addColorStop(0,'#253a5614');shadow.addColorStop(.68,'#26394e58');shadow.addColorStop(1,'#26394e00');
 ctx.fillStyle=shadow;ctx.fillRect(-ell*1.2,-ell*1.2,ell*2.4,ell*2.4);ctx.restore();
 const ux=S*scale,vx=X*scale,vy=Y*scale;
 if(projected.length!==points.length)projected=Array.from({length:points.length},()=>[0,0,0]);
 for(let i=0;i<points.length;i++){
   const t=points[i],o=projected[i],b=cx*t[1]-sx*t[0];
   o[0]=vx+(cx*t[0]+sx*t[1])*ux;
   o[1]=vy-(sp*b+cp*t[2])*ux;
   o[2]=sp*t[2]-cp*b
 }
 for(const [a,b,c,norm,j] of faces){
    const color=shade(norm,j);
    if(color)raster(projected[a],projected[b],projected[c],color,j)
 }
 bc.putImageData(px,0,0);ctx.drawImage(buf,0,0,W,H);
 ctx.font='600 14px Inter, Arial';ctx.textAlign='center';ctx.textBaseline='middle';
 if(show&&ell<W*.48){
   const circular=part===0||part===3,left=X-ell,right=X+ell,y=min(H-(W<370||H<330?20:56),Y+ell*sp+h*S*cp*.5+28),color='#0877B3',label=circular?'Ø '+(2*radius).toLocaleString('ru-RU',{maximumFractionDigits:1})+' мм':(part===1?value[0]+' × '+value[1]+' × '+h:h+' × '+h+' × 34')+' мм';
   if(circular&&y>=Y+ell*sp+h*S*cp*.5+4){
   for(const x of [left,right]){line([x,Y],[x,y+7],color);line([x-4,y+4],[x+4,y-4],color,1.5)}
   line([left,y],[right,y],color);
   }
   const bw=ctx.measureText(label).width+16;
   const baseline=!circular||zoom>1.01?H-(H<330||W<370?19:56):y;
   ctx.fillStyle='#EDF7FC';ctx.fillRect(X-bw/2,baseline-11,bw,22);ctx.fillStyle=color;ctx.fillText(label,X,baseline);
 }
 if(H<180)return;
 const origin=[W-37,H-36],origin3=project([0,0,0]);
 [[1,0,0,'#bb4451','X'],[0,1,0,'#138555','Y'],[0,0,1,'#246ccd','Z']].forEach(a=>{
   const e=project(a),dx=(e[0]-origin3[0])/S,dy=(e[1]-origin3[1])/S;
   if(hypot(dx,dy)<.1)return;
   line(origin,[origin[0]+dx*21,origin[1]+dy*21],a[3],2);ctx.fillStyle=a[3];ctx.fillText(a[4],origin[0]+dx*29,origin[1]+dy*29)
 })
}
function pauseFrames(){
 if(frame)cancelAnimationFrame(frame);frame=0;last=0
}
function syncFrames(){if(visible())draw();else pauseFrames()}
function setRun(value){
 last=0;running=value;
 turn.setAttribute('aria-pressed',String(value));turn.title=value?'Остановить вращение':'Вращать деталь';turn.setAttribute('aria-label',turn.title);draw()
}
function changed(){
 moving=true;clearTimeout(settle);settle=setTimeout(()=>{moving=false;draw()},140);
 build()
}
function changeColor(i){inks[part]=chosen=i;paint.forEach((b,j)=>b.setAttribute('aria-pressed',String(i===j)));draw()}
paint.forEach((b,i)=>b.onclick=()=>changeColor(i));
sliders.forEach(el=>el.addEventListener('input',changed));
turn.onclick=()=>setRun(!running);
dim.onclick=()=>{show=!show;dim.setAttribute('aria-pressed',String(show));draw()};
q('.cadx-reset').onclick=()=>{[yaw,pitch]=defaultView();zoom=1;basis=0;show=true;dim.setAttribute('aria-pressed','true');setRun(false);sliders.forEach(s=>s.value=s.defaultValue);changeColor(0);build()};
q('.cadx-cube').onclick=()=>{setRun(false);basis=(basis+1)%3;[yaw,pitch]=[defaultView(),[0,PI/2],[0,0]][basis];zoom=1;draw()};
function setScale(v){zoom=clamp(v,.58,1.74);draw()}
q('.cadx-plus').onclick=()=>setScale(zoom*1.16);q('.cadx-minus').onclick=()=>setScale(zoom/1.16);
cv.onpointerdown=e=>{if(!e.isPrimary)return;setRun(false);drag=[e.clientX,e.clientY,yaw,pitch];cv.setPointerCapture(e.pointerId)};
cv.onpointermove=e=>{if(!drag||!e.isPrimary)return;yaw=drag[2]-(e.clientX-drag[0])*.012;pitch=clamp(drag[3]+(e.clientY-drag[1])*.009,0,PI/2);draw()};
cv.onlostpointercapture=()=>{drag=null;draw()};
cv.onkeydown=e=>{if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','+','-'].includes(e.key))return;e.preventDefault();setRun(false);yaw+=e.key==='ArrowRight'?-.12:e.key==='ArrowLeft'?.12:0;pitch=clamp(pitch+(e.key==='ArrowDown'?.1:e.key==='ArrowUp'?-.1:0),0,PI/2);setScale(zoom*(e.key==='+'?1.16:e.key==='-'?1/1.16:1))};
function stl(){
 updateMesh();
 const data=new ArrayBuffer(84+50*faces.length),v=new DataView(data);v.setUint32(80,faces.length,true);let off=84;
 for(const [a,b,c,norm] of faces){
   for(const triple of [norm,points[a],points[b],points[c]])for(let j=0;j<3;j++){v.setFloat32(off,triple[j]+(triple!==norm&&j===2?h/2:0),true);off+=4}
   off+=2
 }
 return data
}
const defaultView=()=>part===0?[.42,.91]:part===1?[-.56,.56]:part===2?[.51,.48]:[.48,.79];
function selectPart(i){
  if(running)setRun(false);
  part=i;
  const name=menu[i].textContent;
  root.dataset.title=name;
  cv.setAttribute('aria-label',name+'. Вращай мышью, пальцем или клавишами со стрелками.');
  menu.forEach((b,k)=>b.setAttribute('aria-pressed',String(i===k)));
  route.hidden=measure.hidden=extra.hidden=i!==0;
  params.dataset.wheel=String(i===0);setExtra(false);
  if(i!==0)sliders[0].removeAttribute('aria-valuetext');
  sliders.forEach((s,k)=>{
    const [label,low,high,initial,step=1]=parts[i].params[k];
    s.parentNode.firstChild.nodeValue=label;
    s.min=low;s.max=high;s.step=step;s.defaultValue=initial;
    s.setAttribute('aria-label',label+(parts[i].params[k][5]===''?'':', мм'));
    s.value=memo[i][k]
  });
  [yaw,pitch]=defaultView();zoom=1;basis=0;
  chosen=inks[i];paint.forEach((b,j)=>b.setAttribute('aria-pressed',String(j===chosen)));build()
}
menu.forEach((b,i)=>b.onclick=()=>selectPart(i));
q('.cadx-download').onclick=()=>{
 const a=document.createElement('a'),url=URL.createObjectURL(new Blob([stl()],{type:'model/stl'}));
 a.href=url;a.download='ASA-'+parts[part].id+'-'+value.join('x')+'.stl';
 document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000)
};
route.onclick=()=>{
 window.asaWheel=value[0];
 document.dispatchEvent(new Event('wheel-updated'));
 document.dispatchEvent(new CustomEvent('open-lab',{detail:'track'}))
};
root.getDraft=()=>[part,...value,chosen];
root.setDraft=v=>{
 // Older launch files stored the gear as [tooth count, thickness, bore, colour].
 if(Array.isArray(v)&&v.length===4&&v.every(x=>['string','number'].includes(typeof x)))v=[3,...v.map(Number)];
 if(!Array.isArray(v)||v.length!==5||v.some(n=>!Number.isFinite(n))||!Number.isInteger(v[0])||!parts[v[0]]||!Number.isInteger(v[4])||!palette[v[4]])throw Error('Невозможно открыть деталь');
 const [i,x,y,z,ink]=v;
 inks[i]=ink;memo[i]=[x,y,z];selectPart(i)
};
root.addEventListener('select-wheel',e=>{
 const d=e?.detail?.diameter??window.asaWheel;
 if(Number.isFinite(d))memo[0][0]=clamp(d,45,90);
 if(part===0){sliders[0].value=memo[0][0];build()}
 else selectPart(0)
});
root.addEventListener('demo-show',()=>{mounted=true;syncFrames()});
root.addEventListener('demo-hide',()=>{
 mounted=false;drag=null;clearTimeout(settle);moving=false;pauseFrames();setRun(false)
});
document.addEventListener('visibilitychange',syncFrames);
if('IntersectionObserver' in window)new IntersectionObserver(([e])=>{
 inView=e.isIntersecting;syncFrames()
}).observe(cv);
new ResizeObserver(draw).observe(cv);selectPart(0);
})();

};
