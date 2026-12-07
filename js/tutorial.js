// ---- tutorial (opened from the studio sidebar) ----
(function(){
  const tut=document.getElementById('tut'); if(!tut) return;
  const slides=[...tut.querySelectorAll('.tut-slide')], dots=tut.querySelector('.tut-dots');
  const prev=tut.querySelector('.tut-prev'), next=tut.querySelector('.tut-next');
  let cur=0;
  slides.forEach((_,i)=>{ const d=document.createElement('button'); d.type='button'; d.setAttribute('aria-label',(i+1)+'번째 단계'); d.addEventListener('click',()=>go(i)); dots.appendChild(d); });
  function go(i){
    i=(i+slides.length)%slides.length;   // wraps around, so both arrows are always live
    slides.forEach((s,k)=>{ s.classList.toggle('on',k===i); s.classList.toggle('left',k<i); });
    [...dots.children].forEach((d,k)=>d.classList.toggle('on',k===i));
    cur=i;
  }
  const open=()=>{ go(0); tut.classList.add('open'); tut.setAttribute('aria-hidden','false'); setTimeout(()=>next.focus(),50); };
  const close=()=>{ tut.classList.remove('open'); tut.setAttribute('aria-hidden','true'); };
  prev.addEventListener('click',()=>go(cur-1));
  next.addEventListener('click',()=>go(cur+1));
  tut.querySelector('.tut-x').addEventListener('click',close);
  tut.addEventListener('click',e=>{ if(e.target===tut) close(); });
  addEventListener('keydown',e=>{
    if(!tut.classList.contains('open')) return;
    if(e.key==='Escape'){ close(); }
    else if(e.key==='ArrowRight'){ go(cur+1); }
    else if(e.key==='ArrowLeft'){ go(cur-1); }
    else return;
    e.preventDefault(); e.stopImmediatePropagation();
  },true);
  window.VarcoTutorial={ open, close };
})();
