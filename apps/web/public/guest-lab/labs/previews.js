window.asaModules["previews"]=function(){

 (()=>{
'use strict';
// Covers replace one another. No observers, animation loops or hidden workspaces.
const range=(count,draw)=>Array.from({length:count},(_,i)=>draw(i)).join('');
const svg=(w,h,body)=>`<svg class="showpiece" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" fill="none" aria-hidden="true" focusable="false">${body}</svg>`;
const gradient=(id,colors,axis='x2="0" y2="1"')=>`<linearGradient id="${id}" ${axis}>${colors.map((color,i)=>`<stop offset="${i/(colors.length-1)}" stop-color="${color}"/>`).join('')}</linearGradient>`;
const badge=(x,y,width,label)=>`<g transform="translate(${x} ${y})"><rect x="0" y="0" width="${width}" height="48" rx="15" fill="white" stroke="#bbdcea" stroke-width="1.5"/><text x="${width/2}" y="32" text-anchor="middle" font-family="Inter,sans-serif" font-weight="700" font-size="22" fill="#0b3558">${label}</text></g>`;
function electro(){
 const led=['asa-red-000.svg','asa-yellow-000.svg','asa-green-100.svg'];
 return svg(720,464,`<defs>
  <radialGradient id="ap-halo"><stop stop-color="#30fa98" stop-opacity=".68"/><stop offset="1" stop-color="#30fa98" stop-opacity="0"/></radialGradient>
  ${gradient('ap-sand',['#b17c40','#fbdf9f','#d3a65f'])}
  <g id="ap-r">
   <path d="M-38 0H38" stroke="#8998a1" stroke-width="3"/>
   <path d="M-23 0Q-23 -10 -14 -9L-7 -7H7L14 -9Q23 -10 23 0Q23 10 14 9L7 7H-7L-14 9Q-23 10 -23 0Z" fill="url(#ap-sand)"/>
   <path d="M-16 -9V9M-9 -7.6V7.6" stroke="#dc3931" stroke-width="4"/><path d="M-1 -7V7" stroke="#7e4228" stroke-width="4"/><path d="M16 -9V9" stroke="#cd9718" stroke-width="4"/>
  </g>
 </defs>
 <image href="asa-uno.svg" x="17" y="92" width="472.44" height="352.90125"/>
 <g stroke-width="5" stroke-linejoin="round" stroke-linecap="round">
 <path d="M308.47 411.56V446Q308.47 457 319 457H685Q696 457 696 446V171" stroke="#283f52"/>
 ${range(3,i=>{
   const x=284.18+i*15.24, z=516-i*16, k=12+i*22;
   const y=65+i*126, c=['#ec4551','#e3a211','#09a679'][i];
   return `<path d="M${x} 122.48V${k+9}q0 -9 9 -9H${z-9}q9 0 9 9V${y-8}q0 8 8 8H540" stroke="${c}"/>
   <circle cx="${x}" cy="122.48" r="4" fill="${c}"/>
   <g transform="translate(0 ${y})">
    <use href="#ap-r" x="577"/>
    <path d="M614 0H659Q668 0 668 9V78Q668 87 659 87H633V82" stroke="${c}"/>
    <path d="M609 82V97Q609 106 618 106H696" stroke="#283f52"/>
    <circle cx="696" cy="106" r="5" fill="#283f52"/>
    ${i===2?'<circle cx="618" cy="41" r="63" fill="url(#ap-halo)"/>':''}
    <image href="${led[i]}" transform="translate(1242 0) scale(-1 1)" x="593" y="10" width="46.446" height="77.41"/>
   </g>`
 })}
 </g>`)
}
function code(){
 let x=0,y=0;
 const pts=[[0,0]];
 for(let i=0;i<176;i++){
  const a=(i*91-90)*Math.PI/180;
  x+=(i+6)*Math.cos(a);y+=(i+6)*Math.sin(a);pts.push([x,y])
 }
 const bounds=[0,1].map(axis=>{const v=pts.map(p=>p[axis]);return [Math.min(...v),Math.max(...v)]});
 const scale=440/Math.max(...bounds.map(([a,b])=>b-a));
 const d=pts.map(p=>p.map((v,i)=>((v-(bounds[i][0]+bounds[i][1])/2)*scale+(i?230:290)).toFixed(2)).join(' ')).join('L');
 return svg(580,462,`<defs>${gradient('ap-blue',['#2552cf','#0877b3','#00b5bc','#2456d6','#754fe3'],'x2="1" y2=".88"')}
 <path id="ap-sketch" d="M${d}" pathLength="1"/></defs>
 <g stroke="url(#ap-blue)" stroke-width="2.85" stroke-linejoin="round" stroke-linecap="round">
 <use href="#ap-sketch" opacity=".32"/><use class="${window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches?'':'artline'}" href="#ap-sketch"/></g>
 ${badge(396,401,174,'Python · 91°')}`)
}
function games(){
 const first=['r.bqkb.r','pppp.ppp','..n..n..','....p..Q','..B.P...','........','PPPP.PPP','RNB.K.NR'].join('');
 return svg(500,500,`<defs><style>@font-face{font-family:'ASA Chess Symbols';font-weight:400;font-display:swap;src:url('asa-pieces.woff') format('woff')}</style><clipPath id="ap-frame"><rect x="10" y="10" width="480" height="480" rx="14"/></clipPath></defs>
 <rect x="1" y="1" width="498" height="498" rx="21" stroke="#cde4ee" fill="white"/>
 <g clip-path="url(#ap-frame)">
 ${range(64,i=>{
    const row=i>>3,col=i%8,dark=(row+col)%2,p=6-'KQRBNP.pnbrqk'.indexOf(first[i]),k=Math.abs(p);
    const glyph=(symbols,fill,w)=>`<text x="30" y="${k<3?47:46}" fill="${fill}" stroke="${fill}" stroke-width="${w}" font-size="46" font-family="ASA Chess Symbols" font-weight="400" text-anchor="middle">${symbols[k]}</text>`;
    return `<g transform="translate(${10+col*60} ${10+row*60})" fill="${dark?'#f5fdff':'#40627c'}" font-size="11" font-weight="700">
    <rect width="60.2" height="60.2" fill="${i===31?'#95e3ed':i===13?'#ffe2a0':dark?'#8aafc3':'#e6f5fa'}"/>
    ${!col?'<text x="2" y="11">'+(8-row)+'</text>':''}${row===7?'<text x="51" y="58">'+'abcdefgh'[col]+'</text>':''}
    ${p>0?glyph(' ♟♞♝♜♛♚','#fffef6',1.2):''}${p?glyph(p>0?' ♙♘♗♖♕♔':' ♟♞♝♜♛♚','#203541',.45):''}</g>`
 })}
 <path d="M363 123L441 201" stroke="#fff" stroke-width="12" stroke-linecap="round" opacity=".76"/>
 <path d="M378 138L441 201" stroke="#e5910e" stroke-width="9" stroke-linecap="round"/>
 <path d="M355 115L368 156L396 128Z" fill="#e5910e" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>
 </g>`)
}
function cad(){
 // Perspective-free projection. Two staggered rows of grooves and eight ribs.
 const tire=range(17,i=>{
   const a=(i-8)*Math.PI/16;
   const x=-147*Math.cos(a),y=195*Math.sin(a);
   return `<path d="M${x} ${y}l57 -8 43 -27"/>`
 });
 const ribs=range(8,i=>`<g transform="rotate(${45*i+8})">
    <path d="M-23 -128L-11 -29L16 -29L25 -128Z" fill="#00409f"/>
    <path d="M-23 -128L-11 -29L6 -29L13 -128Z" fill="url(#ap-rib)" stroke="#55adff" stroke-width="1.5"/>
   </g>`);
 return svg(580,475,`<defs>
 ${gradient('ap-rubber',['#526374','#323e4a','#24303c','#131d26','#06101b'])}
 ${gradient('ap-side',['#354452','#111e2a','#253644','#0e1823'],'x2=".6" y2="1"')}
 ${gradient('ap-rim',['#8fd7ff','#177dff','#0857e6','#479eff'],'x2=".45" y2="1"')}
 ${gradient('ap-inner',['#003882','#0358c2','#278dff'])}
 ${gradient('ap-rib',['#72c1ff','#147aff'],'x2="1" y2="0"')}
 <g id="ap-tread">${tire}</g></defs>
 <g transform="translate(177 250) rotate(-8)">
 <ellipse rx="148" ry="196" fill="url(#ap-rubber)"/><path d="M0 -196A148 196 0 0 0 0 196L100 161V-231Z" fill="url(#ap-rubber)"/>
 <use href="#ap-tread" stroke="#8193a5" stroke-width="11" opacity=".45"/>
 <use href="#ap-tread" stroke="#071520" stroke-width="9" y="2" opacity=".85"/>
 <use href="#ap-tread" stroke="#334251" stroke-width="3" y="4"/>
 <g transform="translate(100 -35) scale(.756 1)">
 <circle r="196" fill="url(#ap-side)" stroke="#172630" stroke-width="2"/>
 <circle r="185" stroke="#75889d" stroke-opacity=".4" stroke-width="2"/>
 <circle r="173" stroke="#051620" stroke-width="5"/>
 <circle r="169" stroke="#6b8093" stroke-opacity=".5" stroke-width="2"/>
 <circle r="154" stroke="#071824" stroke-width="7"/>
 <circle r="141" fill="url(#ap-rim)" stroke="#258cff" stroke-width="4"/>
 <circle r="128" fill="url(#ap-inner)" stroke="#70caff" stroke-width="2"/>
 <circle r="115" fill="url(#ap-inner)" stroke="#044daa" stroke-width="3"/>
 ${ribs}
 <circle r="41" fill="#003982"/><circle r="38" cx="8" cy="-2" fill="url(#ap-rim)" stroke="#80cdff" stroke-width="2"/>
 <path d="M-4 -15H20Q30 -3 20 11H-4Q-13 -3 -4 -15Z" fill="#082e52" stroke="#7bceff" stroke-width="3"/>
 <path d="M-3 -14H20Q26 -8 24 -5L-7 -5Z" fill="#0a1e36"/>
 </g></g>
 <g stroke="#0877b3" stroke-width="2"><path d="M297 8H506M307 400H506" opacity=".55"/><path d="M489 8V400"/></g>
 <path fill="#0877b3" d="M489 8l7 20h-14ZM489 400l7 -20h-14Z"/>
 ${badge(430,180,118,'Ø 65 мм')}`)
}
function ai(){
 return svg(660,475,`<defs><clipPath id="ap-art"><rect x="26" y="35" width="608" height="405" rx="24"/></clipPath>
 ${gradient('ap-back',['#8b82f5','#98ccff','#36d9f0'],'x2="1" y2=".76"')}
 </defs>
 <rect x="17" y="26" width="626" height="423" rx="32" fill="url(#ap-back)" opacity=".45" transform="rotate(-4 330 237)"/>
 <rect x="17" y="26" width="626" height="423" rx="32" fill="white"/>
 <image href="tt-concept.webp" x="26" y="35" width="608" height="405" clip-path="url(#ap-art)" preserveAspectRatio="xMidYMid slice"/>
 <g transform="translate(70 54)">
 <rect x="-44" y="-44" width="88" height="88" rx="25" fill="url(#ap-back)"/>
 <path d="M-6 -19Q-2 1 18 5Q-2 9 -6 29Q-10 9 -30 5Q-10 1 -6 -19M16 -28Q18 -18 28 -16Q18 -14 16 -4Q14 -14 4 -16Q14 -18 16 -28" fill="#fff"/>
 </g>`)
}
const covers={code,cad,games,electro,ai};
window.asaScene=(id,root)=>{root.innerHTML=Object.hasOwn(covers,id)?covers[id]():''};
})();

};
