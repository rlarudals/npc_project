// ---- browser back button: step back one screen inside the site instead of leaving it ----
// Every visible "screen" (studio mode + open model, tutorial, model library, AI Chats, model carousel) is
// recorded as a history entry. Back restores the previous one; closing something with its own X
// steps the history back too, so the stack never fills with screens that are already gone.
(function(){
  const $=id=>document.getElementById(id);
  const studio=$('studio'), tut=$('tut'), lib=$('mdLib'), detail=$('detail');
  const V=()=>window.VarcoViewer;
  const snap=()=>{
    const on=studio.classList.contains('open'), mode=on?(studio.dataset.mode||''):'';
    const cur=(mode==='3d' && V() && V().current) ? V().current() : {id:'',ctx:''};
    return { studio:mode, model:cur.id, ctx:cur.ctx,
      tut:!!(tut&&tut.classList.contains('open')), lib:!!(lib&&lib.classList.contains('open')),
      chat:studio.classList.contains('chat-open'), detail:!!(detail&&!detail.classList.contains('off')&&!on) };
  };
  const key=s=>JSON.stringify(s);
  const stack=[snap()]; let idx=0, restoring=false, skipPop=0, timer=0;
  if('scrollRestoration' in history) history.scrollRestoration='manual';   // stepping back must not jump the page
  history.replaceState({varco:0}, '');
  const findModel=id=>{ for(const k in (window.VARCO_MODELS||{})){ const m=window.VARCO_MODELS[k].find(x=>x.id===id); if(m) return m; } };

  function record(){
    if(restoring) return;
    const s=snap(), k=key(s);
    if(k===key(stack[idx])) return;
    if(idx>0 && k===key(stack[idx-1])){          // closed with its own X: same as going back
      idx--; skipPop++; history.back(); return;
    }
    stack.length=idx+1; stack.push(s); idx++;
    history.pushState({varco:idx}, '');
  }
  const later=()=>{ clearTimeout(timer); timer=setTimeout(record,120); };
  const mo=new MutationObserver(later);
  [studio,tut,lib,detail].forEach(el=>el&&mo.observe(el,{attributes:true,attributeFilter:['class','data-mode']}));

  function apply(s){
    const now=snap();
    if(!s.tut && now.tut && window.VarcoTutorial) window.VarcoTutorial.close();
    if(s.tut && !now.tut && window.VarcoTutorial) window.VarcoTutorial.open();
    if(!s.lib && now.lib && window.varcoCloseLib) window.varcoCloseLib();
    if(!s.studio){
      if(now.studio && window.varcoCloseStudio) window.varcoCloseStudio();
    } else if(s.studio!==now.studio || s.model!==now.model){
      const m=s.model && findModel(s.model);
      if(s.studio==='3d' && m){
        if(s.ctx==='study' && window.varcoOpenStudio) window.varcoOpenStudio(m.id);
        else V().reopen(m, s.ctx);
      } else if(V()) V().openView(s.studio==='3d' ? 'models' : s.studio);
    }
    if(s.studio && s.chat!==studio.classList.contains('chat-open') && window.varcoSetChat) window.varcoSetChat(s.chat);
    if(!s.studio && detail){
      if(!s.detail && !detail.classList.contains('off')){ detail.classList.add('off'); const mj=$('major'); if(mj) mj.scrollIntoView(); }
      if(s.detail && detail.classList.contains('off')){ detail.classList.remove('off'); detail.scrollIntoView(); }
    }
  }
  addEventListener('popstate', e=>{
    if(skipPop){ skipPop--; return; }
    const i=e.state && typeof e.state.varco==='number' ? e.state.varco : 0;
    if(i<0 || i>=stack.length) return;
    idx=i; restoring=true; clearTimeout(timer);
    try{ apply(stack[i]); }finally{ setTimeout(()=>{ restoring=false; stack[idx]=snap(); },400); }
  });
})();
