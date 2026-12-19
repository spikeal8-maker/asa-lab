window.asaModules["projects"]=function(){
document.getElementById("projectHook").innerHTML="<section id=\"projects\" aria-labelledby=\"pj-heading\">\n <div class=\"wrap\">\n  <div class=\"pj-head\">\n   <h2 class=\"sectionTitle\" id=\"pj-heading\">Создано в ASA Lab</h2>\n   <a class=\"pj-catalog\" href=\"/#/explore\">Все проекты</a>\n  </div>\n  <div class=\"pj-switch\" role=\"group\" aria-label=\"Проекты сообщества\">\n   <button type=\"button\" aria-pressed=\"true\" aria-controls=\"pj-house\"><svg class=\"ico\" aria-hidden=\"true\"><use href=\"#i-cube\"/></svg>3D-дом</button>\n   <button type=\"button\" aria-pressed=\"false\" aria-controls=\"pj-uno\"><svg class=\"ico\" aria-hidden=\"true\"><use href=\"#i-electro\"/></svg>Счётчик</button>\n   <button type=\"button\" aria-pressed=\"false\" aria-controls=\"pj-snake\"><svg class=\"ico\" aria-hidden=\"true\"><use href=\"#i-games\"/></svg>Змейка</button>\n  </div>\n  <article id=\"pj-house\" class=\"pj-case\">\n   <div class=\"pj-copy\">\n    <small>3D-моделирование</small>\n    <h3>Дом с двускатной крышей</h3>\n    <p>Потяни за дом, чтобы осмотреть его со всех сторон. Измени наклон крыши и посмотри, как меняется высота чердака.</p>\n    <div class=\"pj-control\">\n     <label for=\"pj-roof\">Угол ската <output id=\"pj-deg\" for=\"pj-roof\">33°</output></label>\n     <input id=\"pj-roof\" type=\"range\" min=\"14\" max=\"44\" value=\"33\" step=\"1\">\n    </div>\n   </div>\n   <div class=\"pj-art\"><canvas width=\"1200\" height=\"750\" id=\"pj-model\" role=\"img\" aria-label=\"Интерактивная версия дома. Перетащи модель для вращения.\"></canvas>\n    <div class=\"pj-orbit\"><svg class=\"ico\" aria-hidden=\"true\"><use href=\"#i-rotate\"/></svg><input id=\"pj-angle\" type=\"range\" min=\"-180\" max=\"180\" step=\"1\" value=\"-32\" aria-label=\"Повернуть дом\"></div>\n   </div>\n   <div class=\"pj-links\"><a class=\"btn main\" href=\"/#/public-projects/2c4d99d3-a271-4133-af97-4ea7080745a7\">Открыть оригинал</a><button type=\"button\" data-launch=\"cad\">Попробовать CAD</button></div>\n  </article>\n  <article class=\"pj-case\" id=\"pj-uno\" hidden>\n   <div class=\"pj-copy\">\n    <small>Электроника</small>\n    <h3>Число из четырёх огней</h3>\n    <p>Четыре светодиода показывают числа от 0 до 15 в двоичной системе. Выбери число и посмотри, какие огни загорятся.</p>\n    <div class=\"pj-control pj-number\">\n     <button type=\"button\" id=\"pj-min\" aria-label=\"Уменьшить число\"><svg class=\"ico\"><use href=\"#i-minus\"/></svg></button>\n     <output id=\"pj-value\" aria-live=\"polite\"></output>\n     <button type=\"button\" id=\"pj-plus\" aria-label=\"Увеличить число\"><svg class=\"ico\"><use href=\"#i-plus\"/></svg></button>\n    </div>\n   </div>\n   <div class=\"pj-art\">\n    <svg class=\"pj-wires\" viewBox=\"0 0 440 280\" role=\"img\" aria-label=\"Arduino Uno с четырьмя светодиодами\">\n     <image data-pj-src=\"asa-uno.svg\" x=\"124\" y=\"116\" width=\"192\" height=\"143.42\"/>\n     <path d=\"M242.45 245.87V266H399V37H65\" stroke=\"#233854\" fill=\"none\" stroke-width=\"2.4\" stroke-linejoin=\"round\"/>\n     <g id=\"pj-lamps\"></g>\n    </svg>\n   </div>\n   <div class=\"pj-links\"><a class=\"btn main\" href=\"/#/public-projects/f50b5aac-91d3-472c-85f7-fe580576220c\">Открыть оригинал</a><button type=\"button\" data-launch=\"electro\">Собрать схему</button></div>\n  </article>\n  <article class=\"pj-case\" id=\"pj-snake\" hidden>\n   <div class=\"pj-copy\">\n    <small>Программирование</small>\n    <h3>Змейка</h3>\n    <p>Лови яблоки и обойди собственный хвост. Управляй стрелками или проведи пальцем по полю.</p>\n    <div class=\"pj-control pj-number\">\n     <button type=\"button\" id=\"pj-play\"><svg class=\"ico\" aria-hidden=\"true\"><use href=\"#i-play\"/></svg><span>Играть</span></button>\n     <output id=\"pj-score\">Счёт 0</output>\n    </div>\n   </div>\n   <div class=\"pj-art\">\n    <canvas width=\"960\" height=\"684\" id=\"pj-field\" tabindex=\"0\" aria-label=\"Игровое поле змейки. Для поворота используй стрелки, для паузы — пробел.\"></canvas>\n   </div>\n   <div class=\"pj-links\"><a class=\"btn main\" href=\"/#/public-projects/576df995-ab20-499f-b28c-dd56c16144f6\">Открыть оригинал</a><button type=\"button\" data-launch=\"code\">Написать игру</button></div>\n  </article>\n </div>\n</section>\n";
 const style=document.createElement('style');style.textContent="#projects{padding-block:clamp(38px,4.5vw,78px);background:linear-gradient(115deg,#f4fafd,#eaf5fd 90%);border-block:1px solid #deebf2}\n.pj-head,.pj-catalog,.pj-links,.pj-switch,.pj-switch button,.pj-orbit,.pj-control label,.pj-number,.pj-number button{display:flex;align-items:center}\n.pj-head,.pj-control label{justify-content:space-between}\n#projects .pj-head h2{margin:0}\n.pj-catalog,.pj-links button{min-height:44px;font-weight:700;color:var(--blue);font-size:clamp(14px,1.2vw,18px)}\n.pj-links button:hover,.pj-catalog:hover{text-decoration:underline;text-underline-offset:.24em}\n.pj-switch{margin-top:clamp(18px,1.6vw,32px);gap:clamp(20px,2vw,36px);border-bottom:1px solid #c8dce9}\n.pj-switch button{font-size:clamp(15px,1.18vw,18px);font-weight:650;letter-spacing:-.02em;gap:8px;min-height:50px;color:#445e73;border-bottom:3px solid transparent;margin-bottom:-1px}\n.pj-switch button:hover,.pj-switch button[aria-pressed=true]{color:var(--blue);border-color:currentColor}\n.pj-switch .ico{width:20px;height:20px}\n.pj-case{display:grid;grid-template-columns:39% 57%;grid-template-rows:auto auto;gap:0 4%;align-items:center;padding-top:clamp(18px,2vw,36px)}\n.pj-copy{align-self:end}\n.pj-copy small{display:block;color:var(--blue);font-weight:700;font-size:clamp(14px,1.15vw,18px);margin-bottom:12px}\n.pj-case h3{font:700 clamp(28px,2.85vw,48px)/1.1 var(--display);letter-spacing:-.044em;text-wrap:balance;margin:0}\n.pj-case p{max-width:38ch;margin-top:16px;color:#354e60;font-size:clamp(16px,1.27vw,20px);line-height:1.48;text-wrap:pretty}\n.pj-control{margin:clamp(14px,1.75vw,24px) 0;max-width:385px}\n.pj-control label{font-weight:650;font-size:clamp(15px,1.14vw,18px)}\n#pj-deg,#pj-value,#pj-score{font-weight:700;color:var(--blue);font-size:clamp(18px,1.42vw,24px);font-variant-numeric:tabular-nums}\n#pj-roof,#pj-angle{display:block;cursor:pointer;accent-color:var(--blue);margin:0;width:100%;height:44px;padding:0}\n.pj-number{gap:16px}\n.pj-number button{min-width:46px;min-height:46px;justify-content:center;background:#fff;border:1px solid #b4d3e5;border-radius:12px;gap:8px;color:var(--blue);font-weight:bold}\n#pj-value{min-width:9ch;text-align:center}\n.pj-number button:hover{background:var(--blue);color:#fff}\n#pj-play{padding-inline:16px}\n.pj-links{align-self:start;flex-wrap:wrap;gap:5px 5.4%}\n#projects .pj-links .btn{font-size:clamp(14px,1.12vw,18px);min-height:48px;padding:0 19px}\n.pj-art{grid-row:1/3;grid-column:2;position:relative;border-radius:19px;aspect-ratio:1.57;width:100%;background:radial-gradient(closest-side at 50% 55%,#d7edf9aa,transparent);isolation:isolate}\n.pj-art:before{position:absolute;content:\"\";inset:0;z-index:-1;background-image:radial-gradient(#83b5d5 1px,transparent 1px);background-size:17px 17px;mask-image:radial-gradient(#0009 35%,transparent 75%)}\n.pj-art canvas,.pj-wires{display:block;width:100%;height:100%;position:absolute;inset:0}\n#pj-model{cursor:grab;touch-action:pan-y pinch-zoom}\n#pj-model:active{cursor:grabbing}\n.pj-orbit{position:absolute;bottom:0;left:50%;transform:translateX(-50%);padding:0 18px;border-radius:24px;gap:12px;background:#fffffff2;border:1px solid #d3e5ef;color:var(--blue);width:clamp(165px,34%,241px);box-shadow:0 5px 18px #0b35580a}\n.pj-orbit .ico{width:21px;height:21px}\n#pj-field{object-fit:contain;width:100%;height:100%;border-radius:14px}\n#pj-field.running{touch-action:none}\n#pj-snake .pj-art{overflow:hidden;background:#e1f5e9;aspect-ratio:960/684;max-width:min(100%,70vh);width:100%;justify-self:center}\n#pj-field:focus-visible{outline-offset:-4px}\n.pj-wires{height:95%;inset:2.5% 0}\n.pj-lit{transition:opacity .12s ease}\n@media(max-width:1000px){\n .pj-case{grid-template-columns:45% 52%;gap:0 3%}\n .pj-links{gap:4px 12px}\n #projects .pj-links .btn{min-height:44px;padding-inline:12px}\n}\n@media(max-width:780px){\n #projects{padding-block:32px}\n #projects .wrap{max-width:560px}\n .pj-case{display:flex;flex-direction:column;align-items:stretch;padding-top:14px}\n .pj-head{gap:4px}\n #projects .pj-head h2{font-size:clamp(21px,5.95vw,31px);letter-spacing:-.047em}\n .pj-catalog{font-size:clamp(12px,3.3vw,15px)}\n .pj-switch{justify-content:space-between;gap:0;margin-top:7px}\n .pj-switch button{font-size:clamp(13px,3.7vw,16px);gap:6px;justify-content:center;min-height:45px}\n .pj-switch .ico{width:18px;height:18px}\n .pj-copy,.pj-links{align-self:stretch}\n .pj-copy{display:contents}\n .pj-copy small{display:none}\n .pj-copy h3{font-size:clamp(22px,5.85vw,30px)}\n .pj-copy p{font-size:clamp(14px,3.6vw,16px);max-width:none;margin:6px 0 0;line-height:1.38}\n .pj-art,#pj-snake .pj-art{order:1;margin:9px auto 0;width:100%;max-width:min(440px,65svh);max-height:none}\n .pj-control{order:2;margin:9px auto 0;width:100%}\n .pj-control label{font-size:14px}\n .pj-number{justify-content:center}\n .pj-number + *{margin-top:0}\n .pj-orbit{left:auto;transform:none;right:0;bottom:0;padding-inline:10px;width:128px;gap:7px}\n .pj-links{order:3;gap:6px 16px;justify-content:space-between;margin-top:10px}\n .pj-links button,#projects .pj-links .btn{font-size:clamp(13px,3.5vw,15px)}\n}\n@media(max-width:355px){.pj-switch button{gap:3px}.pj-switch .ico{width:15px}.pj-links{gap:6px 8px}#projects .pj-links .btn{padding-inline:9px}}\n";document.head.append(style);
 (()=>{
const root=document.getElementById('projects'),q=s=>root.querySelector(s);
const picks=Array.from(root.querySelectorAll('.pj-switch button')),pages=Array.from(root.querySelectorAll('.pj-case'));
let scene=0,visible=false,frame=0;
function show(){
 if(!visible)return;
 if(scene===0)draw();
 if(scene===1&&!lamps.hasChildNodes())connect();
 if(scene===2&&!snake)init()
}
picks.forEach((b,i)=>b.onclick=()=>{
 if(i!==scene&&timer)pause();
 picks.forEach((btn,j)=>{btn.setAttribute('aria-pressed',String(i===j));pages[j].hidden=i!==j});
 scene=i;show()
});
const lamps=q('#pj-lamps');let count=11;
function countUp(by){
 count=(count+by+16)%16;
 [...lamps.querySelectorAll('.pj-lit')].forEach((l,i)=>l.style.opacity=Number(!!(count&(8>>i))));
 q('#pj-value').textContent=count+' = '+count.toString(2).padStart(4,'0')+'₂'
}
function connect(){
 const board=q('[data-pj-src]');board.setAttribute('href',board.getAttribute('data-pj-src'));
 for(let i=0;i<4;i++){
  const x=[85,170,255,340][i],y=[104,96,96,104][i],pin=226.39+i*6.2;
  const circuit='<text x="'+(x+4)+'" y="23" fill="#0b3558" font-size="17" font-weight="700" text-anchor="middle">'+(8>>i)+'</text><path d="M'+x+' 83v5h-20V37" fill="none" stroke="#233854" stroke-width="2.4"/><circle cx="'+(x-20)+'" cy="37" r="2.5" fill="#233854"/><path d="M'+(x+14)+' 83V'+y+'H'+pin+'V128.4" stroke="#008562" stroke-width="2.6" stroke-linejoin="round" fill="none"/><rect x="'+(x+8)+'" y="83" width="12" height="13" rx="2" fill="#f3ca8b" stroke="#c8a16a"/><path d="M'+(x+9)+' 86h10m-10 3h10" stroke="#ac3721" stroke-width="1.8"/><path d="M'+(x+9)+' 92h10" stroke="#743218" stroke-width="1.8"/><image href="asa-red-000.svg" width="27" height="45" x="'+(x-9.33)+'" y="41"/><image class="pj-lit" href="asa-red-100.svg" width="27" height="45" x="'+(x-9.33)+'" y="41"/>';
  lamps.insertAdjacentHTML('beforeend',circuit)
 }
 countUp(0)
}
q('#pj-min').onclick=()=>countUp(-1);q('#pj-plus').onclick=()=>countUp(1);
const house=q('#pj-model'),ctx=house.getContext('2d'),angle=q('#pj-angle'),roof=q('#pj-roof'),deg=q('#pj-deg');
function draw(){
 if(!frame)frame=requestAnimationFrame(()=>{frame=0;if(visible&&scene===0)build()})
}
function build(){
 const a=angle.value*Math.PI/180,c=Math.cos(a),s=Math.sin(a),slope=Math.tan(roof.value*Math.PI/180);
 const depth=(x,z)=>-x*s+z*c,point=([x,y,z])=>[600+(x*c+z*s)*153,512+depth(x,z)*60-y*121];
 function face(poly,color,stroke,width=1){
  ctx.beginPath();poly.forEach(v=>ctx.lineTo(...point(v)));ctx.closePath();
  if(color){ctx.fillStyle=color;ctx.fill()}
  if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=width;ctx.stroke()}
 }
 function slab(x,z,w,d,h,col){face([[x,h,z],[x+w,h,z],[x+w,h,z+d],[x,h,z+d]],col)}
 const front=Math.sign(c)||1,right=-Math.sign(s)||1;
 ctx.clearRect(0,0,1200,750);
 for(let i=-11;i<=11;i++){
  face([[i*.44,0,-4.8],[i*.44,0,4.8]],null,'#bfddec');
  face([[-4.8,0,i*.44],[4.8,0,i*.44]],null,'#bfddec')
 }
 ctx.save();ctx.globalCompositeOperation='destination-in';
 const mask=ctx.createRadialGradient(600,496,152,600,496,600);mask.addColorStop(0,'#000');mask.addColorStop(1,'transparent');ctx.fillStyle=mask;ctx.fillRect(0,0,1200,750);ctx.restore();
 function block(x,z,w,d,h,c1,c2,c3){
  const X=right>0?x+w:x,Z=front>0?z+d:z;
  face([[X,0,z],[X,0,z+d],[X,h,z+d],[X,h,z]],c2);
  face([[x,0,Z],[x+w,0,Z],[x+w,h,Z],[x,h,Z]],c3);slab(x,z,w,d,h,c1)
 }
 for(let i=6;i;i--)slab(-2.49-i*.024,-2.03-i*.02,5.1+i*.05,4.3+i*.04,-.05,'#0b355808');
 block(-2.55,-2.12,5.1,4.24,.15,'#d1e7dd','#82a4b9','#b1c9d8');
 slab(-2.52,-2.09,5.04,4.18,.16,'#9dd6bf');
 slab(-1.8,-1.6,4.12,3.18,.17,'#55798047');
 slab(-1.64,-1.48,3.28,3.07,.18,'#fbfbf1');
 for(let i=0;i<8;i++)slab(-1.5+i*.36,1.31,.35,.27,.19,'#cfad7d');
 for(let i=0;i<3;i++)slab(-.85,1.626+i*.163,.68,.142,.18,'#f6fcff');
 function pine([x,z,k]){
  slab(x-.24*k,z-.11*k,.65*k,.48*k,.17,'#16524433');
  block(x-.055*k,z-.055*k,.11*k,.11*k,.56*k,'#845944','#845944','#a36c48');
  for(let layer=0;layer<3;layer++){
   const r=(.37-layer*.065)*k,low=.2+(.19+layer*.32)*k,top=low+.82*k;
   const points=Array.from({length:9},(_,i)=>[x+r*Math.sin(i*Math.PI/4),low,z+r*Math.cos(i*Math.PI/4)]);
   points.slice(1).map((p,i)=>[p,points[i],i]).sort((a,b)=>depth(a[0][0]+a[1][0],a[0][2]+a[1][2])-depth(b[0][0]+b[1][0],b[0][2]+b[1][2])).forEach(([p,v,i])=>face([v,p,[x,top,z]],['#208c78','#208c78','#136b6a','#0f635d','#208c78','#2a9f84','#3eb596','#4cb890'][i]))
  }
 }
 const trees=[[-2.06,-1.26,1.23],[-2.19,-.42,.82],[2.09,-1.6,.87],[2.09,1.37,.58],[-2.08,1.6,.48]];
 const behind=([x,z])=>Math.abs(s)>Math.abs(c)?right*x<0:front*z<0;
 trees.sort((a,b)=>depth(a[0],a[1])-depth(b[0],b[1])).filter(behind).forEach(pine);
 const eave=1.82,ridge=eave+1.48*slope,cap=1.64,edge=ridge-cap*slope;
 block(-1.48,-1.28,2.96,2.56,eave,'#b6d7e8','#c3def0','#f9fcff');
 const z=front*1.28,x=right*1.48;
 function panel(t,b,l,r,color,side){
  face([[l,b],[r,b],[r,t],[l,t]].map(([v,y])=>side?[x,y,v]:[v,y,z]),color)
 }
 face([[-1.48,eave,z],[0,ridge,z],[1.48,eave,z]],'#f9fcff');
 for(let i=-17;i<=17;i++){
  const l=i*.081,r=l+.064;
  face([[l,eave-.01,z],[r,eave-.01,z],[r,ridge-Math.abs(r)*slope,z],[l,ridge-Math.abs(l)*slope,z]],i%3?'#d3a26a':'#e2b47e')
 }
 panel(.31,.18,-1.48,1.48,'#8baabf');panel(.31,.18,-1.28,1.28,'#82a4b9',true);
 function windowPane(l,r,b,t,side){
  panel(t+.05,b-.06,l-.047,r+.047,'#1c4b64',side);
  panel(t,b,l,r,side?'#589cbb':'#87cbe3',side);
  panel(t-.035,b+.05,l+.05,l+.13,'#ffffff52',side);
  panel(t,b,(l+r)/2-.024,(l+r)/2+.024,'#254f62',side);
  panel(b+.02,b-.08,l-.086,r+.086,side?'#e2edf3':'#c8dfec',side)
 }
 for(const i of [-1,1])windowPane(i*.58-.355,i*.58+.355,.55,1.44,true);
 if(front>0){
  panel(1.58,.2,-.9,-.13,'#1d4b69');panel(1.52,.2,-.84,-.21,'#d99b53');
  for(let i=0;i<6;i++)panel(1.52,.2,-.81+i*.1,-.797+i*.1,'#b07945');
  panel(.97,.74,-.32,-.29,'#1d4b69');windowPane(.12,1.15,.58,1.48,false)
 }else windowPane(-.92,.92,.58,1.46,false);
 for(const k of [-right,right]){
  const bar=cap*k,L=1.47;
  const inside=(at,y)=>[[0,ridge+y,at],[bar,edge+y,at]];
  if(-k*s*125*slope+61>0){
   face([...inside(-L,.09),...inside(L,.09).reverse()],k===1?'#227ba5':'#409bc0');
   for(let j=1;j<=18;j++){
    const line=-L+j*.155;face(inside(line,.09),null,'#0b456e7d',2.6);face(inside(line+.013,.09),null,'#d9f4ff82',1.4)
   }
  }
  const end=front*L;
  face([...inside(end,0),...inside(end,.09).reverse()],'#123c58');
  if(k===right)face([[bar,edge,-L],[bar,edge+.09,-L],[bar,edge+.09,L],[bar,edge,L]],'#0f4769')
 }
 trees.filter(t=>!behind(t)).forEach(pine)
}
let drag;
house.onpointerdown=e=>{if(e.button!==0)return;house.setPointerCapture(e.pointerId);drag=[+angle.value,e.clientX]};
house.onpointermove=e=>{if(!drag)return;angle.value=((drag[0]+(e.clientX-drag[1])*1.25+3780)%360)-180;draw()};
house.onlostpointercapture=()=>drag=null;
angle.oninput=draw;roof.oninput=()=>{deg.textContent=roof.value+'°';draw()};
const field=q('#pj-field'),g=field.getContext('2d'),play=q('#pj-play'),pts=q('#pj-score');
let snake,dir,pending,apple,timer,score,done,origin;
function init(){snake=[[9,4],[8,4],[7,4],[7,5],[7,6],[7,7],[6,7],[5,7],[4,7],[3,7],[3,6],[3,5],[3,4],[3,3],[3,2]];dir=pending=[1,0];apple=[12,4];score=0;done=false;paint()}
function paint(){
 g.setTransform(60,0,0,60,0,12);g.clearRect(0,-.2,16,11.4);
 for(let i=0;i<16;i++)for(let j=0;j<11;j++){g.fillStyle=(i+j)%2?'#d0ecdd':'#def2e6';g.fillRect(i,j,1,1)}
 snake.forEach(([x,y],i)=>{g.fillStyle=i?'#118d75':'#075d51';g.beginPath();g.roundRect(x+.02,y+.02,.96,.96,i?.16:.28);g.fill()});
 g.fillStyle='#fff';for(let i of [-1,1]){g.beginPath();g.arc(snake[0][0]+.5+dir[0]*.2+i*dir[1]*.19,snake[0][1]+.5+dir[1]*.2+i*dir[0]*.19,.09,0,7);g.fill()}
 g.fillStyle='#eb4f3e';g.beginPath();g.arc(apple[0]+.5,apple[1]+.54,.41,0,7);g.fill();g.fillStyle='#22925d';g.beginPath();g.ellipse(apple[0]+.62,apple[1]+.08,.19,.1,-.55,0,7);g.fill();
 pts.textContent='Счёт '+score;
 if(timer&&!score){g.font='bold .53px Inter, sans-serif';g.fillStyle='#0B3558';g.textAlign='center';g.fillText('Стрелки или свайп',8,10)}
}
function pause(){clearInterval(timer);timer=null;play.querySelector('span').textContent=done?'Ещё раз':'Продолжить';play.querySelector('use').setAttribute('href','#i-play');field.classList.remove('running')}
function step(){
 dir=pending;
 const x=(snake[0][0]+dir[0]+16)%16,y=(snake[0][1]+dir[1]+11)%11;
 const eat=x===apple[0]&&y===apple[1];
 if(snake.slice(0,eat?snake.length:-1).some(p=>x===p[0]&&y===p[1])){done=true;pause();return}
 if(!eat)snake.pop();
 snake.unshift([x,y]);
 if(eat){
  score++;
  if(snake.length===176){done=true;pause();paint();return}
  do{apple=[Math.floor(Math.random()*16),Math.floor(Math.random()*11)]}while(snake.some(p=>p[0]===apple[0]&&p[1]===apple[1]))
 }
 paint()
}
play.onclick=()=>{if(timer){pause();return}if(!snake||done)init();field.focus({preventScroll:true});if(field.getBoundingClientRect().top<60)field.scrollIntoView({block:'center'});timer=setInterval(step,260);play.querySelector('span').textContent='Пауза';play.querySelector('use').setAttribute('href','#i-pause');pts.hidden=false;field.classList.add('running');paint()};
function turn(next){if(timer&&next[0]*dir[0]+next[1]*dir[1]===0)pending=next}
field.onkeydown=e=>{let d={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowDown:[0,1],ArrowUp:[0,-1]}[e.key];if(timer&&d){e.preventDefault();turn(d)}if(e.key===' '){e.preventDefault();play.click()}};
field.onpointerdown=e=>{if(!timer)return;field.setPointerCapture(e.pointerId);origin=[e.clientX,e.clientY]};
field.onpointercancel=()=>origin=null;field.onpointerup=e=>{if(!origin)return;const x=e.clientX-origin[0],y=e.clientY-origin[1];origin=null;if(Math.max(Math.abs(x),Math.abs(y))>=8)turn(Math.abs(x)>Math.abs(y)?[Math.sign(x),0]:[0,Math.sign(y)])};

document.addEventListener('visibilitychange',()=>{if(document.hidden&&timer)pause()});
if('IntersectionObserver' in window){
 const watch=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;if(!visible&&timer)pause();show()});
 watch.observe(root)
}else{visible=true;show()}
})();

};
