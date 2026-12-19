window.asaModules["story"]=function(){
document.getElementById("storyHook").innerHTML="<section id=\"story\" class=\"wrap\" aria-labelledby=\"caseHeading\">\n <div class=\"case-title\"><h2 id=\"caseHeading\" class=\"sectionTitle\">От идеи до робота</h2><p>Собери систему автоторможения для TT. Размер колёс и настройки датчика перенесутся на полигон.</p></div>\n <div class=\"case-layout\">\n  <div class=\"case-tabs\" role=\"group\" aria-label=\"Этапы проекта\"><button aria-pressed=\"true\">Идея</button><button>Колёса</button><button>Схема</button><button>Код</button><button>Тест</button></div>\n  <div id=\"caseVisual\">\n   <figure><img loading=\"lazy\" decoding=\"async\" width=\"1440\" height=\"960\" data-near=\"tt-concept.webp\" alt=\"Колёсный робот TT с ультразвуковым дальномером\"><figcaption>Концепт TT · Александр Аликин</figcaption></figure>\n   <figure hidden class=\"plan\">\n    <div class=\"case-wheel\">\n     <img loading=\"lazy\" decoding=\"async\" src=\"ttplan.png\" alt=\"Шасси TT сверху\">\n     <div class=\"case-ruler\"><svg viewBox=\"0 0 116 116\" aria-hidden=\"true\">\n      <g id=\"caseRim\"><circle r=\"47\" fill=\"#fff\" stroke=\"#0b3558\" stroke-width=\"13\"/>\n      <circle r=\"52\" fill=\"none\" stroke=\"#567489\" stroke-width=\"4\" stroke-dasharray=\"5 4\"/>\n      <circle r=\"32\" fill=\"#daeef9\" stroke=\"#0877b3\" stroke-width=\"2\"/>\n      <path d=\"M-40 0h80M-20 -34.64l40 69.28M-20 34.64l40 -69.28\" stroke=\"#0877b3\" stroke-width=\"7\"/>\n      <circle r=\"11\" fill=\"#f2a51a\" stroke=\"white\" stroke-width=\"2\"/><circle r=\"4\" fill=\"#0b3558\"/></g>\n     </svg><strong id=\"rim\"></strong></div>\n    </div>\n    <div class=\"slidebox\"><label for=\"caseSize\">Диаметр</label><input id=\"caseSize\" value=\"65\" min=\"45\" max=\"90\" type=\"range\"><output id=\"rev\" for=\"caseSize\"></output></div>\n   </figure>\n   <figure hidden class=\"plan\">\n    <div class=\"case-sensor\">\n     <img loading=\"lazy\" src=\"sensor.png\" alt=\"Дальномер HC-SR04\">\n     <div role=\"group\" class=\"case-wires\" aria-label=\"Соединения датчика и Arduino Uno\">\n      <button aria-pressed=\"false\" aria-label=\"Соединить VCC и 5V\">VCC<i></i>5V</button>\n      <button aria-pressed=\"false\" aria-label=\"Соединить TRIG и D7\">TRIG<i></i>D7</button>\n      <button aria-pressed=\"false\" aria-label=\"Соединить ECHO и D6\">ECHO<i></i>D6</button>\n      <button aria-pressed=\"false\" aria-label=\"Соединить GND и GND\">GND<i></i>GND</button>\n     </div>\n     <img loading=\"lazy\" src=\"asa-uno.svg\" alt=\"Плата Arduino Uno\">\n    </div>\n    <div class=\"case-wiring\"><output id=\"wireCount\" aria-live=\"polite\"></output><button id=\"wireAll\">Подключить всё</button></div>\n   </figure>\n   <figure hidden class=\"case-code\">\n    <div>sensor.ino<button id=\"downloadSketch\">Скачать .ino ↓</button></div>\n    <pre tabindex=\"0\" aria-label=\"Скетч Arduino для проверки датчика\"></pre>\n    <div class=\"slidebox\"><label for=\"sketchLimit\">Порог</label><input id=\"sketchLimit\" type=\"range\" min=\"5\" max=\"70\" step=\"5\" value=\"25\"><output id=\"sketchCm\" for=\"sketchLimit\"></output></div>\n   </figure>\n   <figure hidden class=\"plan\">\n    <div class=\"case-track\"><div class=\"rails\"></div><img loading=\"lazy\" src=\"ttplan.png\" id=\"caseBot\" alt=\"Робот в симуляции\"><div id=\"pulse\"></div><div id=\"wall\"></div><span id=\"meters\"></span><span id=\"caseLed\">LED</span></div>\n    <div class=\"slidebox\"><label for=\"limit\">Порог</label><input id=\"limit\" type=\"range\" min=\"5\" max=\"70\" step=\"5\" value=\"25\"><output id=\"cm\" for=\"limit\"></output></div>\n   </figure>\n  </div>\n  <div class=\"case-copy\">\n   <h3 aria-live=\"polite\">Как остановиться перед стеной?</h3><p></p>\n   <button class=\"btn main\" id=\"caseGo\"></button><button id=\"caseTry\"></button>\n  </div>\n </div>\n</section>\n";
 const style=document.createElement('style');style.textContent="#story .case-layout{display:grid;grid-template-areas:'visual steps' 'visual copy';grid-template-rows:auto 1fr;align-items:start;row-gap:0}\n#caseVisual{grid-area:visual;align-self:center;min-width:0}\n#story .case-copy{grid-area:copy;min-width:0}\n#story .case-tabs{grid-area:steps;min-width:0;gap:0;margin:0 0 1.2rem}\n#story .case-tabs button{flex:auto;padding-inline:4px;min-height:44px;min-width:44px}\n#caseVisual figure{width:100%;min-height:290px;margin:0}\n#caseVisual figure>img{position:absolute;inset:0}\n#story button{min-height:44px}\n#story #caseTry{display:block;margin:6px 0 0}\n#story .case-copy p{margin:12px 0 20px}\n#story .slidebox{bottom:4%;padding:2px 3%;gap:3%;background:white;white-space:nowrap}\n#story .slidebox input{width:0;height:44px;min-width:30px}\n#story .slidebox output{font-variant-numeric:tabular-nums;color:#0877b3}\n.case-ruler{height:90%;width:34%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px}\n.case-ruler svg{width:100%;height:76%}\n#story .case-wheel img{width:42%;max-width:228px}\n#story .case-sensor{height:calc(100% - 58px)}\n#story .case-sensor img:first-child{width:22%}\n#story .case-sensor img:last-child{width:31%}\n.case-wires{display:grid;gap:3px;width:37%}\n.case-wires button{--lead:#0877b3;display:flex;align-items:center;gap:7px;font:600 clamp(12px,1vw,16px) var(--mono);background:white;border-radius:9px;padding:0 7px;border:1px solid #c6deec}\n.case-wires button:first-child{--lead:#c53e2f}\n.case-wires button:nth-child(3){--lead:#007752}\n.case-wires button:last-child{--lead:#0b3558}\n.case-wires i{flex:auto;display:flex;align-items:center;justify-content:space-between;border-top:2px dashed var(--lead)}\n.case-wires i:before,.case-wires i:after{content:'';width:6px;height:6px;margin:-4px 0 -2px;border-radius:50%;background:var(--lead)}\n.case-wires button[aria-pressed=true],.case-wires button:hover{border-color:var(--lead)}\n.case-wires button[aria-pressed=true] i{border-top:3px solid var(--lead)}\n.case-wiring{display:flex;align-items:center;justify-content:space-between;padding:2px 4%;margin:0 4%;background:white;border-radius:12px;font-size:clamp(13px,1.04vw,17px)}\n.case-wiring button{color:var(--blue);font-weight:700}\n#story .case-code>div:first-child{padding:2px 4%}\n#story .case-code pre{flex:auto;min-height:0;white-space:pre-wrap;overflow-wrap:anywhere;padding:2% 4%;max-width:100%;font-size:clamp(13px,1vw,17px)}\n#story .case-code mark{background:#ffedb6;color:var(--ink);font-weight:700}\n#story .case-code .slidebox{position:static;flex:none;margin:2% 5% 3%;font-size:clamp(14px,1.1vw,18px)}\n#story .case-track{bottom:22%}\n#caseLed{right:6%;top:12%;font:700 14px var(--mono)}\n#caseLed:before{content:'';display:inline-block;height:10px;width:10px;background:#8aa4b3;border-radius:50%;margin-right:6px}\n#caseLed.lit:before{background:#f2a51a;box-shadow:0 0 9px #f2a51a}\n@media(max-width:900px){\n #story .case-layout{grid-template-areas:'steps' 'visual' 'copy';grid-template-columns:minmax(0,1fr);grid-template-rows:auto;gap:15px}\n #story .case-tabs{margin:0}\n #story .case-layout .case-copy>p{margin:10px 0 15px}\n #story #caseTry{display:inline-flex;align-items:center;justify-content:center;margin:4px 0 0 14px}\n}\n@media(max-width:520px){\n #caseVisual figure{min-height:272px}\n #story .case-sensor img:first-child{width:19%}\n #story .case-sensor img:last-child{width:25%}\n .case-wires{width:44%}\n #story #caseTry{display:flex;margin:4px auto 0}\n #story #caseGo{width:100%}\n #story .slidebox,.case-wiring{font-size:13px}\n #story .case-tabs button{font-size:14px}\n}\n";document.head.append(style);
 (()=>{
const root=document.getElementById('story'),q=s=>root.querySelector(s),all=s=>[...root.querySelectorAll(s)],tabs=all('.case-tabs button'),frames=all('figure'),wheel=q('#caseSize'),limit=q('#limit'),go=q('#caseGo'),tryIt=q('#caseTry');
const codeLimit=q('#sketchLimit'),wires=all('.case-wires button'),pre=q('.case-code pre');
window.asaNear(q('img[data-near]'));
const parts=[
 ['Как остановиться перед стеной?','Дальномер TT посылает ультразвуковой сигнал и ловит его эхо. Подбери диаметр колёс и укажи, за сколько сантиметров до стены робот должен остановиться.','Начать с колёс','Собрать TT'],
 ['Сколько проедет TT за оборот?','Меняй диаметр колёс. При одинаковой частоте вращения моторов большие колёса проходят больший путь за секунду.','Подключить датчик','Открыть колесо в CAD'],
 ['Четыре провода к Arduino','Нажми на каждую пару контактов. VCC и GND питают HC-SR04. Через D7 плата отправит импульс, а на D6 получит ответ.','Открыть программу'],
 ['Когда пора тормозить?','Измени порог в программе. Скетч для Arduino включает встроенный светодиод при близком препятствии или потере эха. Моторы подключать не нужно.','Испытать на TT','Вернуться к схеме'],
 ['Проверка перед стартом','На модели сигнал светодиода включает тормоз. Измени порог и сравни время до остановки.','Запустить опыт','На полигон TT']
];
let i=0,raf=0,elapsed=0,last=0,paused=false;
function sketch(){return `// ASA Lab TT · Arduino Uno + HC-SR04
const int threshold = ${limit.value}; // см
const int trig = 7, echo = 6;

void setup() {
  pinMode(trig, OUTPUT);
  pinMode(echo, INPUT);
  pinMode(LED_BUILTIN, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  digitalWrite(trig, LOW);
  delayMicroseconds(2);
  digitalWrite(trig, HIGH);
  delayMicroseconds(10);
  digitalWrite(trig, LOW);
  unsigned long us = pulseIn(echo, HIGH, 30000UL);
  float cm = us * 0.01715f;
  bool stop = !us || cm <= threshold;
  digitalWrite(LED_BUILTIN, stop ? HIGH : LOW);
  if (us) Serial.println(cm);
  else Serial.println("No echo");
  delay(70);
}
`}
q('#downloadSketch').onclick=()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([sketch()],{type:'text/plain'}));a.download='sensor.ino';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000)};
function measure(){
 const d=Number(wheel.value);
 q('#rim').textContent='Ø '+d+' мм';
 q('#rev').textContent=(Math.PI*d/10).toFixed(1).replace('.',',')+' см / об.';
 q('#caseRim').setAttribute('transform','translate(58 58) scale('+d/90+') rotate('+(d-65)*4+')');
 wheel.setAttribute('aria-valuetext',d+' мм');
}
function setLimit(){
 const cm=limit.value+' см';
 codeLimit.value=limit.value;
 for(const el of [limit,codeLimit])el.setAttribute('aria-valuetext',cm);
 q('#sketchCm').textContent=q('#cm').textContent=cm;
 const [head,threshold,...body]=sketch().split('\n'),line=document.createElement('mark');
 line.textContent=threshold;pre.replaceChildren(head+'\n',line,'\n'+body.join('\n'));
}
function wireStatus(){
 const count=wires.filter(b=>b.getAttribute('aria-pressed')==='true').length;
 q('#wireCount').textContent=count===4?'Датчик подключён':'Провода · '+count+' из 4';
 q('#wireAll').textContent=count===4?'Отключить всё':'Подключить всё';
 if(i===2)go.disabled=count!==4;
}
function setWires(on){
 wires.forEach(b=>b.setAttribute('aria-pressed',String(on)));wireStatus()
}
wires.forEach(b=>b.onclick=()=>{b.setAttribute('aria-pressed',String(b.getAttribute('aria-pressed')!=='true'));wireStatus()});
q('#wireAll').onclick=()=>setWires(wires.some(b=>b.getAttribute('aria-pressed')!=='true'));
function pose(cm,finished=false,seconds=0){
 const left=.39*(160-cm);
 q('#caseBot').style.left=(3+left)+'%';
 q('#pulse').style.left=(31+left)+'%';
 q('#meters').textContent=finished?'Стоп · '+Math.round(cm)+' см за '+seconds.toFixed(1).replace('.',',')+' с':'До стены '+Math.round(cm)+' см';
 q('#pulse').classList.toggle('stopped',finished);
 q('#caseLed').classList.toggle('lit',finished);
 q('#caseLed').textContent=finished?'LED вкл.':'LED выкл.'
}
function reset(){
 cancelAnimationFrame(raf);raf=elapsed=0;paused=false;pose(160);go.textContent=parts[i][2]
}
function pause(){
 if(!raf)return;
 cancelAnimationFrame(raf);raf=0;paused=true;go.textContent='Продолжить'
}
function start(){
 if(raf){pause();return}
 if(!paused)elapsed=0;
 paused=false;
 const v=48*Number(wheel.value)/65,duration=(160-Number(limit.value))/v;
 last=performance.now();go.textContent='Пауза';
 function draw(now){
  elapsed+=Math.max(0,now-last)/1000;last=now;
  const done=elapsed>=duration;
  pose(Math.max(+limit.value,160-elapsed*v),done,duration);
  if(done){raf=0;go.textContent='Повторить опыт'}else raf=requestAnimationFrame(draw)
 }
 raf=requestAnimationFrame(draw)
}
function choose(n){
 i=n;reset();
 tabs.forEach((b,j)=>{b.setAttribute('aria-pressed',n===j);frames[j].hidden=j!==n});
 q('h3').textContent=parts[i][0];
 q('.case-copy p').textContent=(i===4?'Колёса Ø '+wheel.value+' мм. ':'')+parts[i][1];
 go.disabled=false;tryIt.hidden=!parts[i][3];tryIt.textContent=parts[i][3]||'';
 delete tryIt.dataset.launch;delete tryIt.dataset.object;delete tryIt.dataset.view;
 if(i===0)Object.assign(tryIt.dataset,{launch:'robot',view:'assembly'});
 if(i===1)Object.assign(tryIt.dataset,{launch:'cad',object:'wheel'});
 if(i===2)wireStatus();
 if(i===3)pre.scrollTop=0
}
tabs.forEach((t,n)=>t.onclick=()=>choose(n));
go.onclick=()=>{if(i===4)start();else choose(i+1)};
tryIt.onclick=()=>{
 if(i===3)choose(2);
 if(i===4){
  window.asaBrake=+limit.value;
  document.dispatchEvent(new CustomEvent('brake-updated',{detail:{enable:true}}));
  document.dispatchEvent(new CustomEvent('open-lab',{detail:'track'}))
 }
};
wheel.oninput=()=>{window.asaWheel=+wheel.value;document.dispatchEvent(new Event('wheel-updated'))};
limit.oninput=codeLimit.oninput=e=>{window.asaBrake=+e.target.value;document.dispatchEvent(new Event('brake-updated'))};
document.addEventListener('brake-updated',event=>{
 limit.value=window.asaBrake;setLimit();
 if(i===4&&!event.detail?.enable)reset()
});
document.addEventListener('wheel-updated',()=>{wheel.value=window.asaWheel||65;measure();if(i===4)choose(4)});
document.addEventListener('visibilitychange',()=>{if(document.hidden)pause()});
if('IntersectionObserver' in window)new IntersectionObserver(([entry])=>{if(!entry.isIntersecting)pause()}).observe(q('#caseVisual'));
wheel.value=window.asaWheel||65;limit.value=window.asaBrake||25;
measure();setLimit();choose(0)
})();

};
