(()=>{
'use strict';
const reg=window.asaModules=window.asaModules||Object.create(null),jobs=new Map();
window.asaNear=img=>{
 if(!img)return;
 const observer=new IntersectionObserver(([entry])=>{
  if(!entry.isIntersecting)return;
  observer.disconnect();img.src=img.dataset.near;img.removeAttribute('data-near')
 },{rootMargin:'42px'});
 observer.observe(img)
};
window.asaMount=function(label){
 if(jobs.has(label))return jobs.get(label);
 const task=(async()=>{
  if(!reg[label]){
   if(!/^(story|projects|gallery|field|electronics|code|cad|ai|games|previews)$/.test(label))throw Error('Мастерская не найдена');
   await new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src='labs/'+label+'.js';script.async=true;
    script.onload=resolve;script.onerror=()=>{script.remove();reject(Error('Проверь подключение и повтори.'))};document.head.append(script);
   })
  }
  reg[label]();
 })().catch(err=>{jobs.delete(label);throw err});
 jobs.set(label,task);return task
};
window.asaGeometry=async()=>{
 if(typeof DecompressionStream==='undefined')return fetch('studio-tt.glb');
 // Keep the gzip MIME type. Treating an already compressed stream as a
 // generic binary can produce an incorrect HTTP Content-Encoding on Fastify.
 const res=await fetch('tt-data.gz');
 if(!res.ok||!res.body)return fetch('studio-tt.glb');
 const data=await res.arrayBuffer();
 // Proxies may already have decoded the archive at the HTTP layer.
 if(new DataView(data).getUint32(0,true)===0x46546c67)return new Response(data);
 return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip')))
};
})();

;
(()=>{
'use strict';
const q=s=>document.querySelector(s),canvas=q('#machine'),deck=q('#stage'),surface=q('#surface');
let ctx,mat;
let full=null,ambient;
const min=Math.min,max=Math.max,clamp=(v,a,b)=>Math.max(a,Math.min(v,b)),sq=v=>v*v;
const offsets={
 chassis:[0,0,-2], topPlate:[0,0,45],standoffs:[0,0,20],fasteners:[0,0,25],caster:[-40,0,-32],casterRiser:[-20,0,-18],
 motorLeft:[0,31,-31],motorRight:[0,-31,-31],motorMounts:[0,0,-24],wheelLeft:[0,80,-20],wheelRight:[0,-80,-20],
 wheelLeftEncoderMount:[0,42,-25],wheelRightEncoderMount:[0,-42,-25],battery:[-50,0,20],driver:[-56,0,-30],controller:[-30,0,85],breadboard:[15,0,86],servo:[48,0,-27],powerSwitch:[-42,8,71],auxSwitch:[-42,-8,71],sensor:[57,0,67],lineSensor:[40,0,-38]};
const names={chassis:'Нижняя платформа',topPlate:'Верхняя платформа',standoffs:'Стойки',fasteners:'Крепёж',caster:'Опорное колесо',casterRiser:'Крепление опоры',motorLeft:'Левый мотор TT',motorRight:'Правый мотор TT',motorMounts:'Крепление моторов',wheelLeft:'Левое колесо',wheelRight:'Правое колесо',wheelLeftEncoderMount:'Левый энкодер',wheelRightEncoderMount:'Правый энкодер',battery:'Батарейный блок',driver:'Драйвер моторов L298N',controller:'Arduino Uno R3',breadboard:'Макетная плата',servo:'Сервопривод SG90',powerSwitch:'Выключатель питания',auxSwitch:'Переключатель',sensor:'Дальномер HC-SR04',lineSensor:'Датчик линии'};
const explain={chassis:'Держит моторы, аккумуляторы и опорное колесо.',topPlate:'На ней закреплены плата управления, макетная плата и дальномер.',standoffs:'Разделяют две площадки шасси и удерживают их на одной высоте.',fasteners:'Винты и гайки соединяют детали рамы.',caster:'Свободно поворачивается и поддерживает шасси при манёвре.',casterRiser:'Поднимает точку крепления опорного колеса.',motor:'Редуктор снижает скорость вращения двигателя и увеличивает крутящий момент.',motorMounts:'Удерживает моторы на одной оси.',wheel:'Диаметр колеса 65 мм. За один оборот робот проезжает около 20 см.',encoder:'Позволяет измерить поворот колеса и пройденное расстояние.',battery:'Питает приводы и электронику робота.',driver:'По командам контроллера меняет скорость и направление вращения моторов.',controller:'Выполняет программу, считывает показания датчиков и управляет моторами через драйвер.',breadboard:'Соединяет компоненты проводами без пайки.',servo:'Поворачивает механизм на заданный угол.',powerSwitch:'Включает и выключает питание робота.',auxSwitch:'Позволяет переключать режимы работы.',sensor:'Измеряет расстояние до препятствия по времени возврата ультразвукового импульса.',lineSensor:'Различает тёмную линию и светлое поле по отражённому свету.'};
let hq;
window.asaTTParts=()=>full?(hq??=decode(full,ambient)):null;
function decode(data,ao){
 let bytes=data;if(typeof data==="string"){const raw=atob(data);bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i)}
 const len=new DataView(bytes.buffer).getUint32(12,true),g=JSON.parse(new TextDecoder().decode(bytes.subarray(20,20+len))),amb=ao,parts=[];
 function attr(i){const a=g.accessors[i],v=g.bufferViews[a.bufferView],Type=({5121:Uint8Array,5123:Uint16Array,5126:Float32Array})[a.componentType];return new Type(bytes.buffer,28+len+(v.byteOffset||0)+(a.byteOffset||0),v.byteLength/Type.BYTES_PER_ELEMENT)}
 let ai=0;
 for(const n of g.nodes){
  if(n.mesh==null)continue;
  const p=g.meshes[n.mesh].primitives[0],a=p.attributes,ps=attr(a.POSITION),ns=attr(a.NORMAL),cs=attr(a.COLOR_0),idx=attr(p.indices),cnt=g.accessors[p.indices].count,base=n.matrix?.slice(12,15)||[0,0,0],verts=g.accessors[a.POSITION].count,st=g.bufferViews[g.accessors[a.COLOR_0].bufferView].byteStride||3;
  const albedo=new Float32Array(verts*3),plate=n.name==='chassis'||n.name==='topPlate',wheel=n.name.startsWith("wheel"),pcb=n.name==="controller",white=[225,230,232];
  for(let i=0;i<verts;i++){
   let aoFactor=.58+.42*Math.sqrt(amb[ai++]/255),lum=.28*cs[i*st]+.5*cs[i*st+1]+.22*cs[i*st+2];
   for(let k=0;k<3;k++){const j=i*3+k;ps[j]=(ps[j]+base[k])*1000;let v=cs[i*st+k];if(pcb&&k>0&&v>60)v*=1.24;if(wheel&&lum<60)v+=12;if(plate)v=white[k];
    albedo[j]=max(5,(v+(v-lum)*.055)*aoFactor)
   }
  }
  const pos=g.accessors[a.POSITION],box=new Float32Array(6);
  for(let k=0;k<3;k++){
   box[k]=(pos.min[k]+base[k])*1000-.001;
   box[k+3]=(pos.max[k]+base[k])*1000+.001
  }
  // Two boards use a small number of two-sided faces in the source GLB.
  parts.push({name:n.name,idx,cnt,ps,ns,c:albedo,o:offsets[n.name],box,chunks:null,delta:new Float32Array(3),
   twoSided:pcb||n.name==='lineSensor',skip:false})
 }
 return parts
}
const homeA=.795,homeP=.48,pi=Math.PI;
let a=homeA,p=homeP,z=1,s=0,ta=a,tp=p,tz=z,ts=s,offsetA=0,offsetP=0,hits,depth,buf,pixels,proj,hover='',pinned='',isGesture=false,spin=false,building=false,installed=3,fly=0,movePart=null,view=null;
const tasks=['controller','breadboard','sensor'],loc={controller:[-20,3,88],breadboard:[29,-2,91],sensor:[87,0,98],wheelLeft:[14,76,33],wheelRight:[14,-76,33]};
const dot=(x,y,z)=>{const {sn,co,si,ci,sc,ox,oy}=proj;return [ox+(-x*sn+y*co)*sc,oy+((x*co+y*sn)*si-z*ci)*sc]};
function aim(name){const v=loc[name],o=offsets[name];return dot(v[0]+s*o[0],v[1]+s*o[1],v[2]+s*o[2])}
let groundPose,groundKey='';
function ground(w,h,r){
 // The grid stays still when hovering over a component or changing the selection.
 const key=[w,h,r,a,p,z,s].join('/');
 if(groundKey===key)return;
 groundKey=key;
 mat??=surface.getContext('2d');
 const {sc,ox,oy,si,ci}=proj,mid=dot(0,0,0);
 const W=Math.round(w*r),H=Math.round(h*r);
 if(surface.width!==W||surface.height!==H){surface.width=W;surface.height=H}
 mat.setTransform(r,0,0,r,0,0);mat.clearRect(0,0,w,h);
 const seg=(x0,y0,x1,y1)=>{mat.moveTo(x0,y0);mat.lineTo(x1,y1)};
 for(let pass=0;pass<2;pass++){mat.beginPath();for(let k=-36;k<=36;k++){
  if((k%5===0)!==!!pass)continue;
  seg(...dot(k*12,-600,0),...dot(k*12,600,0));seg(...dot(-600,k*12,0),...dot(600,k*12,0))
 }
 mat.strokeStyle=pass?'rgba(8,127,164,.195)':'rgba(8,127,164,.104)';mat.lineWidth=pass?1:.8;mat.stroke()}
 mat.save();mat.globalCompositeOperation='destination-in';mat.translate(w*.5,h*.52);mat.scale(w*.53,h*.56);let mask=mat.createRadialGradient(0,0,.23,0,0,1);mask.addColorStop(0,'#000');mask.addColorStop(.62,'#000c');mask.addColorStop(1,'#0000');mat.fillStyle=mask;mat.fillRect(-3,-3,6,6);mat.restore();
 function shade(x,y,rx,ry,strength){
  mat.save();mat.translate(...dot(x,y,-s*19));mat.scale(sc,sc*max(si,.18));mat.rotate(pi/2+a);mat.scale(rx,ry);
  let g=mat.createRadialGradient(0,0,0,0,0,1);g.addColorStop(0,'rgba(11,53,88,'+strength+')');g.addColorStop(.51,'rgba(11,53,88,'+strength*.66+')');g.addColorStop(1,'rgba(11,53,88,0)');mat.fillStyle=g;mat.fillRect(-1,-1,2,2);mat.restore()
 }
 shade(-4,3,135,98,.27);shade(-10,0,109,72,.25);for(let k of [-1,1]){shade(14,(63+79*s)*k,38,23,.28);shade(14,(63+79*s)*k,19,15,.42)}shade(-82-40*s,0,20,14,.35);
 mat.beginPath();mat.ellipse(mid[0],mid[1],127*sc,127*sc*si,0,.17,pi-.17);mat.strokeStyle='#087fa485';mat.setLineDash([4,6]);mat.lineWidth=1;mat.stroke();mat.setLineDash([]);
 const u=127*sc;for(let k of [-1,1]){mat.beginPath();let x=mid[0]+k*u*Math.cos(.17),y=mid[1]+u*si*Math.sin(.17);mat.arc(x,y,2.8,0,2*pi);mat.fillStyle='#087fa4';mat.fill()}
}
function createGPU(){
 const layer=document.createElement('canvas');
 // Avoid the very slow path of software-emulated MSAA on unsupported devices.
 const gl=layer.getContext('webgl',{antialias:true,alpha:true,premultipliedAlpha:false,depth:true,failIfMajorPerformanceCaveat:true});
 if(!gl)return null;
 // Skip software WebGL on virtual desktops. No renderer information is stored.
 const debug=gl.getExtension('WEBGL_debug_renderer_info');
 if(debug&&/swiftshader|llvmpipe|softpipe|software rasterizer/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL))){
  gl.getExtension('WEBGL_lose_context')?.loseContext();return null
 }
 const shader=(type,code)=>{
  const sh=gl.createShader(type);gl.shaderSource(sh,code);gl.compileShader(sh);
  if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(sh));return sh
 };
 const program=gl.createProgram();
 gl.attachShader(program,shader(gl.VERTEX_SHADER,`
 attribute vec3 pos,n,col;
 uniform vec3 rightDir,downDir,frontDir,moveBy;
 uniform vec4 camera;
 uniform vec2 effects;
 varying vec3 color;
 void main(){
   vec3 v=pos+moveBy;
   gl_Position=vec4(camera.xy+vec2(dot(rightDir,v),dot(downDir,v))*camera.zw,-dot(frontDir,v)/600.,1.);
   float f=clamp(dot(frontDir,n),0.,1.),u=-dot(downDir,n),h=dot(rightDir,n);
   float l=.36*f+.72*u-.57*h;
   float k=.653+.39*max(l,0.)+.096*n.z+.07*max(h,0.);
   float spec=pow(max(0.,2.*l*f-.36),8.)*39.+pow(max(0.,h*.67+u*.47+f*.52),4.)*23.;
   vec3 c=col*k+vec3(spec)+vec3(11.,16.,21.)*pow(1.-f,4.)+vec3(0.,1.4,5.5);
   c=mix(c,vec3(229.,233.,236.),effects.y*step(.5,n.z));
   color=mix(c,vec3(8.,181.,247.),effects.x)/255.;
 }`));
 gl.attachShader(program,shader(gl.FRAGMENT_SHADER,`
 precision mediump float;
 varying vec3 color;
 void main(){gl_FragColor=vec4(color,1.);}`));
 gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
 const U=Object.fromEntries(['camera','moveBy','effects','rightDir','downDir','frontDir'].map(k=>[k,gl.getUniformLocation(program,k)]));
 const A=['pos','n','col'].map(k=>gl.getAttribLocation(program,k));
 const buffers=new WeakMap();
 function upload(array,type=gl.ARRAY_BUFFER){
  const b=gl.createBuffer();gl.bindBuffer(type,b);gl.bufferData(type,array,gl.STATIC_DRAW);return b
 }
 layer.setAttribute('aria-hidden','true');layer.style.pointerEvents='none';layer.className='gpuView';canvas.before(layer);
 const fallback=()=>{gpu=null;layer.remove();deck.classList.remove('has-model');invalidate()};
 layer.addEventListener('webglcontextlost',fallback,{once:true});
 const paint=()=>{
  const {W,H,sc,r,sn,co,si,ci,ox,oy,parts}=proj;
  if(layer.width!==W||layer.height!==H){layer.width=W;layer.height=H}
  gl.viewport(0,0,W,H);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);gl.useProgram(program);
  gl.uniform3f(U.rightDir,-sn,co,0);gl.uniform3f(U.downDir,co*si,sn*si,-ci);gl.uniform3f(U.frontDir,co*ci,sn*ci,si);
  gl.uniform4f(U.camera,2*ox*r/W-1,1-2*oy*r/H,2*sc*r/W,-2*sc*r/H);
  for(const m of parts){
   const index=tasks.indexOf(m.name);m.skip=building&&index>=installed;if(m.skip)continue;
   if(!buffers.has(m))buffers.set(m,[upload(m.ps),upload(m.ns),upload(m.c),upload(m.idx,gl.ELEMENT_ARRAY_BUFFER)]);
   const group=buffers.get(m);
   A.forEach((slot,i)=>{gl.bindBuffer(gl.ARRAY_BUFFER,group[i]);gl.enableVertexAttribArray(slot);gl.vertexAttribPointer(slot,3,gl.FLOAT,false,0,0)});
   gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,group[3]);
   const f=building&&index===installed-1&&index>=0?fly:0;
   const o=m.o;m.delta[0]=s*o[0];m.delta[1]=s*o[1];m.delta[2]=s*o[2]+f*90;gl.uniform3fv(U.moveBy,m.delta);
   if(m.twoSided)gl.disable(gl.CULL_FACE);else gl.enable(gl.CULL_FACE);
   gl.uniform2f(U.effects,(pinned||hover)===m.name?.26:0,m.name==='topPlate'?(building?(3-installed)*.25:min(.77,s)):0);
   gl.drawElements(gl.TRIANGLES,m.cnt,gl.UNSIGNED_SHORT,0)
  }
 };
 paint.dispose=()=>{
  layer.removeEventListener('webglcontextlost',fallback);
  layer.remove();gl.getExtension('WEBGL_lose_context')?.loseContext();
 };
 return paint
}
let gpu=null,gpuChecked=false;
// The camera is orthographic. Test a single world-space ray against the parts,
// then the small adjacent groups of faces intersected by that ray. No readPixels
// or reprojecting the full mesh on mousemove.
const stride=48;
function makeChunks({ps,idx,cnt}){
 const boxes=new Float32Array(Math.ceil(cnt/stride)*6);
 for(let i=0,b=0;i<cnt;i+=stride,b+=6){
  let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity;
  for(let n=i,end=min(i+stride,cnt);n<end;n++){
   const j=idx[n]*3,x=ps[j],y=ps[j+1],z=ps[j+2];
   x0=min(x,x0);y0=min(y,y0);z0=min(z,z0);x1=max(x,x1);y1=max(y,y1);z1=max(z,z1)
  }
  boxes[b]=x0;boxes[b+1]=y0;boxes[b+2]=z0;
  boxes[b+3]=x1;boxes[b+4]=y1;boxes[b+5]=z1
 }
 return boxes
}
function pickMesh(mx,my){
 const {sc,sn,co,si,ci,ox,oy,parts}=proj;
 const u=(mx-ox)/sc,v=(my-oy)/sc,X=-sn*u+co*si*v,Y=co*u+sn*si*v,Z=-ci*v;
 const dx=co*ci,dy=sn*ci,dz=si,ix=1/(dx||1e-12),iy=1/(dy||1e-12),iz=1/(dz||1e-12);
 let nearest=-Infinity,result='',x=0,y=0,z=0;
 function meets(box,k){
  const xa=(box[k]-x)*ix,xb=(box[k+3]-x)*ix,ya=(box[k+1]-y)*iy,yb=(box[k+4]-y)*iy,za=(box[k+2]-z)*iz,zb=(box[k+5]-z)*iz;
  return min(max(xa,xb),max(ya,yb),max(za,zb))>=max(nearest,min(xa,xb),min(ya,yb),min(za,zb))
 }
 for(const m of parts){
  if(m.skip)continue;
  const {ps,idx,cnt,delta}=m;
  x=X-delta[0];y=Y-delta[1];z=Z-delta[2];
  if(!meets(m.box,0))continue;
  const boxes=m.chunks??=makeChunks(m);
  for(let k=0,b=0;k<cnt;k+=stride,b+=6){
   if(!meets(boxes,b))continue;
   for(let i=k,end=min(k+stride,cnt);i<end;i+=3){
    const a=idx[i]*3,j=idx[i+1]*3,l=idx[i+2]*3,ax=ps[a],ay=ps[a+1],az=ps[a+2];
    const ex=ps[j]-ax,ey=ps[j+1]-ay,ez=ps[j+2]-az,fx=ps[l]-ax,fy=ps[l+1]-ay,fz=ps[l+2]-az;
    const px=dy*fz-dz*fy,py=dz*fx-dx*fz,pz=dx*fy-dy*fx,det=ex*px+ey*py+ez*pz;
    if(Math.abs(det)<1e-10)continue;
    const tx=x-ax,ty=y-ay,tz=z-az,alpha=(tx*px+ty*py+tz*pz)/det;
    if(alpha<0||alpha>1)continue;
    const qx=ty*ez-tz*ey,qy=tz*ex-tx*ez,qz=tx*ey-ty*ex,beta=(dx*qx+dy*qy+dz*qz)/det;
    if(beta<0||alpha+beta>1)continue;
    const depth=(fx*qx+fy*qy+fz*qz)/det;
    if(depth>nearest){nearest=depth;result=m.name}
   }
  }
 }
 return result
}

// Drop supersampling in measured steps while moving. At rest always restore
// the high quality view. Keep the CSS size and the actual mesh unchanged.
let quality=0,overBudget=0,underBudget=0,slowFrames=0;
function profile(delta){
 if(delta>28){
  underBudget=0;
  if(++overBudget>=4||delta>100){quality=min(2,quality+1);overBudget=0}
 }else if(delta<=19){
  overBudget=0;
  if(++underBudget>=100){quality=max(0,quality-1);underBudget=0}
 }
 // A number of virtualised browsers offer WebGL but rasterise it in software.
 // Switch only after sustained stalls, never on an isolated first-frame compile.
 if(gpu&&delta>110)slowFrames++;else slowFrames=0;
 if(slowFrames>=3){gpu.dispose();gpu=null;slowFrames=0}
}
function resolution(w,h,active){
 const dpr=clamp(devicePixelRatio||1,1,2.5);
 const target=gpu?max(dpr,1.4):max(min(2,dpr),1.55);
 const limit=gpu?3250000:1550000;
 const high=min(target,Math.sqrt(limit/(w*h)),(gpu?3200:1950)/max(w,h));
 if(!active)return high;
 const ratio=gpu?[target,max(1.15,dpr*.85),max(1,dpr*.64)]:[max(1.22,dpr*.76),max(1.1,dpr*.65),max(1,dpr*.55)];
 const budget=gpu?[2650000,1850000,1250000]:[850000,690000,570000];
 return min(high,ratio[quality],Math.sqrt(budget[quality]/(w*h)))
}
let xyz,rgb,fastSurface,stillSurface;
function softwareBuffer(W,H,fast){
 let obj=fast?fastSurface:stillSurface;
 if(obj?.pixels.width!==W||obj?.pixels.height!==H){
  obj={pixels:ctx.createImageData(W,H),depth:new Float32Array(W*H),hits:new Uint8Array(W*H)};
  if(fast)fastSurface=obj;else stillSurface=obj
 }
 return obj
}
function render(fast=false){
 const w=canvas.clientWidth,h=canvas.clientHeight;
 if(!w||!h||!full)return false;
 const parts=hq??=decode(full,ambient);
 if(!gpuChecked){gpuChecked=true;try{gpu=createGPU()}catch{gpu=null}}
 const r=resolution(w,h,fast),W=Math.round(w*r),H=Math.round(h*r);
 const sn=Math.sin(a),co=Math.cos(a),si=Math.sin(p),ci=Math.cos(p);
 const sc=min(w/(265+s*117),h/(207+s*122))*z,ox=w*.5,oy=h*.482+(48+s*16)*sc*ci;
 proj={sn,co,si,ci,sc,ox,oy,w,h,r,W,H,parts};
 // Coarse orientation bins are sufficient for the grid while dragging.
 if(!fast||!groundPose||groundPose.w!==w||groundPose.h!==h||Math.abs(groundPose.a-a)+Math.abs(groundPose.p-p)+Math.abs(groundPose.z-z)+Math.abs(groundPose.s-s)>.035){
  ground(w,h,min(1.3,devicePixelRatio||1));
  groundPose={w,h,a,p,z,s}
 }
 if(gpu){gpu();decorate();return true}
 if(!xyz){const count=max(...parts.map(m=>m.ps.length));xyz=new Float32Array(count);rgb=new Float32Array(count)}
 ctx??=canvas.getContext('2d');
 if(canvas.width!==W)canvas.width=W;
 if(canvas.height!==H)canvas.height=H;
 ({pixels,depth,hits}=softwareBuffer(W,H,fast));buf=pixels.data;
 depth.fill(-1e4);buf.fill(0);hits.fill(0);
 const cx=co*ci,cy=sn*ci,cz=si,sel=pinned||hover,scale=r*sc;
 for(let m=0;m<parts.length;m++){
  const {name,ps,ns,c,o,idx,cnt}=parts[m],order=tasks.indexOf(name);
  if(building&&order>=installed)continue;
  const hilite=sel===name?.26:0;
  const lift=(building||s>.1)&&name==="topPlate";const fx=building&&order>=0&&order===installed-1?fly:0;
  const sx=ox* r+(o[1]*co-o[0]*sn)*s*scale,sy=oy*r+((o[0]*co+o[1]*sn)*si-o[2]*ci)*s*scale-fx*h*r*.32,sz=((o[0]*co+o[1]*sn)*ci+o[2]*si)*s+fx*100;
  for(let i=0;i<ps.length;i+=3){
   const x=ps[i],y=ps[i+1],zz=ps[i+2],front=x*co+y*sn;
   xyz[i]=sx+(-x*sn+y*co)*scale;xyz[i+1]=sy+(front*si-zz*ci)*scale;xyz[i+2]=sz+front*ci+zz*si;
   let nx=ns[i],ny=ns[i+1],nz=ns[i+2],facing=clamp(nx*cx+ny*cy+nz*cz,0,1);
   let horizontal=ny*co-nx*sn,up=nz*ci-(nx*co+ny*sn)*si,light=.36*facing+.72*up-.57*horizontal;
   const rim=sq(sq(1-facing)),intensity=.653+.39*max(0,light)+.096*nz+.07*max(0,horizontal);
   let spec=sq(sq(sq(max(0,2*light*facing-.36))))*39+sq(sq(max(0,horizontal*.67+up*.47+facing*.52)))*23;
   let rd=c[i]*intensity+spec+rim*11,gn=c[i+1]*intensity+spec+rim*16+1.4,bl=c[i+2]*intensity+spec+rim*21+5.5;
   if(lift&&nz>.5){const mix=building?(3-installed)*.25:Math.min(.77,s);rd+=(229-rd)*mix;gn+=(233-gn)*mix;bl+=(236-bl)*mix}
   rgb[i]=rd*(1-hilite)+hilite*8;rgb[i+1]=gn*(1-hilite)+hilite*181;rgb[i+2]=bl*(1-hilite)+hilite*247;
  }
  raster(xyz,rgb,idx,cnt,W,H,m+1,parts[m].twoSided);
 }
 if(!fast){
  const n=Math.ceil(r*1.85),far=n*W;
  for(let iy=1;iy<H-1;iy++)for(let k=iy*W+1,end=k+W-2;k<end;k++){
   const d=depth[k];if(d<-9000)continue;
   const gap=d-min(depth[k-1],depth[k+1],depth[k-W],depth[k+W]);
   const seam=max(depth[k-1],depth[k+1],depth[k-W],depth[k+W])-d;
   let mult=gap>1.1?.52:gap>.64?.79:1;
   if(seam>1.35)mult*=.78;
   let oc=(depth[k-n]>d+2)+(depth[k+n]>d+2)+(iy>=n&&depth[k-far]>d+2)+(iy<H-n&&depth[k+far]>d+2);
   mult-=oc*.044;
   let j=k*4;buf[j]*=mult;buf[j+1]*=mult;buf[j+2]*=mult;
  }
 }
 ctx.putImageData(pixels,0,0);decorate();return true
}
function raster(pos,col,idx,cnt,W,H,id,twoSided){
 const pixels=buf,zbuf=depth,ids=hits;
 for(let i=0;i<cnt;i+=3){
 const a=idx[i]*3,b=idx[i+1]*3,c=idx[i+2]*3,ax=pos[a],ay=pos[a+1],bx=pos[b],by=pos[b+1],cx=pos[c],cy=pos[c+1],u=bx-ax,v=by-ay,f=cx-ax,g=cy-ay,det=u*g-v*f;
 if(twoSided?Math.abs(det)<.022:det>-.022)continue;
 let x0=max(0,Math.ceil(min(ax,bx,cx))),x1=min(W-1,Math.floor(max(ax,bx,cx))),y0=max(0,Math.ceil(min(ay,by,cy))),y1=min(H-1,Math.floor(max(ay,by,cy)));
 if(x0>x1||y0>y1)continue;
 const db=g/det,dc=-v/det;
 // A narrow diagonal edge of the chassis can span a rectangle of hundreds
 // of thousands of pixels. Clip the scanlines to its two active edges.
 const clip=(x1-x0)*(y1-y0)>120;
 let tx=ax,ty=ay,mx=bx,my=by,lx=cx,ly=cy;
 if(clip){
  let sx,sy;
  if(ty>my){sx=mx;sy=my;mx=tx;my=ty;tx=sx;ty=sy}
  if(my>ly){sx=lx;sy=ly;lx=mx;ly=my;mx=sx;my=sy}
  if(ty>my){sx=mx;sy=my;mx=tx;my=ty;tx=sx;ty=sy}
 }
 const long=clip?(lx-tx)/(ly-ty):0,upper=clip&&my>ty?(mx-tx)/(my-ty):0,lower=clip&&ly>my?(lx-mx)/(ly-my):0;
 for(let y=y0;y<=y1;y++){
 let start=x0,end=x1;
 if(clip){
  const t=tx+(y-ty)*long,m=y<my?tx+(y-ty)*upper:mx+(y-my)*lower;
  start=max(start,Math.floor(min(t,m)));end=min(end,Math.ceil(max(t,m)))
 }
 let wb=((start-ax)*g-(y-ay)*f)/det,wc=((y-ay)*u-(start-ax)*v)/det;
 for(let x=start,k=y*W+start;x<=end;x++,k++,wb+=db,wc+=dc){
 let wa=1-wb-wc;if(wa<-.00015||wb<-.00015||wc<-.00015)continue;
 let d=wa*pos[a+2]+wb*pos[b+2]+wc*pos[c+2];if(d<zbuf[k])continue;
 zbuf[k]=d;ids[k]=id;let j=k*4;
 pixels[j]=wa*col[a]+wb*col[b]+wc*col[c];
 pixels[j+1]=wa*col[a+1]+wb*col[b+1]+wc*col[c+1];
 pixels[j+2]=wa*col[a+2]+wb*col[b+2]+wc*col[c+2];pixels[j+3]=255;
 }
 }
 }
}

// browser
const labels=[...deck.querySelectorAll('.call')],lines=[...deck.querySelectorAll('.leader')],plane=q('.leaders'),axes=[...deck.querySelectorAll('.axis')],lens=q('#inspect'),card=q('#popover'),target=q('#mount'),scatter=q('#split'),motion=matchMedia('(prefers-reduced-motion:reduce)');
function decorate(){
 const {w,h,sc}=proj;
 const active=!building&&!pinned&&s<.18&&z<1.16&&!spin&&!isGesture;
 plane.style.visibility=active?'inherit':'hidden';
 for(let i=0;i<labels.length;i++){
  const label=labels[i],pt=aim(label.dataset.name),show=active&&pt[1]>0&&pt[1]<h&&pt[0]>0&&pt[0]<w&&Math.cos(a-homeA)>.27;
  label.hidden=!show;lines[i].style.display=show?'':'none';if(!show)continue;
  const x=label.offsetLeft+label.offsetWidth*(i===0?.69:.29),y=label.offsetTop+label.offsetHeight*.86;
  let [u,v]=pt;
  lines[i].firstElementChild.setAttribute('d','M'+x+' '+y+' L'+(x+(u-x)*.17)+' '+(v-.46*(v-y))+' L'+u+' '+v);
  lines[i].lastElementChild.setAttribute('transform','translate('+u+' '+v+')')
 }
 const origin=dot(0,0,0);
 axes.forEach((node,i)=>{let end=dot(+(i===0),+(i===1),+(i===2)),x=(end[0]-origin[0])*23/sc,y=(end[1]-origin[1])*23/sc;node.firstElementChild.setAttribute('d','M0 0L'+x+' '+y);node.lastElementChild.setAttribute('transform','translate('+x*1.43+' '+y*1.43+')')});
 if(building&&installed<3){let pos=aim(tasks[installed]);target.style.left=pos[0]+'px';target.style.top=pos[1]+'px'}
}
function partAt(e){
 if(!proj)return '';
 const r=canvas.getBoundingClientRect();
 if(!r.width||!r.height)return '';
 const x=(e.clientX-r.left)/r.width,y=(e.clientY-r.top)/r.height;
 if(x<0||x>=1||y<0||y>=1)return '';
 if(gpu)return pickMesh(x*proj.w,y*proj.h);
 if(!hits)return '';
 return proj.parts[hits[Math.floor(y*proj.H)*proj.W+Math.floor(x*proj.W)]-1]?.name||''
}
let direction=1;
const invert=q('#invert');
try{if(localStorage.getItem('asa-tt-reverse')==='true')direction=-1}catch{}
function showDir(){invert.setAttribute('aria-pressed',String(direction<0));invert.title=direction<0?'Вернуть обычное вращение':'Изменить направление вращения'}
showDir();
invert.onclick=()=>{direction=-direction;showDir();try{localStorage.setItem('asa-tt-reverse',String(direction<0))}catch{}};
let manual=false,req=0,last=0,drag=null,live=false,continuous=false;
let hoverReq=0,pendingPoint=null,ready=false;
function visible(){
 return live&&!document.hidden&&!deck.hidden&&!hero.classList.contains('previewing')&&!hero.classList.contains('editing')
}
function update(now){
 req=0;
 if(!visible()||!full)return;
 const dt=clamp(now-last,10,105);
 if(continuous&&last)profile(now-last);
 last=now;
 if(spin)ta+=dt*.00052;
 const k=motion.matches||isGesture?1:1-Math.exp(-dt/75),k2=motion.matches?1:1-Math.exp(-dt/155);
 a+=(ta+offsetA-a)*k;p+=(tp+offsetP-p)*k;z+=(tz-z)*k;s+=(ts-s)*k2;fly*=1-k;
 const more=spin||Math.abs(ta+offsetA-a)+Math.abs(tp+offsetP-p)+Math.abs(tz-z)+Math.abs(ts-s)+fly>.006;
 if(!more){a=ta+offsetA;p=tp+offsetP;z=tz;s=ts;fly=0}
 continuous=more||isGesture;
 if(render(continuous)){
  if(!ready||!deck.classList.contains('has-model')){
   deck.classList.add('has-model');deck.removeAttribute('aria-busy');
   if(!ready){ready=true;performance.mark?.('tt-first-frame');document.dispatchEvent(new Event('tt-first-frame'))}
  }
  if(more&&!req)req=requestAnimationFrame(update)
 }
}
function invalidate(){if(!req&&full&&visible())req=requestAnimationFrame(update)}
function clearHover(){
 pendingPoint=null;
 if(hoverReq){cancelAnimationFrame(hoverReq);hoverReq=0}
}
function hoverFrame(){
 hoverReq=0;
 const e=pendingPoint;pendingPoint=null;
 if(!e||drag||spin||building||pinned||!visible())return;
 // The idle tilt and part hit-test share a single sample per frame.
 if(!manual&&!motion.matches){
  const b=deck.getBoundingClientRect();
  if(b.width&&b.height){
   const oa=-clamp((e.clientX-b.left)/b.width-.5,-.67,.6)*.18*direction,op=-clamp(.5-(e.clientY-b.top)/b.height,-.5,.5)*.12*direction;
   if(Math.abs(oa-offsetA)+Math.abs(op-offsetP)>.001){offsetA=oa;offsetP=op;invalidate()}
  }
 }
 if(e.target===canvas)hint(e,partAt(e))
}
function auto(v){
 spin=v;
 const b=q('#orbit');
 b.setAttribute('aria-pressed',String(spin));
 b.title=spin?'Остановить вращение':'Автоматическое вращение';
 const label=b.querySelector('span');
 if(label)label.textContent=spin?'Остановить':'Вращать';
 if(spin){deck.classList.add('engaged');clearHover();hover='';lens.hidden=true}
 invalidate()
}
function hint(e,name){
 if(hover!==name){hover=name;invalidate()}
 lens.hidden=!name||!!pinned||!!drag||building||e.pointerType!=='mouse';
 if(!lens.hidden){
  const r=deck.getBoundingClientRect(),w=deck.clientWidth,h=deck.clientHeight;
  if(lens.textContent!==names[name])lens.textContent=names[name];
  lens.style.left=clamp((e.clientX-r.left)*w/r.width+16,4,w-lens.offsetWidth-4)+'px';
  lens.style.top=clamp((e.clientY-r.top)*h/r.height+17,9,h-lens.offsetHeight-10)+'px'
 }
}
function pick(name){
 pinned=name;hover='';lens.hidden=true;card.hidden=!name;
 if(name){
  auto(false);q('#popover strong').textContent=names[name];q('#popover p').textContent=explain[name]||explain[/Encoder/.test(name)?'encoder':name.startsWith('wheel')?'wheel':'motor'];
  const guide=q('#part-action'),wheel=/^wheel(Left|Right)$/.test(name);
  guide.hidden=!wheel&&name!=='controller'&&name!=='sensor';
  if(!guide.hidden){
    guide.textContent=wheel?'Изменить колесо в CAD':name==='controller'?'Собрать схему':'Проверить дальномер';
    if(wheel){const mm=window.asaWheel||65;q('#popover p').textContent='Диаметр на полигоне — '+mm+' мм. За оборот робот проедет '+(mm*Math.PI/10).toFixed(1).replace('.',',')+' см.'}
    guide.onclick=()=>{pick('');if(deck.classList.contains('maxed'))q('#stageMax').click();
      if(name==='sensor'){
       const test=()=>document.querySelectorAll('.case-tabs button')[4]?.click();
       if(window.asaGo)window.asaGo('story').then(test);
       else{location.hash='story';test()}
       return
      }
      const scene=wheel?'cad':'electro';
      const select=()=>{if(wheel)q('#demo-cad')?.dispatchEvent(new Event('select-wheel'))};
      if(window.asaGo)window.asaGo(scene).then(select);
      else{document.dispatchEvent(new CustomEvent('open-lab',{detail:scene}));select()}
    }
  }
  q('#pop-close').focus({preventScroll:true})
 }
 invalidate()
}
q('#pop-close').onclick=()=>pick('');
labels.forEach(btn=>{btn.onpointerenter=e=>{hover=btn.dataset.name;invalidate()};btn.onpointerleave=()=>{hover='';invalidate()};btn.onclick=()=>pick(btn.dataset.name)});
const hero=q('#top');
hero.addEventListener('pointermove',e=>{
 if(spin||pinned||building||drag||e.pointerType!=='mouse'||!visible())return;
 if(e.target!==canvas&&(manual||motion.matches))return;
 pendingPoint=e;
 if(!hoverReq)hoverReq=requestAnimationFrame(hoverFrame)
},{passive:true});
hero.onpointerleave=()=>{clearHover();if(!drag){offsetA=offsetP=0;invalidate()}};
canvas.onpointerdown=e=>{
 if(e.button!==0||movePart)return;
 // A vertical touch scroll over the poster is not a request for 3D.
 if(e.pointerType!=='touch')requestModel();
 clearHover();auto(false);canvas.setPointerCapture(e.pointerId);
 drag={x:e.clientX,y:e.clientY,angle:a,pitch:p,id:e.pointerId,moved:false};offsetA=offsetP=0;
 ta=a;tp=p;hint(e,'')
};
canvas.onpointermove=e=>{
 if(!drag)return;
 if(e.pointerId!==drag.id)return;
 if(Math.hypot(e.clientX-drag.x,e.clientY-drag.y)>3)drag.moved=true;
 if(!drag.moved)return;
 if(!isGesture){requestModel();deck.classList.add('engaged')}
 manual=true;isGesture=true;
 if(pinned)pick('');
 ta=drag.angle-(e.clientX-drag.x)*.0065*direction;tp=clamp(drag.pitch+(e.pointerType==='touch'&&!deck.classList.contains('maxed')?0:e.clientY-drag.y)*.0055*direction,.12,1.51);
 invalidate()
};
canvas.onpointerleave=e=>{clearHover();hint(e,'')};
function endDrag(e){if(!drag||e.pointerId!==drag.id)return;if(e.type==='pointerup'&&Math.hypot(e.clientX-drag.x,e.clientY-drag.y)>3)canvas.onpointermove(e);
 const curr=drag;drag=null;isGesture=false;if(!curr.moved&&e.type==='pointerup'&&!building){const key=partAt(e);pick(pinned===key?'':key)}invalidate()}
canvas.onpointercancel=canvas.onpointerup=canvas.onlostpointercapture=endDrag;
canvas.onkeydown=e=>{
 if(!['ArrowRight','ArrowLeft','ArrowUp','ArrowDown','+','-','Home','Enter',' '].includes(e.key))return;
 e.preventDefault();requestModel();deck.classList.add('engaged');auto(false);offsetA=offsetP=0;
 if(e.key==='Home')reset();else if(e.key===' '||e.key==='Enter'){if(building)place();else explode()}
 else if(e.key==='+'||e.key==='-')zoom(e.key==='+'?.16:-.16);
 else {manual=true;ta+=direction*(e.key==='ArrowLeft'?.16:e.key==='ArrowRight'?-.16:0);tp=clamp(tp+direction*(e.key==='ArrowUp'?-.14:e.key==='ArrowDown'?.14:0),.12,1.51)}
 invalidate()
};
function zoom(d){tz=clamp(tz+d,.65,1.63);q('#closer').disabled=tz>=1.625;q('#further').disabled=tz<.66;invalidate()}
function spreadLabel(){scatter.setAttribute('aria-pressed',!!ts);q('#split span').textContent=ts?'Соединить':'Разобрать'}
function explode(){if(building)return;deck.classList.add('engaged');pick('');auto(false);ts=ts?0:1;tz=1;zoom(0);spreadLabel()}
function reset(){manual=false;pick('');auto(false);ts=offsetA=offsetP=0;ta=homeA+2*pi*Math.round((a-homeA)/(2*pi));tp=homeP;tz=1;zoom(0);spreadLabel();invalidate()}
scatter.onclick=explode;
q('#orbit').onclick=()=>{if(pinned)pick('');offsetA=offsetP=0;auto(!spin)};
q('#closer').onclick=()=>zoom(.19);q('#further').onclick=()=>zoom(-.19);
q('#homeView').onclick=reset;
q('#stageMax').onclick=()=>{
 const v=deck.classList.toggle('maxed');q('#stageMax').setAttribute('aria-pressed',v);q('#stageMax').title=v?'Свернуть':'Во весь экран';q('#stageMax').setAttribute('aria-label',q('#stageMax').title);q('#bigExit').hidden=!v;
 deck.setAttribute('role',v?'dialog':'group');
 if(v)deck.setAttribute('aria-modal','true');else deck.removeAttribute('aria-modal');
 (v?canvas:q('#stageMax')).focus({preventScroll:true});invalidate()
};
q('#bigExit').onclick=()=>q('#stageMax').click();
const assembly=q('#buildUI'),parts=[...assembly.querySelectorAll('.buildPart')],notice=q('#instruct');
function instructions(){
 const done=installed===3;
 notice.textContent=done?'Все детали на месте. Теперь проверь, как робот выполняет программу.':'Перетащи деталь на метку или нажми на неё, чтобы установить.';
 q('#buildCount').textContent=done?'Готово':(installed+1)+' из 3';
 q('#buildTitle').textContent=done?'Робот собран!':['Установи контроллер','Добавь макетную плату','Закрепи дальномер'][installed];
 q('#goRoute').hidden=!done;q('#retryBuild').hidden=!done;
 parts.forEach((el,i)=>{el.classList.toggle('fixed',i<installed);el.disabled=i!==installed;el.setAttribute('aria-current',String(i===installed))});
 target.hidden=!building||done;target.setAttribute('aria-label',done?'Сборка завершена':'Установить '+names[tasks[installed]]);
 invalidate()
}
window.getTTBuild=()=>building?installed:null;
function buildChanged(){
 document.dispatchEvent(new CustomEvent('tt-build-change',{detail:window.getTTBuild()}))
}
window.restoreTTBuild=step=>{
 if(step===null){if(building)assemble(false);return true}
 if(!Number.isInteger(step)||step<0||step>tasks.length)return false;
 assemble(true,step);return true
};
function assemble(v,step=0){
 if(deck.classList.contains('maxed'))q('#stageMax').click();
 if(movePart){movePart.pic.remove();movePart=null;target.classList.remove('over')}
 building=v;installed=v?step:3;fly=0;reset();hero.classList.toggle('building',v);
 assembly.hidden=!v;q('#welcome').hidden=v;q('#stageMax').hidden=q('#orbit').hidden=scatter.hidden=v;
 if(v){
  requestModel();
  for(const img of assembly.querySelectorAll('img[data-src]')){
   if(!img.getAttribute('src'))img.src=img.dataset.src
  }
  if(installed!==3){tp=.70;tz=.92}
  instructions();(parts[installed]||q('#goRoute')).focus({preventScroll:true})
 }else{target.hidden=true;q('#build').focus({preventScroll:true})}
 if(v&&matchMedia('(max-width:820px)').matches)hero.scrollIntoView({block:'start',behavior:motion.matches?'instant':'smooth'});
 buildChanged()
}
function place(){
 if(!building||installed>=3)return;
 const advance=document.activeElement===parts[installed]||document.activeElement===target;
 installed++;fly=motion.matches?0:1;
 instructions();if(installed===3){tp=homeP;tz=1;ta=homeA+2*pi*Math.round((a-homeA)/(2*pi))}
 if(advance)(parts[installed]||q('#goRoute')).focus({preventScroll:true});
 buildChanged()
}
q('#build').onclick=()=>assemble(true);q('#buildCancel').onclick=()=>assemble(false);q('#retryBuild').onclick=()=>assemble(true);
target.onclick=place;
parts.forEach((el,i)=>{
 el.onclick=e=>{if(e.detail===0&&i===installed)place()};
 el.onpointerdown=e=>{
 if(e.button!==0||i!==installed)return;
 el.setPointerCapture(e.pointerId);
 const pic=el.querySelector('img').cloneNode();pic.className='ghost';document.body.append(pic);
 movePart={id:e.pointerId,x:e.clientX,y:e.clientY,pic,moved:false};el.onpointermove(e)
 };
 el.onpointermove=e=>{
  if(!movePart||e.pointerId!==movePart.id)return;
  const b=target.getBoundingClientRect();
  movePart.moved||=Math.hypot(e.clientX-movePart.x,e.clientY-movePart.y)>5;
  movePart.inside=Math.hypot(e.clientX-b.x-b.width/2,e.clientY-b.y-b.height/2)<Math.max(62,canvas.clientWidth*.14);
  target.classList.toggle('over',movePart.inside);movePart.pic.style.transform='translate('+e.clientX+'px,'+e.clientY+'px) translate(-50%,-50%)';
 };
 el.onpointerup=el.onpointercancel=el.onlostpointercapture=e=>{
  if(!movePart||movePart.id!==e.pointerId)return;
  target.classList.remove('over');const m=movePart;m.pic.remove();movePart=null;
  if(e.type!=='pointerup'||i!==installed)return;
  if(m.inside||!m.moved)place();else notice.textContent='Поднеси деталь к синей метке на шасси и отпусти.'
 }
});
document.addEventListener('keydown',e=>{
 if(!visible()||q('dialog[open]'))return;
 if(e.key==='Escape'){
  if(pinned){pick('');canvas.focus({preventScroll:true})}
  else if(deck.classList.contains('maxed'))q('#stageMax').click();
  else if(building)assemble(false)
 }
 if(e.key==='Tab'&&deck.classList.contains('maxed')){
  const nodes=[...deck.querySelectorAll('button:not(:disabled),[tabindex="0"]')].filter(node=>node.getClientRects().length);
  const first=nodes[0],last=nodes[nodes.length-1];
  if(document.activeElement===(e.shiftKey?first:last)){
   e.preventDefault();(e.shiftKey?last:first)?.focus()
  }
 }
});
let requesting=false,failed=false,modelRequested=false;
const connection=navigator.connection;
function requestModel(){
 if(modelRequested)return;
 modelRequested=true;
 window.loadTT()
}
// A click includes a touch tap and button activation by assistive technology.
deck.addEventListener('click',requestModel);
const message=document.createElement('button');
message.type='button';message.className='loadTT btn';message.hidden=true;
if(!full)deck.append(message);
window.loadTT=source=>{
 // The wide driving field also uses this mesh, even when the hero is hidden.
 // Share its in-flight request and decoded parts, but never render a hidden hero.
 const field=source==='track';
 if(requesting||failed||document.hidden||(!field&&!visible()))return;
 if(full){invalidate();return}
 if(!field&&!modelRequested&&(connection?.saveData||['slow-2g','2g','3g'].includes(connection?.effectiveType)))return;
 requesting=true;if(!field)deck.setAttribute('aria-busy','true');
 message.hidden=true;
 window.asaGeometry().then(async res=>{
  if(!res.ok)throw Error('GLB');
  const raw=await res.arrayBuffer(),view=new DataView(raw),len=view.getUint32(8,true);
  if(view.getUint32(0,true)!==0x46546c67||len<28||len>raw.byteLength)throw Error('GLB');
  // The archive contains an unchanged GLB followed by ambient occlusion.
  // Use views into the same buffer instead of copying the model via Response.
  if(len<raw.byteLength)ambient=new Uint8Array(raw,len);
  else{
   const ao=await fetch('tt-ao.bin');if(!ao.ok)throw Error('AO');
   ambient=new Uint8Array(await ao.arrayBuffer())
  }
  full=new Uint8Array(raw,0,len);hq=decode(full,ambient);requesting=false;message.remove();
  if(!visible())deck.removeAttribute('aria-busy');
  document.dispatchEvent(new Event('tt-model-ready'));invalidate()
 }).catch(()=>{
  full=null;requesting=false;failed=true;deck.removeAttribute('aria-busy');
  message.textContent='Повторить загрузку модели';message.hidden=false
 })
};
message.onclick=()=>{failed=false;window.loadTT()};
function watch(){
 if(visible()){window.loadTT();return}
 if(req)cancelAnimationFrame(req);
 clearHover();req=0;continuous=false;last=0;slowFrames=0;
 if(spin)auto(false);
 if(hover){hover='';lens.hidden=true}
}
document.addEventListener('visibilitychange',watch);
connection?.addEventListener?.('change',watch);
const visibilityObserver=new MutationObserver(watch);
visibilityObserver.observe(deck,{attributes:true,attributeFilter:['hidden']});
visibilityObserver.observe(hero,{attributes:true,attributeFilter:['class','data-scene']});
if('ResizeObserver' in window)new ResizeObserver(invalidate).observe(deck);
else window.addEventListener('resize',invalidate);
if('IntersectionObserver' in window){
 new IntersectionObserver(([entry])=>{live=entry.isIntersecting;watch()}).observe(deck)
}else{live=true;queueMicrotask(watch)}
})();

;
(()=>{
'use strict';
const q=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)],tabs=all('.mod'),hero=q('#top'),dock=q('.dock'),stage=q('#stage'),vault=q('#vault'),labs=q('#labs'),cycle=q('#cycle'),preview=q('#autoCard'),mobile=matchMedia('(max-width: 900px)'),compact=matchMedia('(max-width:740px) and (max-height:770px)'),reduced=matchMedia('(prefers-reduced-motion: reduce)');
const compare=!!window.frameElement?.hasAttribute('data-asa-compare'),liveDraft='asa.flow.pending.v1',resume='asa.flow.autosave.v3';
const names={robot:'Робототехника',track:'Полигон TT',electro:'Электроника',code:'Программирование',cad:'3D и CAD',ai:'Нейросети',games:'Игры'};
const modules={track:'field',electro:'electronics',code:'code',cad:'cad',ai:'ai',games:'games'};
const copy={
 track:['Объедь конус','Передвинь жёлтую точку и запусти робота. Сравни время заезда с разными колёсами.'],
 electro:['Зажги зелёный','Соедини D8 с резистором. Измени время сигнала или посмотри код для Arduino.'],
 code:['Узор из кода','Измени угол поворота всего на два градуса. Сравни рисунки или открой редактор.'],
 cad:['Создай деталь','Измени размер колеса и испытай его на полигоне. Скачай STL для 3D-печати.'],
 ai:['От идеи к эскизу','Выбери пример, измени запрос и открой его в чате ASA Lab.'],
 games:['Мат в один ход','Найди решающий ход за белых.']};
const actions=[
 ['Запусти робота, собери схему или напиши свою игру. Всё в одном окне браузера.','Запустить робота'],
 ['Подключи зелёный светодиод к Arduino и настрой свой светофор.','Собрать светофор'],
 ['Напиши программу, которая рисует. Измени всего два градуса и сравни узоры.','Нарисовать узор'],
 ['Спроектируй колесо, испытай его на роботе и скачай модель для печати.','Создать колесо'],
 ['Придумай, как будет выглядеть твой робот. Подготовь запрос для ИИ.','Открыть ИИ-студию'],
 ['Белые начинают и ставят мат за один ход. Какой фигурой ты пойдёшь?','Поставить мат']
];
const hashes=['chess','checkers','schulte','reaction','memory'],sections={story:'story',projects:'projects',tour:'gallery',about:'about'};
const panel=k=>q('#demo-'+(k==='track'?'robot':k)),fire=(h,e,v)=>h.dispatchEvent(new CustomEvent(e,{detail:v}));
const storage='asa.create.drafts.v2',projects={track:'Маршрут TT',code:'Программа',electro:'Arduino Uno',cad:'3D-модель',ai:'ИИ-студия',games:'Шахматы',assembly:'Сборка TT'};
let current='robot',game=0,loading=false,ticket=0,index=0,prev='robot',seenTrack=false,visible=false,auto=!reduced.matches&&!location.hash&&!compare,timer,hold=false,until=0,left=12000,toastID,dirty=false,writing;
const read=(store,k)=>{try{return JSON.parse(window[store].getItem(k))}catch{return null}};
window.asaNear(q('img[data-near]'));
let initialState='',changed=false;
function signal(action,lab=current,source='manual'){
 if(compare)return;
 window.dispatchEvent(new CustomEvent('asa:guest',{detail:{action,lab,source}}))
}
document.addEventListener('game-result',()=>{if(current==='games')signal('result')});
function toast(msg){const el=q('#toast');clearTimeout(toastID);el.textContent=msg;el.hidden=false;toastID=setTimeout(()=>el.hidden=true,3600)}
function menu(v){q('#navigation').classList.toggle('open',v);q('#menu').setAttribute('aria-expanded',v)}
function dirs(v){q('#dirList').hidden=!v;q('#dirs').setAttribute('aria-expanded',v)}
function mobileLabs(v){labs.classList.toggle('opened',v);q('#currentLab').setAttribute('aria-expanded',v);q('#allMobile').setAttribute('aria-expanded',v)}
function focus(e){e?.focus({preventScroll:true})}
function full(v){dock.classList.toggle('maxed',v);focus(q(v?'#exitMax':'#more'))}
function isolate(){
 const main=dock.classList.contains('maxed')?dock:stage.classList.contains('maxed')?stage:null;
 for(const el of all('body>header,main>:not(#top),.leadRow>*'))el.inert=!!main&&main!==el
}
new MutationObserver(isolate).observe(stage,{attributeFilter:['class']});new MutationObserver(isolate).observe(dock,{attributeFilter:['class']});
q('#menu').onclick=()=>menu(!q('#navigation').classList.contains('open'));q('#dirs').onclick=()=>dirs(q('#dirList').hidden);
function sizes(){
 mobileLabs(false);q('#currentLab').disabled=!mobile.matches;q('#allMobile').hidden=!compact.matches||current!=='robot';
 if(current!=='robot')task()
}
sizes();mobile.addEventListener('change',sizes);compact.addEventListener('change',sizes);
for(const id of ['currentLab','allMobile'])q('#'+id).onclick=()=>mobileLabs(!labs.classList.contains('opened'));
q('#more').onclick=()=>full(true);q('#exitMax').onclick=()=>full(false);
document.addEventListener('keydown',e=>{
 if(e.key!=='Escape'||q('dialog[open]'))return;
 if(dock.classList.contains('maxed'))full(false);
 if(labs.classList.contains('opened'))focus(current==='robot'?q('#allMobile'):q('#currentLab'));
 mobileLabs(false);menu(false);dirs(false)
});
function highlight(i){tabs.forEach((b,j)=>b.setAttribute('aria-pressed',i===j))}
let token=0;
async function slide(i){
 const t=++token;const k=tabs[i].dataset.lab;
 if(i){try{await window.asaMount('previews')}catch{stop();return}}
 if(t!==token||current!=='robot')return;
 index=i;highlight(i);hero.dataset.scene=k;hero.classList.toggle('previewing',i!==0);
 stage.hidden=i!==0;preview.hidden=i===0;
 q('#start').hidden=q('#build').hidden=i!==0;q('#previewGo').hidden=i===0;
 q('#domain').textContent=names[k];q('#pitch').textContent=actions[i][0];q('#previewGo').textContent=actions[i][1];
 q('#allMobile span').textContent=i?names[k]+' · Все мастерские':'Все мастерские';
 preview.replaceChildren();
 if(i){window.asaScene(k,preview);preview.setAttribute('aria-label',actions[i][1])}
 else window.loadTT?.()
}
function schedule(){
 clearTimeout(timer);const run=auto&&visible&&!hold&&current==='robot'&&!document.hidden&&!q('dialog[open]')&&!hero.classList.contains('building');
 if(until){left=Math.max(1,until-performance.now());until=0}
 cycle.title=auto?'Пауза автопоказа':'Включить автопоказ';cycle.setAttribute('aria-label',cycle.title);cycle.setAttribute('aria-pressed',auto);cycle.querySelector('use').setAttribute('href',auto?'#i-pause':'#i-play');
 labs.classList.toggle('timing',auto);labs.classList.toggle('paused',!run);
 if(run){until=performance.now()+left;timer=setTimeout(async()=>{until=0;left=12000;await slide((index+1)%tabs.length);schedule()},left)}
}
function stop(){auto=false;token++;until=0;left=12000;schedule()}
const pause=e=>{if(!cycle.contains(e.target)){stop();if(e.isTrusted&&current!=='robot'&&e.type!=='focusin')mark()}};
for(const ev of ['pointerdown','keydown','input','focusin'])hero.addEventListener(ev,pause,true);
for(const item of [stage,preview,q('#controls'),labs]){
 item.addEventListener('pointerenter',e=>{if(e.pointerType==='mouse'){hold=true;schedule()}});
 item.addEventListener('pointerleave',e=>{if(e.pointerType==='mouse'){hold=false;schedule()}})
}
cycle.onclick=async()=>{auto=!auto;if(auto){hold=false;left=12000;await slide((index+1)%tabs.length)}schedule()};
q('#previewGo').onclick=preview.onclick=()=>open(tabs[index].dataset.lab);
new IntersectionObserver(([e])=>{visible=e.isIntersecting&&e.intersectionRatio>.3;schedule()},{threshold:[0,.3]}).observe(hero);
document.addEventListener('visibilitychange',()=>{schedule();if(document.hidden)remember()});reduced.addEventListener('change',stop);
function address(key){if(location.hash!=='#'+key)history.pushState(null,'','#'+key)}
function task(){
 if(current==='robot')return;
 const g=q('#demo-ai').dataset.guidance;
 let [title,note]=copy[current];
 if(current==='ai'&&g==='true'){title='Разберём схему';note='Подсказка учитывает подключение D8 и параметры светофора.'}
 if(current==='ai'&&g==='wheel'){title='Как едет TT?';note='Проверь, как диаметр колеса меняет путь за один оборот.'}
 if(current==='electro'&&q('.elab.is-wired')){title='Цепь замкнута!';note='Настрой длительность сигнала. Скачай программу для Arduino Uno.'}
 q('#task h2').textContent=title;q('#task p').textContent=note;
 q('#saveMax').hidden=q('#save').hidden=current==='games'&&game>1;
 q('#maxTitle').textContent=q('#currentLab span').textContent=current==='games'?['Шахматы','Шашки','Таблица Шульте','Реакция','Память'][game]:names[current];
 const last=q('#lastLab');last.hidden=prev==='robot'||prev===current||mobile.matches;last.textContent=prev==='track'?'К полигону':prev==='cad'?'К детали':prev==='electro'?'К схеме':'К предыдущей работе'
}
q('#lastLab').onclick=()=>open(prev);
panel('ai').addEventListener('ai-change',()=>{if(current==='ai')task()});
panel('games').addEventListener('game-change',e=>{
 game=e.detail.mode;copy.games=[['Шахматная задача','Русские шашки','Таблица Шульте','Проверь реакцию','Запомни число'][game],['Ходи за белых. Найди мат или начни партию с компьютером.','Выбери шашку и сделай ход. При возможности взятие обязательно.',e.detail.pitch,e.detail.pitch,e.detail.pitch][game]];
 if(current==='games'){task();if(!loading)address(hashes[game])}
});
function scrollHome(){window.scrollTo({top:0,behavior:'instant'})}
async function section(k,deep=false){
 stop();menu(false);dirs(false);mobileLabs(false);
 const chunks=['story','projects','gallery'];const pos=chunks.indexOf(sections[k]);
 await Promise.all(chunks.slice(0,pos<0?3:pos+1).map(window.asaMount));
 const el=q('#'+k);if(!deep)address(k);
 if(el)el.scrollIntoView({block:'start',behavior:reduced.matches||compare?'instant':'smooth'})
}
async function open(name,options={}){
 if(Object.hasOwn(sections,name))return section(name,options.deep);
 let id=name,select=hashes.indexOf(name);if(select>=0)id='games';
 if(id==='electro-code')id='electro';if(id==='track-code')id='track';
 if(!Object.hasOwn(names,id))return;
 const prevTicket=++ticket;
 if(!options.initial)stop();mobileLabs(false);dirs(false);menu(false);
 if(vault.open)vault.close();
 if(dock.classList.contains('maxed'))full(false);
 if(stage.classList.contains('maxed'))q('#stageMax').click();
 if(!options.draft)remember();dirty=false;
 if(hero.classList.contains('building'))q('#buildCancel').click();
 if(current!=='robot')fire(panel(current),'demo-hide');
 if(q('#orbit').getAttribute('aria-pressed')==='true')q('#orbit').click();
 const different=current!==id;
 if(different)prev=current;current=id;loading=true;token++;index=0;
 for(const p of all('.dock .panel'))p.hidden=true;
 const edit=id!=='robot';hero.classList.toggle('editing',edit);hero.classList.remove('previewing');hero.dataset.scene=id;
 q('#controls').hidden=q('#welcome').hidden=stage.hidden=edit;
 preview.hidden=true;preview.replaceChildren();q('#busy').hidden=true;
 q('#workbar').hidden=q('#task').hidden=dock.hidden=!edit;
 q('#allMobile').hidden=!compact.matches||edit;
 highlight(tabs.findIndex(t=>t.dataset.lab===(id==='track'?'robot':id)));
 if(options.scroll!==false)scrollHome();
 if(!edit){
  await slide(0);if(options.build||options.assembly!=null){q('#build').click();if(options.assembly!=null)window.restoreTTBuild(options.assembly)}
 }else{
  const host=panel(id);host.hidden=false;task();
  const delay=setTimeout(()=>{if(ticket===prevTicket)q('#busy').hidden=false},180);
  try{await window.asaMount(modules[id])}catch(err){
   if(ticket===prevTicket){loading=false;toast('Не удалось загрузить мастерскую. Попробуй ещё раз.');await open('robot')}
   console.error(err);return
  }finally{clearTimeout(delay);if(ticket===prevTicket)q('#busy').hidden=true}
  if(ticket!==prevTicket)return;
  if(id==='electro'&&!host.observed){host.observed=true;new MutationObserver(()=>{if(current==='electro')task()}).observe(q('.elab'),{attributes:true,attributeFilter:['class']})}
  fire(host,'demo-show');
  if(id==='games'&&select>=0&&game!==select)fire(host,'game-select',select);
  if(name==='track-code')fire(host,'run-code');else if(id==='track'){seenTrack=true;fire(host,'run-field')}
  if(name==='electro-code'&&q('.elab-source').hidden)q('.elab-code').click();
  if(id==='cad'&&(options.object==='wheel'||prev==='track'||prev==='ai'))fire(host,'select-wheel',{diameter:options.diameter??window.asaWheel});
  if(options.draft){try{host.setDraft(options.draft)}catch(e){loading=false;toast('Черновик не подходит для этой мастерской.');throw e}}
  if(options.question)fire(host,'ask-asa',options.question);
  task();if(!compare)focus(mobile.matches?dock:q('#task h2'))
 }
 loading=false;
 changed=false;initialState=JSON.stringify(snapshot()?.values);
 signal(options.draft?'resume':'open',current,options.deep?'landing':'manual');
 if(!options.deep)address(current==='games'?hashes[game]:current);
 if(options.start&&id==='track')q('#tt-start').click();
 if(options.draft||options.assembly!=null||options.start)mark();
 if(options.focusTab)focus(compact.matches?q('#allMobile'):tabs.find(t=>t.dataset.lab===(prev==='track'?'robot':prev)));
 if(options.initial)schedule()
}
window.asaGo=open;
q('#start').onclick=q('#goRoute').onclick=()=>open('track',{start:true});
q('#leaveLab').onclick=()=>open('robot',{focusTab:true});
q('#build').addEventListener('click',()=>{stop();address('robot');mark()});
document.addEventListener('click',e=>{
 const node=e.target.closest('button,a');if(!node)return;
 if(!node.closest('#menu,#dirs'))menu(false);if(!node.closest('.drop'))dirs(false);
 if(!node.closest('#currentLab,#labs,#allMobile'))mobileLabs(false);
 const href=node.getAttribute('href');
 if(href?.startsWith('#')&&Object.hasOwn(sections,href.slice(1))){e.preventDefault();section(href.slice(1));return}
 if(href==='#home'){e.preventDefault();open('robot');return}
 let key=node.dataset.lab||node.dataset.launch;if(!key)return;
 if(node.dataset.game!==undefined)key=hashes[Number(node.dataset.game)];
 if(key==='robot'&&!node.dataset.view&&node.classList.contains('mod')&&seenTrack&&current!=='robot')key='track';
 if(key===current&&current!=='robot'){scrollHome();focus(dock);return}
 open(key,{build:node.dataset.view==='assembly',object:node.dataset.object});
});
document.addEventListener('open-lab',e=>open(e.detail));
document.addEventListener('ask-asa',e=>open('ai',{question:e.detail}));
document.addEventListener('circuit-done',()=>{if(current==='electro'){task();signal('result')}});
document.addEventListener('arrived',()=>{if(current==='track'){signal('result');mark()}});
function normalize(o){
 if(o?.app==='asa.launch.v1'&&Object.hasOwn(projects,o.id)&&Array.isArray(o.values)){
  const values=o.id==='track'?[o.values[0],+o.values[1],0,0,1,1,'',65,5]:o.values;
  return {app:storage,id:o.id,title:projects[o.id],values,date:o.date||''}
 }
 return o
}
function readList(){
 function read(k){try{let a=JSON.parse(localStorage.getItem(k)||'[]');return Array.isArray(a)?a.map(normalize).filter(valid):[]}catch{return[]}}
 const list=read(storage),old=read('asa.launch.v1');
 for(let item of old){if(!list.some(x=>x.id===item.id&&JSON.stringify(x.values)===JSON.stringify(item.values)))list.push(item)}
 return list
}
function valid(o){
 if(!o||o.app!==storage||!Object.hasOwn(projects,o.id)||!Array.isArray(o.values))return false;
 function check(v,depth){return typeof v==='number'?Number.isFinite(v):typeof v==='string'?v.length<=30000:typeof v==='boolean'||v===null||Array.isArray(v)&&depth<6&&v.length<500&&v.every(k=>check(k,depth+1))}
 return JSON.stringify(o).length<125000&&check(o.values,0)
}
function snapshot(){
 const step=window.getTTBuild?.(),date=new Date().toLocaleString('ru-RU');
 if(current==='robot'&&step!=null)return{app:storage,id:'assembly',title:projects.assembly,values:[step],date};
 const host=panel(current);
 if(!projects[current]||!host?.getDraft||current==='games'&&game>1)return null;
 return {app:storage,id:current,values:host.getDraft(),title:current==='games'?game?'Шашки':'Шахматы':host.dataset.title||projects[current],date}
}
async function restore(o){
 if(!valid(o))throw Error('Неверный файл');
 if(o.id==='assembly'){
  const n=o.values[0];if(!Number.isInteger(n)||n<0||n>3)throw Error('Неверный шаг');
  return open('robot',{assembly:n})
 }
 return open(o.id,{draft:o.values})
}
function mark(){dirty=true;clearTimeout(writing);writing=setTimeout(remember,500)}
function showResume(o){
 if(!valid(o))return;
 const b=q('#resumeLast');b.hidden=false;q('#free').hidden=true;
 b.textContent='Продолжить · '+String(o.title||projects[o.id]).slice(0,34);
 b.onclick=()=>restore(o).catch(()=>toast('Этот черновик не удалось открыть.'))
}
function remember(){
 if(!dirty||compare||loading)return;
 try{
  const o=snapshot();if(!valid(o))return;
  if(!changed&&JSON.stringify(o.values)!==initialState){changed=true;signal('change',o.id)}
  sessionStorage.setItem(resume,JSON.stringify(o));dirty=false;showResume(o)
 }catch{}
}
window.addEventListener('pagehide',remember);
document.addEventListener('tt-build-change',e=>{if(e.detail!=null){mark();remember();if(e.detail===3&&!loading)signal('result','assembly')}});
function render(){
 const list=readList();q('#items').replaceChildren();
 list.forEach(o=>{const b=document.createElement('button');b.textContent=String(o.title||projects[o.id]).slice(0,80)+' · '+String(o.date||'').slice(0,40);b.onclick=async()=>{try{await restore(o)}catch{if(!vault.open)vault.showModal();q('#saved').textContent='Не удалось прочитать этот черновик.'}};q('#items').append(b)})
}
let chosen;
function save(o){
 if(!valid(o))return false;
 try{
  let list=readList().filter(x=>x.id!==o.id||JSON.stringify(x.values)!==JSON.stringify(o.values));
  localStorage.setItem(storage,JSON.stringify([o,...list].slice(0,45)));return true
 }catch{return false}
}
function fileDialog(item){
 stop();if(current==='track')fire(panel('track'),'demo-hide');
 chosen=item;
 q('#summary').textContent=item?item.title:readList().length?'Выбери сохранённую работу.':'Сохрани первую работу в мастерской или открой файл с устройства.';
 q('#commit').parentElement.hidden=!item;q('#commit').hidden=false;
 q('#saved').textContent='';
 q('#vaultAccount').textContent=item?.id==='track'?'Зарегистрироваться и перенести маршрут':'Создать аккаунт ASA Lab';
 render();vault.showModal()
}
vault.addEventListener('close',()=>{if(current==='track'&&!loading)fire(panel('track'),'demo-show')});
q('#save').onclick=q('#saveMax').onclick=q('#buildSave').onclick=()=>fileDialog(snapshot());
q('#commit').onclick=()=>{const ok=save(chosen);q('#commit').hidden=ok;render();q('#saved').textContent=ok?'Сохранено на этом устройстве.':'Браузер запретил запись. Скачай файл.';if(ok){showResume(chosen);signal('save',chosen.id)}};
q('#export').onclick=()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(chosen)],{type:'application/json'}));a.download='ASA-'+chosen.id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1500)};
q('#import').onclick=()=>q('#file').click();q('#file').onchange=async e=>{
 const f=e.target.files[0];e.target.value='';if(!f)return;
 try{if(f.size>260000)throw Error();await restore(normalize(JSON.parse(await f.text())))}catch{if(!vault.open)vault.showModal();q('#saved').textContent='Этот файл не удалось открыть. Выбери черновик ASA Lab.'}
};
all('.openFiles').forEach(x=>x.onclick=()=>{fileDialog(null);menu(false)});
all('.closeX').forEach(x=>x.onclick=()=>x.closest('dialog').close());
function pending(prompt=''){
 if(compare)return;
 try{
  const item=snapshot(),draft=valid(item)?item:null;
  const next=draft||prompt?JSON.stringify({draft,prompt:prompt.slice(0,8000)}):null;
  if(sessionStorage.getItem(liveDraft)!==next){
   sessionStorage.removeItem(liveDraft);
   sessionStorage.removeItem('asa.flow.owner.v1');
   sessionStorage.removeItem('asa.flow.retry.v1')
  }
  if(draft){sessionStorage.setItem(resume,JSON.stringify(draft));showResume(draft)}
  if(next)sessionStorage.setItem(liveDraft,next)
 }catch{toast('Запись в браузере недоступна. Скачай файл проекта.')}
}
document.addEventListener('asa-ai-prompt',e=>pending(e.detail.prompt));
function goAuth(path){signal('auth');pending();location.assign('/#/'+path)}
q('#guestSignIn').onclick=()=>goAuth('sign-in');
q('#guestSignUp').onclick=()=>goAuth('sign-up');
document.addEventListener('click',e=>{
 const a=e.target.closest('a[href]');
 if(a?.origin===location.origin&&a.hash.startsWith('#/sign-')){
  signal('auth');
  if(!a.matches('.asm-launch,.asm-continue'))pending()
 }
},true);
for(const [name,id] of [['story','storyHook'],['projects','projectHook'],['gallery','galleryHook']]){
 const h=q('#'+id);
 const obs=new IntersectionObserver(([entry])=>{
  if(!entry.isIntersecting)return;obs.disconnect();
  const load=()=>window.asaMount(name).catch(()=>{
   const retry=document.createElement('button');retry.className='btn alt';retry.textContent='Повторить загрузку раздела';retry.onclick=load;h.replaceChildren(retry)
  });
  load()
 },{rootMargin:'70px 0px'});obs.observe(h)
}
async function deep(){
 const k=location.hash.slice(1);
 if(k==='assembly')return open('robot',{build:true,deep:true});
 if(k==='top'){await open('robot',{deep:true});focus(q('.leadRow'));return}
 if(k==='resume'){
  const item=read('sessionStorage',liveDraft)?.draft||read('sessionStorage',resume);
  if(valid(item)){try{return await restore(item)}catch{toast('Открой сохранённый файл в «Моих черновиках».')}}
 }
 if(k==='inside'||Object.hasOwn(sections,k)){
  await open('robot',{deep:true,scroll:false});return section(k==='inside'?'tour':k,true)
 }
 if(k==='create-game'){await open('ai',{deep:true});q('.asm-tabs button:last-child')?.click();return}
 if(Object.hasOwn(names,k)||hashes.includes(k)||k==='track-code'||k==='electro-code')return open(k,{deep:true});
 return open('robot',{initial:!k,deep:true})
}
document.addEventListener('click',e=>{
 if(!e.isTrusted||compare)return;
 if(e.target.closest('.ed-compare,.cadx-route,.asm-launch,.cadx-download'))signal('result')
});
if(!compare)showResume(read('sessionStorage',resume));
window.addEventListener('hashchange',deep);
window.asaReady=deep()
})();
