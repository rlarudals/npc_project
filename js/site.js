(function(){
  const root=document.documentElement;
  const NAVC={home:564.5,purpose:774.5,learning:1123.7,major:1395.1};
  const glow=document.getElementById('glow');
  function fit(){
    const w=root.clientWidth; root.style.setProperty('--s', w/1920);
    const s=Math.min(innerWidth/1920, innerHeight/1080);
    root.style.setProperty('--ss', s);
    root.style.setProperty('--sx', (innerWidth-1920*s)/2+'px');
    root.style.setProperty('--sy', (innerHeight-1080*s)/2+'px');
  }
  fit(); addEventListener('resize', fit);

  function setNav(key){
    const el=document.querySelector('.navlink[data-nav="'+key+'"]');
    const c=el ? (el.dataset.c ? +el.dataset.c : el.offsetLeft+el.offsetWidth/2) : NAVC[key];
    glow.style.transform='translateX('+(c-191-2)+'px)';
    document.querySelectorAll('.navlink').forEach(a=>a.classList.toggle('on', a.dataset.nav===key));
  }
  setNav('home');

  const io=new IntersectionObserver(es=>es.forEach(e=>{ if(e.isIntersecting && (e.intersectionRatio>=.35 || e.intersectionRect.height>=innerHeight*.35)) e.target.classList.add('in'); }),{threshold:[0,.1,.2,.35,.5]});
  const secs=[...document.querySelectorAll('section')];
  secs.forEach(s=>io.observe(s));
  function spy(){
    const mid=innerHeight*.45; let cur=secs[0];
    secs.forEach(s=>{ const r=s.getBoundingClientRect(); if(r.height>0 && r.top<=mid) cur=s; });   // a hidden section (display:none) reads top=0, so skip it
    setNav(cur.dataset.nav);
  }
  addEventListener('scroll', spy, {passive:true}); spy();

  // PURPOSE: the parts wait spread out; one scroll — down or up (wheel / key / swipe) — plays the whole assembly,
  // then the machine floats. The next scroll moves on. Leaving the section resets it.
  const pv=document.getElementById('purposeVideo'), pvBob=document.getElementById('pvBob'), pSec=document.getElementById('purpose');
  if(pv){
    pv.muted=true; pv.defaultMuted=true; pv.pause(); pv.playbackRate=4.0;
    // Load the whole file once before anything plays (simple local servers can't serve byte ranges,
    // so rewinding would fail). Playback always waits for this, so a late swap can't interrupt it.
    const ready=new Promise(res=>{
      const done=()=>{ if(pv.readyState>=2) res(); else pv.addEventListener('loadeddata',()=>res(),{once:true}); };
      if(location.protocol==='file:' || !window.fetch){ done(); return; }
      fetch(pv.getAttribute('src'),{cache:'no-cache'}).then(r=>r.ok?r.blob():Promise.reject()).then(b=>{
        pv.src=URL.createObjectURL(b); pv.load(); pv.playbackRate=4.0; done();
      }).catch(done);
    });
    let state='idle', hold=0;               // idle -> playing -> done
    const pvMove=document.getElementById('pvMove');
    // the spread-out parts start a little left/up of the final spot and drift there as they come together
    const START={x:-240,y:-84,s:.74};   // spread-out parts start a little smaller, centred in the space right of the text
    const ease=p=>p<.5?2*p*p:1-Math.pow(-2*p+2,2)/2;
    const place=()=>{
      // parts slide in first; the whole machine glides to its spot once the long shaft has gone back in (keeps it on screen)
      const d=pv.duration||4.58, p=Math.min(1,Math.max(0,pv.currentTime/d)), k=1-ease(Math.min(1,Math.max(0,(p-.3)/.55)));
      pvMove.style.transform=`translate(${(START.x*k).toFixed(1)}px,${(START.y*k).toFixed(1)}px) scale(${(1-(1-START.s)*k).toFixed(4)})`;
    };
    let raf=0;
    const follow=()=>{ place(); raf=state==='playing'?requestAnimationFrame(follow):0; };
    const atPurpose=()=>{ const r=pSec.getBoundingClientRect(); return r.top<innerHeight*0.35 && r.bottom>innerHeight*0.65; };
    const reset=()=>{ state='idle'; pv.pause(); try{ pv.currentTime=0; }catch(_){} pvBob.classList.remove('floating'); place(); };
    addEventListener('pageshow', e=>{ if(e.persisted) reset(); });
    // landed on PURPOSE without scrolling (e.g. after a refresh): assemble by itself once the text is in
    let autoT=0;
    const autoAssemble=()=>{ clearTimeout(autoT); autoT=setTimeout(()=>{ if(state==='idle' && atPurpose()) assemble(); },1200); };
    addEventListener('load',()=>setTimeout(()=>{ if(atPurpose()) autoAssemble(); },150));
    addEventListener('pageshow',e=>{ if(e.persisted && atPurpose()) autoAssemble(); });
    const finish=()=>{ state='done'; place(); pvBob.classList.add('floating'); };
    const tryPlay=(left)=>{
      if(state!=='playing') return;
      pv.muted=true; pv.playbackRate=4.0;
      pv.play().then(()=>{ if(!raf) follow(); }).catch(()=>{
        if(left>0) setTimeout(()=>tryPlay(left-1),250);
        else { try{ pv.currentTime=Math.max(0,(pv.duration||4.58)-0.05); }catch(_){} finish(); }
      });
    };
    // the machine fades in after the text; never start assembling while it is still invisible,
    // otherwise the first thing you see is a half-assembled machine (and a different one each time)
    const machineEl=pv.closest('.machine');
    const shown=()=>!machineEl || parseFloat(getComputedStyle(machineEl).opacity)>0.97;
    const whenShown=fn=>{ const t0=performance.now(); const tick=()=>{ if(state!=='playing') return; if(shown()||performance.now()-t0>6000) fn(); else setTimeout(tick,100); }; tick(); };
    const assemble=()=>{
      state='playing'; hold=performance.now()+700;
      try{ pv.pause(); pv.currentTime=0; }catch(_){} place();
      whenShown(()=>{ hold=Math.max(hold,performance.now()+700);
        setTimeout(()=>ready.then(()=>{ if(state!=='playing') return; try{ if(pv.currentTime>0.05) pv.currentTime=0; }catch(_){} tryPlay(4); }),250); });
    };
    pv.addEventListener('ended', finish);
    pv.addEventListener('loadeddata', place);
    place();
    // a scroll in PURPOSE while the parts are still apart starts the assembly; the page only holds still
    // for a moment (so a trackpad flick doesn't skip it) — after that you can scroll on any time
    const onScroll=()=>{
      if(!atPurpose() || document.getElementById('studio').classList.contains('open') || (window.varcoModalOpen&&window.varcoModalOpen())) return false;
      if(state==='idle'){ assemble(); return true; }
      return performance.now()<hold;
    };
    addEventListener('wheel', e=>{ if(e.deltaY!==0 && onScroll()) e.preventDefault(); }, {passive:false});
    addEventListener('keydown', e=>{ if(['ArrowDown','PageDown','ArrowUp','PageUp',' ','Spacebar','Home','End'].includes(e.key) && !e.target.closest('input,textarea') && onScroll()) e.preventDefault(); });
    let ty=null;
    addEventListener('touchstart', e=>{ ty=e.touches[0].clientY; }, {passive:true});
    addEventListener('touchmove', e=>{ if(ty!==null && Math.abs(ty-e.touches[0].clientY)>20 && onScroll()){ e.preventDefault(); } }, {passive:false});
    new IntersectionObserver(es=>es.forEach(e=>{ if(e.intersectionRatio<0.05) reset(); }),{threshold:[0,0.05]}).observe(pSec);
  }

  document.querySelectorAll('[data-go]').forEach(a=>a.addEventListener('click', e=>{
    e.preventDefault(); document.getElementById(a.dataset.go).scrollIntoView({behavior:'smooth'});
  }));
  document.querySelectorAll('.pill').forEach(a=>a.addEventListener('click', e=>e.preventDefault()));

  // toast
  const toastEl=document.getElementById('toast'); let toastT;
  function toast(msg, ms){
    toastEl.textContent=msg; toastEl.classList.add('show');
    clearTimeout(toastT); toastT=setTimeout(()=>toastEl.classList.remove('show'), ms || (msg.length>30?3800:1800));
  }
  window.varcoToast=toast;

  // LEARNING step hover
  const ls=document.querySelector('.learn-scale');
  if(ls){ const groups=[...ls.querySelectorAll('.lstep')];
    ls.querySelectorAll('.lhit').forEach(h=>{
      h.addEventListener('mouseenter',()=>{ ls.classList.add('hov'); groups.forEach(g=>g.classList.toggle('on',g.dataset.step===h.dataset.step)); });
      h.addEventListener('mouseleave',()=>{ ls.classList.remove('hov'); groups.forEach(g=>g.classList.remove('on')); });
    }); }

  // search: only cards whose name contains the query stay, lined up from the left
  const q=document.querySelector('.search');
  const gridCards=[...document.querySelectorAll('.card')];
  const SLOTX=[392.1,764.3,1137.5];
  const noRes=document.querySelector('.noresult');
  const moreF=document.querySelector('.more-fields');
  q.addEventListener('input', ()=>{ if(moreF) moreF.classList.toggle('hidden', q.value.trim()!==''); });
  q.addEventListener('input', ()=>{
    const v=q.value.trim().toLowerCase(); let slot=0;
    gridCards.forEach(c=>{
      c.classList.add('searched');
      const ok=!v || c.dataset.kw.toLowerCase().includes(v);
      c.classList.toggle('hide', !ok);
      const mv=c.querySelector('.mv');
      if(ok){ mv.style.transform='translateX('+(SLOTX[slot]-SLOTX[+c.dataset.slot])+'px)'; slot++; }
    });
    noRes.classList.toggle('show', slot===0);
  });

  // detail carousel: coverflow, 5 models per field, cycles both ways
  const cards=[...document.querySelectorAll('.ccard')];
  let cat='mech', list=[], idx=0;
  function pose(k){
    const s=Math.sign(k), a=Math.abs(k);
    if(a===0) return ['translateX(0px) translateZ(0px) rotateY(0deg)',1,30];
    if(a===1) return ['translateX('+(s*430)+'px) translateZ(-380px) rotateY('+(s*42)+'deg)',1,20];
    return ['translateX('+(s*760)+'px) translateZ(-700px) rotateY('+(s*55)+'deg)',0,10];
  }
  function layout(){
    const n=list.length;
    list.forEach((c,i)=>{
      let k=((i-idx)%n+n)%n; if(k>n/2) k-=n;
      const [t,o,z]=pose(k);
      c.style.transform=t; c.style.opacity=(k===0&&c.classList.contains('soon'))?.55:o; c.style.zIndex=z;
      c.style.pointerEvents=Math.abs(k)>1?'none':'';
      c.dataset.k=k; c.classList.toggle('cur', k===0);
    });
  }
  function setCat(c){
    cat=c; idx=0;
    const inCat=el=>c==='all'||el.dataset.cat===c;
    cards.forEach(el=>{ el.style.display=inCat(el)?'':'none'; if(!inCat(el)) el.classList.remove('cur'); });
    list=cards.filter(inCat);
    layout();
  }
  function go(d){ idx=(idx+d+list.length)%list.length; layout(); }
  // the model carousel stays hidden while scrolling; it appears only after a field is picked in Choose Your Knowledge,
  // and hides again once the visitor scrolls back up past it
  setCat('mech');
  const detailSec=document.getElementById('detail');
  let pickedAt=0;
  detailSec.classList.add('off');
  new IntersectionObserver(es=>{ es.forEach(e=>{
    if(!e.isIntersecting && !detailSec.classList.contains('off') && Date.now()-pickedAt>1500 && e.boundingClientRect.top>0 && !document.documentElement.classList.contains('studio-lock') && !document.getElementById('studio').classList.contains('open') && Date.now()-(window.varcoStudioClosedAt||0)>1500) detailSec.classList.add('off');
  }); }, {threshold:0, rootMargin:'0px 0px -4px 0px'}).observe(detailSec);
  document.querySelectorAll('.arrow').forEach(b=>b.addEventListener('click', ()=>go(+b.dataset.dir)));
  // click a side card to bring it to the front; drag / swipe to flip
  let downX=null, dragged=false;
  const cf=document.getElementById('cf');
  cf.addEventListener('pointerdown', e=>{ downX=e.clientX; dragged=false; });
  cf.addEventListener('dragstart', e=>e.preventDefault());
  cf.addEventListener('selectstart', e=>e.preventDefault());
  addEventListener('pointerup', e=>{
    if(downX===null) return;
    const dx=e.clientX-downX; downX=null;
    if(Math.abs(dx)>50){ dragged=true; go(dx<0?1:-1); }
  });
  cards.forEach(c=>c.addEventListener('click', e=>{
    if(dragged){ e.stopPropagation(); return; }
    const k=+c.dataset.k; if(k!==0) go(k);
  }, true));

  // field cards -> that field's carousel (Pre-Medicine not available yet)
  document.querySelectorAll('.card .hit').forEach(h=>h.addEventListener('click', ()=>{
    const c=h.closest('.card').dataset.cat;
    if(c==='med' || !cards.some(el=>el.dataset.cat===c)){ toast('준비 중입니다'); return; }
    pickedAt=Date.now(); setCat(c); detailSec.classList.remove('off');
    requestAnimationFrame(()=>detailSec.scrollIntoView({behavior:'smooth'}));
  }));
  document.querySelectorAll('.soonbox,.ccard.soon img.plan').forEach(b=>b.addEventListener('click', e=>{ if(b.closest('.ccard').classList.contains('cur')) toast('준비 중입니다'); }));

  // 3D studio
  const studio=document.getElementById('studio');
  function findModel(id){ for(const k in VARCO_MODELS){ const m=VARCO_MODELS[k].find(x=>x.id===id); if(m) return m; } }
  function openStudio(id){
    const m=findModel(id); if(!m||!m.real){ toast('준비 중입니다'); return; }
    studio.querySelectorAll('.sv').forEach(el=>el.classList.toggle('on', el.dataset.for===id));
    document.body.style.overflow='hidden';
    if(!window.VarcoViewer){ toast('3D 뷰어를 불러오지 못했습니다. 인터넷 연결을 확인해주세요.'); return; }
    window.VarcoViewer.open(m);
  }
  function closeStudio(){
    if(window.VarcoViewer) window.VarcoViewer.close();
    document.body.style.overflow='';
  }
  window.varcoCloseStudio=closeStudio; window.varcoOpenStudio=openStudio;
  document.querySelectorAll('.model.clickable').forEach(el=>el.addEventListener('click', ()=>{ if(el.closest('.ccard').classList.contains('cur')) openStudio(el.dataset.model); }));
  studio.querySelectorAll('.studio-close').forEach(b=>b.addEventListener('click', closeStudio));

  // chat drawer: one chat whose role follows the screen.
  //  - create stage (만들기 화면): helps decide what to make and writes a prompt for the composer
  //  - model stage (3D viewer): explains the open model and turns the view on request
  // Gemini plugs in via  window.VarcoChat.reply = async (text, ctx) => 'answer' | { text, prompt }
  //   ctx = { stage:'create'|'model', modelId, modelName, image:{name,url,file}|null, history:[{who,text}] }
  //   returning { prompt } adds a "입력창에 넣기" button that drops the prompt into the 생성 composer.
  const chatForm=document.getElementById('chatForm'), chatText=document.getElementById('chatText'), chatLog=document.getElementById('chatLog');
  const chatFile=document.getElementById('chatFile');
  const chatTab=document.getElementById('chatTab'), chatClose=document.getElementById('chatClose');
  const setChat=window.varcoSetChat=on=>{ studio.classList.toggle('chat-open',on); chatTab.setAttribute('aria-expanded',on); document.getElementById('chatPanel').setAttribute('aria-hidden',!on); if(on) setTimeout(()=>chatText.focus(),300); };
  chatTab.addEventListener('click',()=>setChat(true));
  chatClose.addEventListener('click',()=>setChat(false));
  window.VarcoChat=window.VarcoChat||{ reply:null };
  window.VarcoChat.open=on=>setChat(on!==false);

  const CHAT_STAGES={
    create:{ label:'만들기 도우미', title:()=>'NPC님, 안녕하세요',
      desc:'무엇을 만들지 고민될 때 물어보세요.\n전공을 고르면 만들기 좋은 예시를 알려 드려요.',
      place:'예) 재료역학 수업에서 3D로 보면 좋은 게 있을까?',
      chips:[['기계','major'],['건축','major']] },
    model:{ label:'모델 튜터', title:n=>n||'이 모델로 공부해 볼까요?',
      desc:'이 모델의 구조와 원리, 시험에 나올 포인트까지 물어보세요.',
      place:'이 모델에 대해 궁금한 점을 물어보세요',
      chips:[['이 모델의 핵심 원리 설명해줘','ask'],['각 부품의 역할 알려줘','ask'],['시험에 나올 만한 포인트는?','ask']] }
  };
  const TIPS='3D로 잘 만들어지는 설명은 이렇게 써요.\n\n1. 대상: 무엇인지 정확하게 (4행정 엔진 피스톤)\n2. 구성: 꼭 보여야 할 부품 (커넥팅 로드, 크랭크축)\n3. 형태: 비율이나 모양의 특징\n4. 보기: 단면·분해 모습이 필요하면 적기';
  const TIP_EXAMPLE='4행정 엔진 피스톤과 커넥팅 로드, 크랭크축 연결부까지 포함한 모형';
  let chatStage='create', chatModel={ id:null, name:'' }, chatImage=null, history=[];

  // create stage: a short welcome, then majors -> example ideas -> into the composer
  // demo flow: major -> idea -> typed into the 생성 composer -> 생성하기 opens the prepared model.
  // model:null ideas are shown as 준비 중 (no prepared model yet).
  // the ideas offered after picking a field: the same models as the main-page carousel.
  // model:null = no GLB yet (shown as 준비 중); key = the phrase the 생성 composer matches to open the model
  const MAJOR_IDEAS={
    '기계':[
      { text:'플랜지 커플링: 두 축의 플랜지를 맞대고 볼트로 조여 회전을 전달하는 축이음', key:'플랜지 커플링', model:'flange-gear-coupling' },
      { text:'벤투리 관: 목에서 좁아졌다 다시 넓어지며 두 압력 탭의 차압으로 유량을 재는 관', key:'벤투리 관', model:'venturi' },
      { text:'웜 기어 감속기: 웜이 한 바퀴 돌 때 웜 휠이 한 이씩 돌아가는 직각 감속 구조', key:'웜 기어 감속기', model:'worm-gear' },
      { text:'유성 기어 감속기: 태양 기어 둘레를 유성 기어가 돌며 링 기어 안에서 감속하는 구조', key:'유성 기어 감속기', model:'planetary-gearbox' },
      { text:'응력 분포: 가운데 구멍 주변에 응력이 몰리는 평판, 힘의 크기에 따라 색으로 확인', key:'응력 분포', model:'stress-plate' }],
    '건축':[
      { text:'단독주택 1층 평면: 평면도 한 장을 3D로 세워 방 구성과 동선을 보는 모델', key:'단독주택 1층', model:'house-1f' },
      { text:'공원 건물: 정원을 낀 단층 요양시설(추정)의 배치와 생활실·공용 동선을 보는 모델', key:'공원 건물', model:'park-building' },
      { text:'중정형 단지: 기존 건물을 증축한 학교 캠퍼스(추정)의 교실 동과 중정을 보는 모델', key:'중정형 단지', model:'campus-complex' },
    ]
  };
  // the 생성 composer asks this whether a text-only prompt matches a prepared model
  // prompt -> model: spacing, case and common spellings don't matter (벤투리관 / 벤추리 관 / Venturi ...)
  const PRESET_WORDS={
    'venturi':['벤투리관','벤추리관','벤츄리관','벤튜리관','벤투리','벤추리','벤츄리','벤튜리','venturi'],
    'flange-gear-coupling':['플랜지커플링','플렌지커플링','플랜지축이음','플랜지','플렌지','flangecoupling','flange'],
    'planetary-gearbox':['유성기어감속기','유성기어','유성감속기','유성치차','플래니터리','플라네터리','planetarygear','planetary'],
    'worm-gear':['웜기어감속기','웜감속기','웜기어','웜휠','wormgear','worm'],
    'stress-plate':['응력분포','응력집중판','응력집중','응력판','stressconcentration','stressplate'],
    'house-1f':['단독주택1층','단독주택','주택1층','1층평면도','평면도','detachedhouse','floorplan','house'],
    'park-building':['공원건물','공원','배치도','parkbuilding','park','siteplan'],
    'campus-complex':['중정형단지','중정단지','단지','중정','캠퍼스','courtyardcomplex','complex','campus','courtyard'],
  };
  const squash=s=>(s||'').toLowerCase().replace(/[\s\-_·.,:]/g,'');
  window.VarcoChat.presetFor=text=>{ const q=squash(text); let best=null, len=0;
    for(const id in PRESET_WORDS) for(const w of PRESET_WORDS[id]) if(w.length>len && q.includes(w)){ best=id; len=w.length; }   // longest match wins
    if(best) return best;
    for(const k in MAJOR_IDEAS) for(const it of MAJOR_IDEAS[k]) if(it.model && q.includes(squash(it.key))) return it.model;
    return null; };
  function showIdeas(major){
    addMsg('me',major);
    if(!MAJOR_IDEAS[major] || !MAJOR_IDEAS[major].length){ addMsg('ai',major+' 모델은 지금 새 도면으로 준비하고 있어요. 곧 추가할게요.'); return; }
    addMsg('ai',major+'에서는 이런 걸 3D로 만들어 보기 좋아요. 고르면 입력창에 넣어 드릴게요.');
    const box=document.createElement('div'); box.className='ch-ideas';
    for(const idea of MAJOR_IDEAS[major]){
      const b=document.createElement('button'); b.type='button'; b.textContent=idea.text;
      if(!idea.model){ b.classList.add('soon'); const s=document.createElement('em'); s.textContent='준비 중'; b.appendChild(s); }
      b.addEventListener('click',()=>{
        if(!idea.model){ if(window.varcoToast) window.varcoToast('이 모델은 현재 준비 중입니다.'); return; }
        if(typeof window.VarcoChat.usePrompt==='function'){ setChat(false); setTimeout(()=>window.VarcoChat.usePrompt(idea.text,true),350); }
      });
      box.appendChild(b);
    }
    chatLog.appendChild(box); chatLog.scrollTop=chatLog.scrollHeight;
  }
  const modelQA=()=>{ const all=window.VARCO_MODELS||{}; for(const k in all){ const m=all[k].find(x=>x.id===chatModel.id); if(m&&m.qa) return m.qa; } return null; };
  function chatEmpty(){
    const S0=CHAT_STAGES[chatStage], qa=chatStage==='model'?modelQA():null;
    const S=qa?Object.assign({},S0,{ chips:qa.map(x=>[x[0],'ask']) }):S0;
    chatLog.innerHTML=''; history=[]; chatImage=null;
    chatText.placeholder=S.place;
    const d=document.createElement('div'); d.className='ch-empty';
    const h=document.createElement('b'); h.textContent=S.title(chatModel.name);
    // architecture models are buildings, not parts: say so in the intro line
    const isArch=chatStage==='model' && ((window.VARCO_MODELS||{}).arch||[]).some(x=>x.id===chatModel.id);
    const p=document.createElement('p'); p.textContent=isArch?'이 건물의 공간 구성과 구조, 시험에 나올 포인트까지 물어보세요.':S.desc;
    const c=document.createElement('div'); c.className='ch-chips';
    for(const [label,kind] of S.chips){
      const btn=document.createElement('button'); btn.type='button'; btn.textContent=label;
      btn.addEventListener('click',()=>{
        if(kind==='upload'){ chatFile.click(); return; }
        if(kind==='tips'){ addMsg('me',label); tipsReply(); return; }
        if(kind==='major'){ showIdeas(label); return; }
        send(label);
      });
      c.appendChild(btn);
    }
    d.append(h,p,c); chatLog.appendChild(d);
  }
  const clearEmpty=()=>{ const e=chatLog.querySelector('.ch-empty'); if(e) e.remove(); };
  const addMsg=(who,text)=>{ clearEmpty();
    const d=document.createElement('div'); d.className='ch-msg '+who; d.textContent=text; chatLog.appendChild(d); chatLog.scrollTop=chatLog.scrollHeight;
    history.push({who,text}); return d; };
  // an action button sits right under the answer it belongs to (not at the end of the log)
  const addAction=(label,fn,after)=>{ const b=document.createElement('button'); b.type='button'; b.className='ch-act'; b.textContent=label;
    b.addEventListener('click',()=>{ fn(); b.disabled=true; });
    if(after&&after.parentNode===chatLog) after.after(b); else chatLog.appendChild(b);
    chatLog.scrollTop=chatLog.scrollHeight; };
  const promptAction=(prompt,after)=>{ if(chatStage==='create' && typeof window.VarcoChat.usePrompt==='function')
    addAction('입력창에 넣기',()=>{ window.VarcoChat.usePrompt(prompt); setChat(false); },after); };
  function tipsReply(){ addMsg('ai',TIPS+'\n\n예) '+TIP_EXAMPLE); promptAction(TIP_EXAMPLE); }

  // stage changes come from the studio (만들기 화면 <-> 모델 화면); a new stage starts a fresh conversation
  window.VarcoChat.setStage=(stage,model)=>{
    const m=model||{ id:null, name:'' };
    if(stage===chatStage && m.id===chatModel.id && chatLog.children.length) return;
    chatStage=stage; chatModel={ id:m.id||null, name:m.name||'' }; chatEmpty();
  };

  // attach a picture (lecture slide, drawing...) as context for the next question
  document.getElementById('chatAttach').addEventListener('click',()=>chatFile.click());
  chatFile.addEventListener('change',()=>{ const f=chatFile.files[0]; chatFile.value=''; if(!f||!f.type.startsWith('image/')) return;
    clearEmpty(); setChat(true);
    chatImage={ name:f.name, url:URL.createObjectURL(f), file:f };
    const c=document.createElement('div'); c.className='ch-att';
    const im=document.createElement('img'); im.src=chatImage.url; im.alt=''; const b=document.createElement('b'); b.textContent=f.name;
    c.append(im,b); chatLog.appendChild(c);
    if(chatStage==='create'){
      addMsg('ai','자료를 받았어요. 이 안에서 3D로 보고 싶은 부분을 알려 주세요.');
      if(typeof window.VarcoChat.useImage==='function'){ const att=chatImage; addAction('이 이미지로 바로 만들기',()=>{ window.VarcoChat.useImage(att); setChat(false); }); }
    } else addMsg('ai','자료를 받았어요. 이 모델과 관련해서 궁금한 점을 물어보세요.');
  });

  // things the viewer can already do, by words
  function viewerCommand(q){
    const V=window.VarcoViewer; if(chatStage!=='model'||!V||!V.act) return null;
    if(/(멈춰|정지|그만\s*돌|회전\s*꺼|stop)/i.test(q)){ V.act('auto',false); return '회전을 멈췄어요.'; }
    if(/(위에서|윗면|위쪽에서|평면도|top)/i.test(q)){ V.act('view','y'); return '위에서 본 모습으로 바꿨어요.'; }
    if(/(아래에서|밑에서|아랫면|bottom)/i.test(q)){ V.act('view','ny'); return '아래에서 본 모습으로 바꿨어요.'; }
    if(/(앞에서|정면|앞모습|front)/i.test(q)){ V.act('view','z'); return '정면에서 본 모습으로 바꿨어요.'; }
    if(/(뒤에서|뒷면|뒷모습|back)/i.test(q)){ V.act('view','nz'); return '뒤에서 본 모습으로 바꿨어요.'; }
    if(/(옆에서|측면|옆모습|side)/i.test(q)){ V.act('view','x'); return '옆에서 본 모습으로 바꿨어요.'; }
    if(/(돌려|회전|rotate|spin)/i.test(q)){ V.act('auto',true); return '천천히 돌리고 있어요. "멈춰"라고 하면 멈출게요.'; }
    return null;
  }
  const EDIT_WORDS=/(바꿔\s*줘|수정해|늘려\s*줘|키워\s*줘|추가해\s*줘|빼\s*줘|없애\s*줘|색\s*(을|깔)?\s*바|모양을|다시\s*만들어)/;

  let busy=false;
  const cleanMd=s=>s.replace(/\*\*/g,'').replace(/^#+\s*/gm,'');
  // writes the answer out a few characters at a time (about 1.5s for a long answer)
  function typeOut(el,text){
    return new Promise(res=>{
      const step=Math.max(1,Math.ceil(text.length/90)); let i=0;
      const tick=()=>{ i=Math.min(text.length,i+step); el.textContent=text.slice(0,i);
        const nearBottom=chatLog.scrollHeight-chatLog.scrollTop-chatLog.clientHeight<80; if(nearBottom) chatLog.scrollTop=chatLog.scrollHeight;
        if(i<text.length) setTimeout(tick,16); else res(); };
      tick();
    });
  }
  async function send(q){
    addMsg('me',q);
    const cmd=viewerCommand(q); if(cmd){ addMsg('ai',cmd); return; }
    if(chatStage==='model'){ const qa=modelQA(), hit=qa&&qa.find(x=>x[0]===q);
      if(hit){ const p=addMsg('ai',''); busy=true; await typeOut(p,hit[1]); busy=false; history[history.length-1].text=hit[1]; return; } }
    if(chatStage==='model' && EDIT_WORDS.test(q)){ addMsg('ai','모델 수정은 오른쪽 형태 수정 칸에서 할 수 있어요. 여기서는 이 모델의 구조나 원리를 물어보세요.'); return; }
    if(chatStage==='create' && /(잘\s*쓰|쓰는\s*법|작성\s*법|팁)/.test(q)){ tipsReply(); return; }
    if(typeof window.VarcoChat.reply==='function'){
      const past=history.slice(0,-1);
      // "typing" bubble while Gemini thinks, then the answer is written out
      clearEmpty();
      const p=document.createElement('div'); p.className='ch-msg ai typing'; p.innerHTML='<i></i><i></i><i></i>';
      chatLog.appendChild(p); chatLog.scrollTop=chatLog.scrollHeight;
      busy=true; chatForm.classList.add('busy');
      let text='', prompt=null;
      const ctx={ stage:chatStage, modelId:chatModel.id, modelName:chatModel.name, image:chatImage, history:past };
      if(typeof window.VarcoChat.stream==='function'){
        // words appear as Gemini writes them; a small catch-up loop keeps it smooth
        let target='', shown=0, ended=false, started=false;
        const render=()=>{ p.textContent=cleanMd(target.slice(0,shown));
          if(chatLog.scrollHeight-chatLog.scrollTop-chatLog.clientHeight<80) chatLog.scrollTop=chatLog.scrollHeight; };
        const loop=new Promise(res=>{ const tick=()=>{
            if(shown<target.length){ shown=Math.min(target.length, shown+Math.max(1,Math.ceil((target.length-shown)/18))); render(); }
            if(ended&&shown>=target.length){ res(); return; }
            setTimeout(tick,16); }; tick(); });
        try{
          const r=await window.VarcoChat.stream(q,ctx,(d)=>{ if(!started){ started=true; p.classList.remove('typing'); p.textContent=''; } target+=d; });
          if(!started){ p.classList.remove('typing'); p.textContent=''; target=r.text||''; }
          text=r.text||''; prompt=r.prompt||null;
        }catch(err){ p.classList.remove('typing'); target=text='답변을 가져오지 못했어요.'; }
        ended=true; await loop;
        text=cleanMd(text);
      } else {
        try{
          const r=await window.VarcoChat.reply(q,ctx);
          text=typeof r==='string'?r:(r&&r.text)||''; prompt=r&&r.prompt||null;
        }catch(err){ text='답변을 가져오지 못했어요.'; }
        p.classList.remove('typing'); p.textContent='';
        await typeOut(p,text);
      }
      history.push({ who:'ai', text });
      busy=false; chatForm.classList.remove('busy');
      if(prompt) promptAction(prompt,p);
    } else addMsg('ai','AI Chats는 준비 중입니다.');
  }
  chatText.addEventListener('input',()=>{ chatText.style.height='auto'; chatText.style.height=Math.min(120,chatText.scrollHeight)+'px'; });
  chatText.addEventListener('keydown',e=>{ if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){ e.preventDefault(); chatForm.requestSubmit(); } });
  chatForm.addEventListener('submit',e=>{ e.preventDefault(); const q=chatText.value.trim(); if(!q||busy) return;
    chatText.value=''; chatText.style.height='auto'; send(q); });
  chatEmpty();

  // ---- Gemini (through serve.py /api/chat, so the API key never reaches the browser) ----
  const FIELD_NAME={ mech:'기계공학', arch:'건축공학', med:'의예과' };
  function modelInfo(id,name){
    const all=window.VARCO_MODELS||{};
    const facts=[...((window.VARCO_FACTS||{})[id]||[]), ...(window.varcoPartFacts?window.varcoPartFacts(id):[])];
    for(const k in all){ const m=all[k].find(x=>x.id===id); if(m) return { name:name||m.name, field:FIELD_NAME[k]||k, sub:m.sub||'', desc:m.desc||'', facts }; }
    return { name:name||'', field:'', sub:'', desc:'', facts };
  }
  const toB64=f=>new Promise((res,rej)=>{ const r=new FileReader(); r.onload=()=>res(String(r.result).split(',')[1]||''); r.onerror=rej; r.readAsDataURL(f); });
  // streaming: calls onDelta(piece) as the answer arrives; resolves to { text, prompt }
  window.VarcoChat.stream=async (text,ctx,onDelta)=>{
    const body={ stage:ctx.stage, message:text, history:(ctx.history||[]).slice(-12), stream:true };
    if(ctx.stage==='model') body.model=modelInfo(ctx.modelId,ctx.modelName);
    if(ctx.image&&ctx.image.file){ try{ body.image={ mime:ctx.image.file.type, data:await toB64(ctx.image.file) }; }catch(e){} }
    let res;
    try{ res=await fetch('/api/chat',{ method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) }); }
    catch(e){ return { text:'AI 서버에 연결하지 못했어요.' }; }
    if(res.status===404||res.status===501) return { text:'AI Chats를 쓰려면 사이트를 serve.py로 실행해 주세요. (python3 serve.py)' };
    if(!res.body||!(res.headers.get('content-type')||'').includes('event-stream')){
      let d={}; try{ d=await res.json(); }catch(e){} return { text:d.text||'답변을 가져오지 못했어요.', prompt:d.prompt };
    }
    const rd=res.body.getReader(), dec=new TextDecoder(); let buf='', all='', prompt=null, err=null;
    for(;;){
      const { value, done }=await rd.read(); if(done) break;
      buf+=dec.decode(value,{ stream:true });
      let k; while((k=buf.indexOf('\n\n'))>=0){
        const ev=buf.slice(0,k); buf=buf.slice(k+2);
        if(!ev.startsWith('data:')) continue;
        let o; try{ o=JSON.parse(ev.slice(5)); }catch(e){ continue; }
        if(o.d){ all+=o.d; onDelta(o.d); }
        if(o.error) err=o.error;
        if(o.done) prompt=o.prompt||null;
      }
    }
    if(err&&!all) return { text:err };
    return { text:all, prompt };
  };
  window.VarcoChat.reply=async (text,ctx)=>{
    const body={ stage:ctx.stage, message:text, history:(ctx.history||[]).slice(-12) };
    if(ctx.stage==='model') body.model=modelInfo(ctx.modelId,ctx.modelName);
    if(ctx.image&&ctx.image.file){ try{ body.image={ mime:ctx.image.file.type, data:await toB64(ctx.image.file) }; }catch(e){} }
    let res;
    try{ res=await fetch('/api/chat',{ method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) }); }
    catch(e){ return 'AI 서버에 연결하지 못했어요.'; }
    if(res.status===404||res.status===501) return 'AI Chats를 쓰려면 사이트를 serve.py로 실행해 주세요. (python3 serve.py)';
    let data={}; try{ data=await res.json(); }catch(e){}
    return data.prompt?{ text:data.text||'', prompt:data.prompt }:(data.text||'답변을 가져오지 못했어요.');
  };
  studio.querySelectorAll('.studio-close').forEach(b=>b.addEventListener('click',()=>setChat(false)));

  addEventListener('keydown', e=>{
    if(window.varcoModalOpen&&window.varcoModalOpen()) return;
    const busy=studio.classList.contains('open')||document.getElementById('loading').classList.contains('show');
    if(busy){ if(e.key==='Escape') closeStudio(); return; }
    const r=document.getElementById('detail').getBoundingClientRect();
    if(r.top<innerHeight/2 && r.bottom>innerHeight/2){ if(e.key==='ArrowRight') go(1); if(e.key==='ArrowLeft') go(-1); }
  });

  // ?view=N shows a static state matching PDF page N (for checking against the design)
  const v=new URLSearchParams(location.search).get('view');
  if(v){
    root.classList.add('nosnap'); root.style.scrollBehavior='auto';
    document.querySelectorAll('*').forEach(el=>{el.style.transition='none';el.style.animation='none';});
    secs.forEach(s=>s.classList.add('in'));
    const map={1:'home',2:'purpose',3:'purpose',4:'learning',5:'major',6:'detail',7:'detail',8:'detail',9:'detail'};
    if(+v>=6&&+v<=9){ detailSec.classList.remove('off'); idx=+v-6; layout(); }
    if(map[v]){ const t=document.getElementById(map[v]); scrollTo(0, t.offsetTop); setNav(t.dataset.nav); }
  }
})();
