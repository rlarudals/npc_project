// header: login / sign-up / membership / logout (prototype — the check is in the browser only)
(function(){
  const $=id=>document.getElementById(id);
  const authM=$('authModal');
  const btnLogin=$('btnLogin'), btnMember=$('btnMember'), btnLogout=$('btnLogout');
  const toast=m=>window.varcoToast&&window.varcoToast(m);
  let lastFocus=null;
  const open=m=>{ lastFocus=document.activeElement; document.querySelectorAll('.modal.open').forEach(x=>x.classList.remove('open'));
    m.classList.add('open'); document.body.style.overflow='hidden'; const f=m.querySelector('.mpane:not([hidden]) input, .mbtn'); if(f) setTimeout(()=>f.focus(),60); };
  const close=()=>{ document.querySelectorAll('.modal.open').forEach(x=>x.classList.remove('open'));
    if(!document.getElementById('studio').classList.contains('open')) document.body.style.overflow=''; if(lastFocus) lastFocus.focus(); };
  window.varcoModalOpen=()=>!!document.querySelector('.modal.open');
  document.querySelectorAll('.modal').forEach(m=>{
    m.addEventListener('click',e=>{ if(e.target===m || e.target.closest('[data-close]')) close(); });
  });
  addEventListener('keydown',e=>{ if(e.key==='Escape' && window.varcoModalOpen()){ e.stopImmediatePropagation(); close(); } },true);


  // logged-in state
  // the login lasts only while you stay on the page: leaving, re-entering or refreshing starts logged out
  try{ localStorage.removeItem('varco-logged-in'); sessionStorage.removeItem('varco-logged-in'); }catch(_){}
  // the studio's round avatar only shows while logged in
  const setLogged=on=>{ btnLogin.hidden=on; btnMember.hidden=on; btnLogout.hidden=!on; document.querySelectorAll('.st-avatar').forEach(el=>{ el.hidden=!on; }); };
  setLogged(false);
  addEventListener('pageshow',e=>{ if(e.persisted) setLogged(false); });
  addEventListener('pagehide',()=>setLogged(false));

  btnLogin.addEventListener('click',e=>{ e.preventDefault(); $('loginErr').textContent=''; open(authM); });
  btnMember.addEventListener('click',e=>{ e.preventDefault(); toast('멤버십 결제는 현재 준비 중입니다.'); });
  btnLogout.addEventListener('click',e=>{ e.preventDefault(); setLogged(false); toast('로그아웃되었습니다'); });

  $('paneLogin').addEventListener('submit',e=>{
    e.preventDefault();
    const f=e.target, id=f.id.value.trim(), pw=f.pw.value;
    if(id==='npc' && pw==='1218'){
      setLogged(true); f.reset(); $('loginErr').textContent=''; close(); toast('로그인되었습니다. 환영합니다!');
    } else {
      $('loginErr').textContent = !id||!pw ? '아이디와 비밀번호를 입력해주세요.' : '아이디 또는 비밀번호가 올바르지 않습니다.';
      const box=authM.querySelector('.mbox'); box.classList.remove('shake'); void box.offsetWidth; box.classList.add('shake');
    }
  });
  $('goSignup').addEventListener('click',()=>toast('회원가입은 현재 준비 중입니다. 정식 오픈 후 이용하실 수 있어요.'));
})();
